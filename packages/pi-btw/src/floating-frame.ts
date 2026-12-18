import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  isFocusable,
  isKeyRepeat,
  isKittyProtocolActive,
  type KeybindingsManager,
  type KeyId,
  matchesKey,
  type OverlayOptions,
  type ScrollView,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { FloatingFrame, floatingFocusStyles, matchFloatingAdjustment } from "@narumitw/pi-tui-kit/floating-frame";
import {
  type BtwKeybindingOverrides,
  btwKeyHasReachableInput,
  getBtwFloatingShortcutBlockers,
  getBtwShortcuts,
  resolveBtwShortcuts,
  setBtwHostInputBlockers,
  setBtwKeybindings,
  setBtwShortcuts,
} from "./keybindings.js";
import { BtwPasteGuard } from "./paste-guard.js";
import type { BtwFloatingPosition } from "./settings.js";

export type FloatingPage = Component & {
  handleInput?(data: string, pasted?: boolean): void;
  dispose?(): void;
  getPrimaryScrollView?(): ScrollView;
};

type FocusTransfer = { isMainFocused(): boolean; canActivate(): boolean; blurred(): void };
const MIN_WIDTH = 32;
const MIN_HEIGHT = 9;
const PAGE_RESERVED_APP_ROWS = 3;
const MAXIMIZE_KEYS = ["f5", "f3", "f2"] as const;
const DIRECTION_SETS = [
  ["left", "right", "up", "down"],
  ["a", "d", "w", "s"],
] as const;
const floatingTuis = new WeakSet<TUI>();

export function isBtwFloatingTui(tui: TUI): boolean {
  return floatingTuis.has(tui);
}

export class BtwFloatingFrame implements Component, Focusable {
  readonly tui: TUI;
  readonly overlayOptions: OverlayOptions;
  private page: FloatingPage | undefined;
  private readonly frame: FloatingFrame;
  private moved: BtwFloatingPosition | undefined;
  private adjusting = false;
  private readonly pasteGuard = new BtwPasteGuard();
  private observedPaste: boolean | undefined;
  private readonly shortcutBlockers: string[];
  private readonly directionBlockers: string[];
  private chosenKeys: { kitty: boolean; directions?: (typeof DIRECTION_SETS)[number]; maximize?: KeyId } | undefined;

  constructor(
    private readonly parent: TUI,
    theme: Theme,
    private readonly keybindings: KeybindingsManager,
    private readonly hardCancel: () => void,
    overrides?: BtwKeybindingOverrides,
    private transfer?: FocusTransfer,
    initialPosition?: BtwFloatingPosition,
  ) {
    const frame = new FloatingFrame({
      getTerminalSize: () => parent.terminal,
      initialBounds: ({ columns, rows }) => {
        const width = Math.min(columns, Math.max(MIN_WIDTH, Math.floor(columns * 0.7)));
        const height = Math.min(rows, Math.max(MIN_HEIGHT, Math.floor(rows * 0.7)));
        const { col, row } = initialPosition ?? {
          col: Math.floor((columns - width) / 2),
          row: Math.floor((rows - height) / 2),
        };
        return { width, height, col, row };
      },
      minSize: { columns: MIN_WIDTH, rows: MIN_HEIGHT },
      requestRender: () => parent.requestRender(),
      ...floatingFocusStyles(theme, () => this.focused),
      title: () => " BTW",
      focusOnDrag: true,
      controls: {
        close: hardCancel,
        enabled: (action) =>
          parent.mode === "fullscreen" ||
          (action === "minimize"
            ? getBtwShortcuts(this.tui).keys.minimizeWindow.length > 0
            : this.windowKeys.maximize !== undefined),
        styleButton: (text) => theme.fg("text", text),
      },
      body: {
        render: ({ columns }) => this.page?.render(columns) ?? [theme.fg("muted", "Opening BTW…")],
        invalidate: () => this.page?.invalidate(),
        setFocused: (value) => {
          if (this.page && isFocusable(this.page)) this.page.focused = value && !this.adjusting;
        },
        handleMouse: (event) => this.handleBodyMouse(event),
      },
    });
    this.frame = frame;
    this.overlayOptions = frame.overlayOptions;
    const terminal = new Proxy(parent.terminal, {
      get(target, property) {
        if (property === "columns") return frame.viewport.columns;
        if (property === "rows") return frame.viewport.rows + PAGE_RESERVED_APP_ROWS;
        return boundProperty(target, property);
      },
    });
    this.tui = new Proxy(parent, {
      get: (target, property) => (property === "terminal" ? terminal : boundProperty(target, property)),
    });
    floatingTuis.add(this.tui);
    const hostBlockers = [
      ...(parent.mode === "fullscreen" ? keybindings.getKeys("tui.altScreen.search") : []),
      ...(parent.onDebug ? ["shift+ctrl+d"] : []),
    ];
    this.shortcutBlockers = getBtwFloatingShortcutBlockers(parent, keybindings);
    this.directionBlockers = [
      ...hostBlockers,
      ...keybindings.getKeys("tui.select.confirm"),
      ...keybindings.getKeys("tui.select.cancel"),
    ];
    setBtwKeybindings(this.tui, keybindings);
    setBtwShortcuts(this.tui, resolveBtwShortcuts(overrides, keybindings, true, this.shortcutBlockers));
    setBtwHostInputBlockers(this.tui, hostBlockers);
    this.overlayOptions.nonCapturing = this.canTransferFocus;
  }

  get focused(): boolean {
    return this.frame.focused;
  }
  set focused(value: boolean) {
    const changed = value !== this.frame.focused;
    if (changed && !value) this.adjusting = false;
    this.frame.focused = value;
    if (changed) {
      if (!value) this.transfer?.blurred();
      this.parent.requestRender();
    }
  }

