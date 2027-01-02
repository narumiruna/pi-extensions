import assert from "node:assert/strict";
import { type Component, Text, TuiAltScreen } from "@earendil-works/pi-tui";
import { mountFullscreenLayout as publishedMount } from "@narumitw/pi-tui-kit/fullscreen-layout";
import { test, vi } from "vitest";
import { mountFullscreenLayout } from "../src/fullscreen-layout.js";
import { FullscreenTerminal } from "../src/testing/fullscreen-harness.js";

function setup() {
  const terminal = new FullscreenTerminal();
  const renderer = new TuiAltScreen(terminal, false);
  const main = new Text("Main");
  let root: Component | undefined = main;
  const set = vi.spyOn(renderer, "setLayoutRoot").mockImplementation((layout) => {
    root = layout;
  });
  const readRoot = () => root;
  const mount = (original: Component, layout: Component) =>
    mountFullscreenLayout(renderer, { original, layout, readRoot });
  return { renderer, terminal, main, set, readRoot, mount };
}

test("fullscreen layout only replaces the expected root and restores it once", () => {
  const { main, mount, set, terminal } = setup();
  const layout = new Text("Split");
  assert.equal(mount(layout, main), undefined);
  assert.equal(mount(main, main), undefined);
  assert.equal(set.mock.calls.length, 0);
  const split = mount(main, layout);
  assert.ok(split);
  assert.ok(split.isCurrent());
  assert.equal(split.restore(), main);
  assert.equal(split.isCurrent(), false);
  assert.equal(split.restore(), undefined);
  assert.deepEqual(set.mock.calls, [[layout], [main]]);
  assert.deepEqual(terminal.events, []);
});

test.each(["root", "renderer"])("a replacement %s is not overwritten on restore", (what) => {
  const { renderer, main, mount, set } = setup();
  const split = mount(main, new Text("Split"));
  assert.ok(split);
  if (what === "root") renderer.setLayoutRoot(new Text("Other"));
  else Object.defineProperty(renderer, "children", { value: [] });
  set.mockClear();
  assert.equal(split.isCurrent(), false);
  assert.equal(split.restore(), undefined);
  assert.equal(set.mock.calls.length, 0);
});

test.each([false, true])("independent Kit copies unwind nested layouts (covered layout retired: %s)", (retired) => {
  const { renderer, main, mount, readRoot } = setup();
  const plan = new Text("Plan");
  const bottom = mount(main, plan);
  assert.ok(bottom);
  const top = publishedMount(renderer, { original: plan, layout: new Text("BTW"), readRoot });
  assert.ok(top);
  assert.equal(bottom.isCurrent(), false);
  if (retired) assert.equal(bottom.restore(), undefined);
  assert.equal(top.isCurrent(), true);
  assert.equal(top.restore(), retired ? main : plan);
  assert.equal(bottom.isCurrent(), !retired);
  bottom.restore();
  assert.equal(readRoot(), main);
});

test("a refused mount does not retain the candidate or overwrite another layout", () => {
  const { renderer, main, mount, set, readRoot } = setup();
  const foreign = new Text("Other");
  const layout = new Text("Split");
  set.mockImplementationOnce(() => renderer.setLayoutRoot(foreign));
  assert.equal(mount(main, layout), undefined);
  assert.equal(readRoot(), foreign);
  assert.equal(mount(foreign, layout)?.restore(), foreign);
});

test("a setter failure rolls back its own layout and reports both failures if rollback fails", () => {
  const { main, mount, set, readRoot } = setup();
  const write = set.getMockImplementation();
  assert.ok(write);
  const mountError = new Error("mount");
  const rollbackError = new Error("rollback");
  const fail = (root: Component | undefined) => {
    write(root);
    throw mountError;
  };
  set.mockImplementationOnce(fail);
  assert.throws(() => mount(main, new Text("Split")), mountError);
  assert.equal(readRoot(), main);
  set.mockImplementationOnce(fail).mockImplementationOnce(() => {
    throw rollbackError;
  });
  assert.throws(
    () => mount(main, new Text("Split")),
    (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [mountError, rollbackError]);
      return true;
    },
  );
});
