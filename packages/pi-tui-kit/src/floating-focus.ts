import {
  type Component,
  isKeyRelease,
  isKeyRepeat,
  type OverlayHandle,
  type TUI,
  type TuiMainScreen,
} from "@earendil-works/pi-tui";

export function isMountedComponent(tui: TUI, target: Component): boolean {
  const pending = new Set(tui.children);
  for (const component of pending) {
    if (component === target) return true;
    const children = (component as Component & { children?: Component[] }).children;
    if (!Array.isArray(children)) continue;
    for (const child of children) {
      if (typeof child?.render === "function") pending.add(child);
    }
  }
  return false;
}

type Owner = "overlay" | "target";

export interface FloatingFocusOptions {
  matchesShortcut(data: string): boolean;
  beforeSwitch?(to: Owner): void;
}

export function createFloatingFocus(
  tui: TUI & Partial<Pick<TuiMainScreen, "getFocusedComponent">>,
  target: Component,
  options: FloatingFocusOptions,
) {
  let handle: OverlayHandle | undefined;
  let removeInput: (() => void) | undefined;
  let disposed = false;

  function available(): boolean {
    return !!handle && !handle.isHidden() && isMountedComponent(tui, target);
  }

  function owner(): Owner | undefined {
    if (!available()) return;
    if (handle?.isFocused()) return "overlay";
    if (tui.getFocusedComponent?.() === target) return "target";
  }

  function focus(to: Owner) {
    const from = owner();
    if (!from || from === to) return;
    if (options.beforeSwitch) {
      options.beforeSwitch(to);
      if (owner() !== from) return;
    }
    if (to === "overlay") handle?.focus();
    else handle?.unfocus({ target });
  }

  function reconcile() {
    if (owner() === "target") handle?.unfocus({ target });
  }

  function mount(overlay: OverlayHandle): boolean {
    if (
      disposed ||
      handle ||
      !isMountedComponent(tui, target) ||
      typeof tui.getFocusedComponent !== "function" ||
      typeof tui.addInputListener !== "function" ||
      typeof overlay.focus !== "function" ||
      typeof overlay.unfocus !== "function" ||
      typeof overlay.isFocused !== "function" ||
      typeof overlay.isHidden !== "function"
    ) {
      return false;
    }
    handle = overlay;
    removeInput = tui.addInputListener((data) => {
      const matches = options.matchesShortcut(data);
      if (tui.getFocusedComponent?.() === target) reconcile();
      if (!matches) return;
      const from = owner();
      if (!from) return;
      if (!isKeyRelease(data) && !isKeyRepeat(data)) focus(from === "target" ? "overlay" : "target");
      return { consume: true };
    });
    return true;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    handle = undefined;
    removeInput?.();
    removeInput = undefined;
  }

  return { mount, available, owner, focus, reconcile, dispose };
}