  get movedPosition(): BtwFloatingPosition | undefined {
    return this.moved;
  }

  get canTransferFocus(): boolean {
    return (
      this.transfer !== undefined &&
      (this.parent.mode === "fullscreen" || !!getBtwShortcuts(this.tui).keys.switchPane.length)
    );
  }

  disableTransfer(): void {
    this.transfer = undefined;
    this.overlayOptions.nonCapturing = false;
  }

  setPage(page: FloatingPage | undefined): void {
    if (this.page && isFocusable(this.page)) this.page.focused = false;
    this.page = page;
    this.focused = this.frame.focused;
    this.parent.requestRender();
  }

  invalidate(): void {
    this.frame.invalidate();
  }

  render(width: number): string[] {
    return this.frame.render(width);
  }

  observePaste(data: string): boolean {
    this.observedPaste = this.pasteGuard.consume(data);
    return this.observedPaste;
  }

  handleInput(data: string): void {
    const mode = this.frame.mode;
    const pasted = this.observedPaste ?? this.pasteGuard.consume(data);
    this.observedPaste = undefined;
    if (pasted) {
      if (mode !== "minimized" && !this.adjusting) this.page?.handleInput?.(data, true);
      return;
    }
    const shortcuts = getBtwShortcuts(this.tui);
    if (
      matchesKey(data, "ctrl+c") ||
      (!this.adjusting && shortcuts.matches(data, "exit")) ||
      (mode === "minimized" && this.keybindings.matches(data, "tui.select.cancel"))
    ) {
      this.hardCancel();
      return;
    }
    const { directions, maximize } = this.windowKeys;
    if (shortcuts.matches(data, "minimizeWindow")) {
      if (!isKeyRepeat(data)) {
        if (this.adjusting) this.setAdjusting(false);
        this.frame.toggleMinimized();
      }
    } else if (mode === "minimized") {
      return;
    } else if (maximize && matchesKey(data, maximize)) {
      if (!isKeyRepeat(data)) {
        if (this.adjusting) this.setAdjusting(false);
        this.frame.toggleMaximized();
      }
    } else if (mode === "normal" && directions && shortcuts.matches(data, "moveResizeWindow")) {
      if (!isKeyRepeat(data)) this.setAdjusting(!this.adjusting);
    } else if (this.adjusting && directions) {
      if (
        matchesKey(data, "escape") ||
        this.keybindings.matches(data, "tui.select.cancel") ||
        this.keybindings.matches(data, "tui.select.confirm")
      ) {
        this.setAdjusting(false);
        return;
      }
      const adjustment = matchFloatingAdjustment(data, matchesKey, directions);
      if (!adjustment) return;
      const { kind, dx, dy } = adjustment;
      if (kind === "resize") this.frame.resize(dx, dy);
      else {
        const before = this.frame.bounds;
        this.frame.move(dx, dy);
        this.recordMove(before);
      }
    } else {
      this.page?.handleInput?.(data, false);
    }
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const mode = this.frame.mode;
    const before =
      mode === "normal" && (event.type === "drag" || event.type === "release") ? this.frame.bounds : undefined;
    const result = this.frame.handleMouse(event);
    if (before) this.recordMove(before);
    if (this.adjusting && mode !== this.frame.mode) this.setAdjusting(false);
    if (result?.focus && this.transfer && !this.transfer.canActivate()) return { ...result, focus: false };
    if (
      !result &&
      this.parent.mode === "fullscreen" &&
      !this.focused &&
      event.button === "left" &&
      event.x >= 0 &&
      event.x < event.width &&
      event.y >= 0 &&
      event.y < event.height &&
      this.transfer?.isMainFocused()
    ) {
      if (event.type === "press" && event.y === 0) return { capture: true };
      if (event.type === "click" && (event.y === 0 || (event.clickCount ?? 1) === 1)) return { focus: true };
    }
    return result;
  }

  private recordMove(before: BtwFloatingPosition): void {
    if (this.frame.mode !== "normal") return;
    const { col, row } = this.frame.bounds;
    if (col !== before.col || row !== before.row) this.moved = { col, row };
  }

  private handleBodyMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const result = this.page?.handleMouse?.(event);
    if (result) return result;
    const scroll = this.page?.getPrimaryScrollView?.();
    if (event.type === "wheel" && scroll && event.wheelDelta) {
      scroll.scrollBy(event.wheelDelta);
      return { handled: true };
    }
  }

  private get windowKeys() {
    const kitty = isKittyProtocolActive();
    if (this.chosenKeys?.kitty !== kitty) {
      const directions = DIRECTION_SETS.find((keys) =>
        keys.every(
          (key) =>
            btwKeyHasReachableInput(key, this.directionBlockers) &&
            btwKeyHasReachableInput(`shift+${key}`, this.directionBlockers),
        ),
      );
      const blockers = [...this.shortcutBlockers, ...Object.values(getBtwShortcuts(this.tui).keys).flat()];
      const maximize = MAXIMIZE_KEYS.find((key) => btwKeyHasReachableInput(key, blockers));
      this.chosenKeys = { kitty, directions, maximize };
    }
    return this.chosenKeys;
  }

  private setAdjusting(value: boolean): void {
    this.adjusting = value;
    this.focused = this.frame.focused;
    this.parent.requestRender();
  }
}

function boundProperty<T extends object>(target: T, property: string | symbol): unknown {
  const value: unknown = Reflect.get(target, property, target);
  return typeof value === "function" ? value.bind(target) : value;
}
