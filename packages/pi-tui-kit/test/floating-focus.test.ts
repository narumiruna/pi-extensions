import { Container, type OverlayHandle, type TUI } from "@earendil-works/pi-tui";
import { expect, test, vi } from "vitest";
import { createFloatingFocus, isMountedComponent } from "../src/floating-focus.js";
import { createRendererHost } from "./fixtures/renderer-host.js";
import { rendererTheme } from "./fixtures/renderer-theme.js";

test("mount checks follow nested, shared and cyclic children through a get-only renderer proxy", async () => {
  const { Container: OtherContainer } = await import(
    new URL("./tui.js?other", import.meta.resolve("@earendil-works/pi-tui")).href
  );
  const foreign = new OtherContainer();
  expect(foreign).not.toBeInstanceOf(Container);
  const nested = new Container();
  const target = new Container();
  foreign.addChild(nested);
  nested.addChild(foreign);
  nested.addChild(target);
  const tree = { children: [foreign, foreign] };
  const tui = new Proxy({} as TUI, { get: (_, key) => Reflect.get(tree, key) });
  expect(isMountedComponent(tui, target)).toBe(true);
  nested.removeChild(target);
  expect(isMountedComponent(tui, target)).toBe(false);
});

const shortcut = "\x1b[17~";
const matchesShortcut = (data: string) => data === shortcut;

test.for([true, false])("focus is scoped to one live pair (initial nonCapturing: %s)", (nonCapturing, t) => {
  const f = createRendererHost("regular", rendererTheme());
  const focus = createFloatingFocus(f.host, f.editor, { matchesShortcut });
  const listener = vi.spyOn(f.host, "addInputListener");
  const overlay = f.host.showOverlay(new Container(), { nonCapturing });
  t.onTestFinished(() => {
    focus.dispose();
    overlay.hide();
    f.stop();
  });
  expect(focus.mount(overlay)).toBe(true);
  expect(focus.mount(overlay)).toBe(false);
  expect(listener).toHaveBeenCalledOnce();
  expect(focus.owner()).toBe(nonCapturing ? "target" : "overlay");
  focus.focus("overlay");
  expect(overlay.isFocused()).toBe(true);
  overlay.setHidden(true);
  f.send(shortcut);
  expect(focus.owner()).toBeUndefined();
  expect(f.host.getFocusedComponent()).toBe(f.editor);
  overlay.setHidden(false);
  const peer = f.host.showOverlay(new Container());
  f.send(shortcut);
  focus.focus("target");
  focus.reconcile();
  expect(peer.isFocused()).toBe(true);
  peer.hide();
  focus.focus("target");
  f.send("X");
  expect(f.editor.getValue()).toBe("main draftX");
  f.send(shortcut);
  expect(overlay.isFocused()).toBe(true);
  f.host.clear();
  f.send(shortcut);
  expect(focus.available()).toBe(false);
  expect(overlay.isFocused()).toBe(true);
});

test("unsupported and cancelled mounts do not register listeners; disposal detaches exactly once", (t) => {
  const f = createRendererHost("fullscreen", rendererTheme());
  const handle = f.host.showOverlay(new Container());
  const remove = vi.fn();
  const listen = vi.spyOn(f.host, "addInputListener").mockReturnValue(remove);
  const create = () => createFloatingFocus(f.host, f.editor, { matchesShortcut });
  t.onTestFinished(() => {
    handle.hide();
    f.stop();
  });
  const cancelled = create();
  cancelled.dispose();
  expect(cancelled.mount(handle)).toBe(false);
  for (const name of ["focus", "unfocus", "isHidden", "isFocused"]) {
    const incomplete: OverlayHandle = { ...handle, [name]: undefined };
    expect(create().mount(incomplete)).toBe(false);
  }
  expect(listen).not.toHaveBeenCalled();
  const active = create();
  expect(active.mount(handle)).toBe(true);
  active.dispose();
  active.dispose();
  expect(remove).toHaveBeenCalledOnce();
  expect(active.mount(handle)).toBe(false);
  active.focus("target");
  expect(handle.isFocused()).toBe(true);
});
