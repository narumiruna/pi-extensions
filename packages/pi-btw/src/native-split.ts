import {
  type Component,
  Container,
  type KeybindingsManager,
  ScrollView,
  type TUI,
  TuiAltScreen,
  type TuiInputListener,
  VStack,
} from "@earendil-works/pi-tui";
import { type MountedFullscreenLayout, mountFullscreenLayout } from "@narumitw/pi-tui-kit/fullscreen-layout";
import { manualCopyListener, setViewportTarget } from "./fullscreen-renderer.js";
import { clearBtwBindings } from "./keybindings.js";
import { BtwPasteGuard } from "./paste-guard.js";

export function nativeSplitFor(parent: TUI, editor: Component | null): NativeSplit | undefined {
  if (parent.mode !== "fullscreen" || !editor?.handleInput) return undefined;
  const tui = parent.valueOf();
  if (!(tui instanceof TuiAltScreen)) return undefined;
  const editorSlot = tui.children.find(
    (child): child is Container =>
      child instanceof Container && child.children.length === 1 && child.children[0] === editor,
  );
  if (!editorSlot) return undefined;
  const layout: unknown = Reflect.get(tui, "currentLayout");
  const listeners: unknown = Reflect.get(tui, "inputListeners");
  const overlays: unknown = Reflect.get(tui, "overlayStack");
  const main: unknown = Reflect.get(tui, "layoutRoot");
  if (
    !main ||
    typeof main !== "object" ||
    !("render" in main) ||
    !("invalidate" in main) ||
    !layout ||
    typeof layout !== "object" ||
    !("primaryScrollView" in layout) ||
    !(layout.primaryScrollView instanceof ScrollView) ||
    !Object.getOwnPropertyDescriptor(layout, "primaryScrollView")?.writable ||
    !(listeners instanceof Set) ||
    !listeners.size ||
    !Array.isArray(overlays) ||
    overlays.length ||
    typeof tui.setLayoutRoot !== "function" ||
    typeof tui.renderNow !== "function" ||
    typeof tui.resetTextSelection !== "function" ||
    typeof tui.getCopyOnSelect !== "function" ||
    typeof tui.setCopyOnSelect !== "function" ||
    typeof tui.copyActiveSelectionToClipboard !== "function" ||
    typeof tui.hasActiveSelection !== "function" ||
    tui.hasActiveSelection() ||
    !("activeSearch" in tui) ||
    Reflect.get(tui, "activeSearch") ||
    typeof Reflect.get(tui, "closeSearch") !== "function"
  )
    return undefined;
  return new NativeSplit(tui, editorSlot, main as Component, layout.primaryScrollView, listeners, overlays);
}

export class NativeSplit {
  readonly copyPasteGuard = new BtwPasteGuard();
  private readonly betweenPages: VStack;
  private session?: MountedFullscreenLayout;
  private page?: MountedFullscreenLayout;
  private paneListener?: TuiInputListener;
  private originalCopyOnSelect?: boolean;
  private selectorFocus?: Component;

  constructor(
    readonly tui: TuiAltScreen,
    private readonly editorSlot: Container,
    readonly mainLayout: Component,
    readonly mainScrollView: ScrollView,
    private readonly listeners: Set<TuiInputListener>,
    private readonly overlays: { component: Component; preFocus: Component | null }[],
  ) {
    this.betweenPages = new VStack([{ component: mainLayout, basis: 0, grow: 1 }]);
  }

  get mainTarget(): Component | null {
    const current = this.editorSlot.children[0];
    if (current instanceof Container) {
      const focus = this.tui.getFocusedComponent();
      if (focus && current.children.includes(focus)) this.selectorFocus = focus;
      if (this.selectorFocus && current.children.includes(this.selectorFocus)) return this.selectorFocus;
    }
    this.selectorFocus = undefined;
    return current ?? null;
  }

  hasFocusedOverlay(): boolean {
    const focus = this.tui.getFocusedComponent();
    return this.overlays.some((entry) => entry.component === focus);
  }

  listen(cancel: TuiInputListener, keys: KeybindingsManager, copyOnSelect: boolean): () => void {
    const copy = copyOnSelect
      ? undefined
      : manualCopyListener(this.tui, keys, this.copyPasteGuard, () => this.hasFocusedOverlay());
    const dispatch: TuiInputListener = (data) => {
      if (!(this.page ?? this.session)?.isCurrent()) return undefined;
      const result = cancel(data);
      if (result) return result;
      if (!this.paneListener && !this.hasFocusedOverlay()) return { consume: true };
      return copy?.(data) ?? this.paneListener?.(data);
    };
    this.originalCopyOnSelect = this.tui.getCopyOnSelect();
    this.session = this.mountLayout(this.mainLayout, this.betweenPages);
    this.tui.setCopyOnSelect(copyOnSelect);
    const existing = [...this.listeners];
    const remove = this.tui.addInputListener(dispatch);
    for (const listener of existing) {
      this.listeners.delete(listener);
      this.listeners.add(listener);
    }
    return remove;
  }

  setViewportTarget(target: ScrollView | undefined): void {
    if (this.page?.isCurrent()) setViewportTarget(this.tui, target);
  }

  private mountLayout(original: Component, layout: Component): MountedFullscreenLayout {
    const mounted = mountFullscreenLayout(this.tui, {
      original,
      layout,
      readRoot: () => Reflect.get(this.tui, "layoutRoot"),
    });
    if (!mounted) throw new Error("Pi replaced the main layout");
    return mounted;
  }

  mount(root: Component, onInput: TuiInputListener): void {
    if (!this.session?.isCurrent()) throw new Error("Pi replaced the main layout");
    this.page = this.mountLayout(this.betweenPages, root);
    this.paneListener = onInput;
  }

  unmount(side: Component | undefined, mainInput: Component): void {
    this.paneListener = undefined;
    const mounted = this.page;
    this.page = undefined;
    if (!mounted) return;
    if (!mounted.isCurrent()) {
      mounted.restore();
      return;
    }
    try {
      if (Reflect.get(this.tui, "activeSearch")) Reflect.apply(Reflect.get(this.tui, "closeSearch"), this.tui, []);
      this.tui.resetTextSelection();
    } finally {
      mounted.restore();
      const target = this.mainTarget;
      for (const entry of this.overlays) {
        if (entry.preFocus === side || entry.preFocus === mainInput) entry.preFocus = target;
      }
      const focus = this.tui.getFocusedComponent();
      if (focus === side || !focus) this.tui.setFocus(target);
    }
  }

  restore(mainInput: Component, redraw: boolean): void {
    clearBtwBindings(this.tui);
    if (this.originalCopyOnSelect === undefined) return;
    try {
      this.tui.setCopyOnSelect(this.originalCopyOnSelect);
    } finally {
      if (this.session?.restore()) {
        if (this.tui.getFocusedComponent() === mainInput) this.tui.setFocus(this.mainTarget);
        if (redraw) this.tui.renderNow();
      }
    }
  }
}
