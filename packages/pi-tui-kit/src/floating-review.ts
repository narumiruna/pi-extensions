import {
  type Component,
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
import { createFloatingFocus, isMountedComponent } from "./floating-focus.js";
import { FloatingFrame, floatingFocusStyles } from "./floating-frame.js";
import { createPasteGuard } from "./input-guard.js";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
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

function createEditorPaste(editor: Component) {
  let startPrefix = "";
  let endPrefix: string | undefined;
  return {
    filter(data: string, kind: "input" | "prefix" | "paste") {
      let chunk = startPrefix + data;
      startPrefix = "";
      if (kind === "prefix" && PASTE_START.startsWith(chunk)) {
        startPrefix = chunk;
        return chunk === "\x1b" ? undefined : { consume: true };
      }
      if (kind !== "paste") return;
      if (endPrefix === undefined) {
        const start = chunk.indexOf(PASTE_START);
        if (start < 0) return { consume: true };
        const orphanEnd = chunk.indexOf(PASTE_END);
        if (orphanEnd >= 0 && orphanEnd < start) chunk = chunk.slice(start);
      }
      const text = (endPrefix ?? "") + chunk;
      const end = text.lastIndexOf(PASTE_END);
      if (end >= 0 && end > text.lastIndexOf(PASTE_START)) endPrefix = undefined;
      else {
        const tail = text.slice(text.lastIndexOf("\x1b"));
        endPrefix = PASTE_END.startsWith(tail) ? tail : "";
      }
      if (chunk !== data) return { data: chunk };
    },
    interrupt() {
      startPrefix = "";
      if (endPrefix === undefined) return;
      const prefix = endPrefix;
      endPrefix = undefined;
      editor.handleInput?.(PASTE_END.slice(prefix.length));
      return prefix;
    },
  };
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
  let switchKey =
    focusShortcut && editor && isMountedComponent(tui, editor)
      ? availableFocusKey(tui, focusShortcut, options.keybindings)
      : undefined;
  const classify = createPasteGuard();
  let observedInput: ReturnType<typeof classify> | undefined;
  const focus =
    editor && (switchKey || tui.mode === "fullscreen")
      ? createFloatingFocus(tui, editor, {
          matchesShortcut(data) {
            observedInput = classify(data);
            return observedInput === "input" && !!switchKey && matchesKey(data, switchKey);
          },
          beforeSwitch(to) {
            if (to === "overlay" && frame.mode === "minimized") frame.toggleMinimized();
            if (to === "target" && frame.mode === "maximized") frame.toggleMaximized();
          },
        })
      : undefined;
  const editorPaste = editor && focus ? createEditorPaste(editor) : undefined;
  let removeEditorGuard: (() => void) | undefined;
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
    ...floatingFocusStyles(theme, () => frame.focused),
    styleScrollbarTrack: (text) => theme.fg("scrollbarTrack", text),
    styleScrollbarThumb: (text) => theme.fg("scrollbarThumb", text),
    title: () => ` ${title}${switchKey ? ` · ${switchKey} focus` : ""}`,
    focusOnDrag: true,
    controls: tui.mode === "fullscreen" ? { close, styleButton: (text) => theme.fg("text", text) } : undefined,
    body: {
      render: ({ columns, rows }) => review.render(columns, rows),
      invalidate: () => review.invalidate(),
      scrollMetrics: review.scrollMetrics,
      scrollTo: review.scrollTo,
      setFocused: (focused) => {
        if ("focused" in review) review.focused = focused;
      },
      handleInput: (data) => review.handleInput(data),
      handleMouse: (event) => {
        if (event.type === "press" && event.button === "left") focus?.focus("overlay");
        return review.handleMouse?.(event);
      },
    },
  });

  function routeSearchInput(data: string, paste: boolean) {
    if (frame.mode === "minimized") return;
    const input = review.filterSearchInput(data, paste);
    if (input) frame.handleInput(input);
  }

  return {
    overlayOptions: frame.overlayOptions,
    mount(overlay: OverlayHandle) {
      if (focus?.mount(overlay)) {
        frame.overlayOptions.nonCapturing = true;
        removeEditorGuard = tui.addInputListener((data) => {
          if (observedInput && focus.owner() === "target") return editorPaste?.filter(data, observedInput);
        });
      } else switchKey = undefined;
    },
    get focused() {
      return frame.focused;
    },
    set focused(value: boolean) {
      frame.focused = value;
      if (value && focus?.available()) {
        const endPrefix = editorPaste?.interrupt();
        if (endPrefix) routeSearchInput(endPrefix, true);
      }
    },
    render: (width: number) => frame.render(width),
    invalidate: () => frame.invalidate(),
    handleMouse(event: TuiMouseEvent) {
      if (disposed) return;
      const mayFocus = frame.focused || focus?.owner() === "target";
      const before = frame.mode;
      const result = frame.handleMouse(event);
      if (mayFocus && before !== frame.mode) {
        focus?.focus(frame.mode === "minimized" ? "target" : "overlay");
      }
      return result?.focus && !mayFocus ? { ...result, focus: false } : result;
    },
    handleInput(data: string) {
      const kind = observedInput ?? classify(data);
      observedInput = undefined;
      if (kind === "paste" || (kind === "prefix" && data !== "\x1b")) {
        return routeSearchInput(data, kind === "paste");
      }
      if (frame.mode !== "minimized") frame.handleInput(data);
      else if (matchesKey(data, "ctrl+c")) close();
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        options.onEvent({ kind: options.screen.hint ?? "back" });
      }
    },
    dispose() {
      disposed = true;
      removeEditorGuard?.();
      focus?.dispose();
      review.dispose?.();
    },
    waitForPending: () => review.waitForPending(),
  };
}
