import {
  type Component,
  isKeyRelease,
  isKeyRepeat,
  type KeybindingsManager,
  type KeyId,
  matchesKey,
  type OverlayHandle,
  type TUI,
  type TuiAltScreen,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import { componentKeyAvailable } from "./components/host-input.js";
import { keysOverlap, usesDisambiguatedKeyProtocol } from "./components/key-matching.js";
import { safeMenuText } from "./components/rendering.js";
import { createReviewComponent, type ReviewOptions } from "./components/review.js";
import { FloatingFrame } from "./floating-frame.js";

const MIN_FLOATING_SIZE = { columns: 24, rows: 5 };
const EDITOR_AND_FOOTER_ROWS = 6;

export function fitsFloatingReview({ columns, rows }: TUI["terminal"]) {
  return (
    Number.isFinite(columns) &&
    Number.isFinite(rows) &&
    columns >= MIN_FLOATING_SIZE.columns &&
    rows >= MIN_FLOATING_SIZE.rows
  );
}

function availableFocusKey(tui: TUI, key: KeyId, bindings: KeybindingsManager) {
  if (!componentKeyAvailable(tui, key)) return;
  const enhanced = usesDisambiguatedKeyProtocol(tui);
  const reserved = ["ctrl+c", "home", "end", "space", ...Object.values(bindings.getResolvedBindings?.() ?? {}).flat()];
  return reserved.some((other) => other && keysOverlap(key, other, enhanced)) ? undefined : key;
}

function mounted(tui: TUI, target: Component): boolean {
  const pending = new Set<Component>([tui]);
  for (const component of pending) {
    if (!("children" in component) || !Array.isArray(component.children)) continue;
    for (const child of component.children) {
      if (child === target) return true;
      if (typeof child?.render === "function") pending.add(child);
    }
  }
  return false;
}

export function createFloatingReview(
  options: ReviewOptions<"review", "confirm"> & { tui: TUI; keybindings: KeybindingsManager },
  focusShortcut?: KeyId,
) {
  const { tui, theme } = options;
  const title = safeMenuText(options.screen.title);
  const host = tui as TUI &
    Partial<Pick<TuiAltScreen, "getFocusedComponent" | "copyActiveSelectionToClipboard" | "flash">>;
  const review = createReviewComponent({
    ...options,
    copySelection:
      host.mode === "fullscreen" && typeof host.copyActiveSelectionToClipboard === "function"
        ? () => void host.copyActiveSelectionToClipboard?.().catch(() => host.flash?.("Copy failed"))
        : undefined,
  });
  const editor = host.getFocusedComponent?.();
  const canSwitch = () => !!editor && mounted(tui, editor);
  const editorFocused = () => !!editor && host.getFocusedComponent?.() === editor;
  const switchKey =
    focusShortcut && canSwitch() ? availableFocusKey(tui, focusShortcut, options.keybindings) : undefined;
  let handle: OverlayHandle | undefined;
  let removeInput: (() => void) | undefined;
  let disposed = false;
  const close = () => options.onEvent({ kind: "close" });
  const frame: FloatingFrame = new FloatingFrame({
    getTerminalSize: () => tui.terminal,
    initialBounds: ({ columns, rows }) => {
      const width = Math.max(MIN_FLOATING_SIZE.columns, Math.floor(columns * 0.9));
      const available = frame.overlayOptions.nonCapturing ? rows - EDITOR_AND_FOOTER_ROWS : rows;
      const preferredHeight = Math.floor(rows * 0.8);
      const row = Math.max(0, Math.min(Math.floor((rows - preferredHeight) / 2), available - MIN_FLOATING_SIZE.rows));
      const height = Math.max(MIN_FLOATING_SIZE.rows, Math.min(preferredHeight, available - row));
      return { col: Math.floor((columns - width) / 2), row, width, height };
    },
    minSize: MIN_FLOATING_SIZE,
    requestRender: () => tui.requestRender(),
    styleBorder: (text) => theme.fg(frame.focused ? "accent" : "border", text),
    styleTitle: (text) => theme.fg("muted", frame.focused ? theme.bold(text) : text),
    title: () => ` ${title}${switchKey ? ` · ${switchKey} focus` : ""}`,
    focusOnDrag: true,
    controls: tui.mode === "fullscreen" ? { close, styleButton: (text) => theme.fg("text", text) } : undefined,
    body: {
      render: ({ columns, rows }) => review.render(columns, rows),
      invalidate: () => review.invalidate(),
      setFocused: (focused) => {
        if ("focused" in review) review.focused = focused;
      },
      handleInput: (data) => review.handleInput(data),
      handleMouse: (event) => {
        if (event.type === "press" && event.button === "left" && editorFocused()) handle?.focus();
        return review.handleMouse?.(event);
      },
    },
  });

  function focusEditor() {
    if (!editor || !handle?.isFocused() || !canSwitch()) return;
    if (frame.mode === "maximized") frame.toggleMaximized();
    handle.unfocus({ target: editor });
  }

  return {
    overlayOptions: frame.overlayOptions,
    mount(overlay: OverlayHandle) {
      if (disposed) return;
      handle = overlay;
      if (!editor || !canSwitch() || (!switchKey && tui.mode !== "fullscreen")) return;
      frame.overlayOptions.nonCapturing = true;
      let paste = false;
      removeInput = tui.addInputListener((data) => {
        const pasted = paste || data.includes("\x1b[200~");
        paste = pasted && !data.includes("\x1b[201~");
        if (disposed || overlay.isHidden()) return;
        const inEditor = editorFocused();
        if (inEditor) overlay.unfocus({ target: editor });
        if (pasted || !switchKey || !matchesKey(data, switchKey)) return;
        if ((!inEditor && !overlay.isFocused()) || !canSwitch()) return;
        if (!isKeyRelease(data) && !isKeyRepeat(data)) {
          if (inEditor) {
            if (frame.mode === "minimized") frame.toggleMinimized();
            overlay.focus();
          } else focusEditor();
        }
        return { consume: true };
      });
    },
    get focused() {
      return frame.focused;
    },
    set focused(value: boolean) {
      frame.focused = value;
    },
    render: (width: number) => frame.render(width),
    invalidate: () => frame.invalidate(),
    handleMouse(event: TuiMouseEvent) {
      if (disposed) return;
      const mayFocus = frame.focused || editorFocused();
      const before = frame.mode;
      const result = frame.handleMouse(event);
      if (mayFocus && before !== frame.mode) {
        if (frame.mode === "minimized") focusEditor();
        else handle?.focus();
      }
      return result?.focus && !mayFocus ? { ...result, focus: false } : result;
    },
    handleInput(data: string) {
      if (frame.mode !== "minimized") frame.handleInput(data);
      else if (matchesKey(data, "ctrl+c")) close();
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        options.onEvent({ kind: options.screen.hint ?? "back" });
      }
    },
    dispose() {
      disposed = true;
      removeInput?.();
      review.dispose?.();
    },
    waitForPending: () => review.waitForPending(),
  };
}
