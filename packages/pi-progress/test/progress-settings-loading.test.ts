import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("../src/progress-settings-ui.js");
  vi.unstubAllEnvs();
});

async function setup(cleanup: (callback: () => Promise<void>) => void) {
  const directory = await mkdtemp(join(tmpdir(), "progress-settings-loading-"));
  cleanup(() => rm(directory, { recursive: true, force: true }));
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
  vi.resetModules();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const showProgressSettings = vi.fn(async () => "back" as const);
  let waits = false;
  const load = vi.fn(async () => {
    entered.resolve();
    if (waits) await release.promise;
    return { showProgressSettings };
  });
  vi.doMock("../src/progress-settings-ui.js", load);
  const { createContext, createHarness } = await import("./progress-harness.js");
  const harness = createHarness();
  const command = harness.commands.get("progress");
  assert.ok(command);
  return {
    directory,
    createContext,
    harness,
    invoke: (ctx: ExtensionContext, route = "settings") => command.handler(route, ctx as ExtensionCommandContext),
    load,
    showProgressSettings,
    holdImport: () => {
      waits = true;
      return { entered: entered.promise, release: release.resolve, reject: release.reject };
    },
  };
}

test("only a ready, owned TUI settings route loads the screen, once across overlapping calls", async ({
  onTestFinished,
}) => {
  const { directory, createContext, harness, invoke, load, showProgressSettings, holdImport } =
    await setup(onTestFinished);
  const rpc = createContext({ mode: "rpc" });
  await harness.emit("session_start", rpc.ctx);
  await invoke(rpc.ctx);
  const choices = ["Settings", "Close"];
  Object.assign(rpc.ctx.ui, { select: async () => choices.shift() });
  await invoke(rpc.ctx, "");
  assert.deepEqual(choices, []);
  assert.deepEqual(
    rpc.notifications,
    Array(2).fill({
      message: `Edit settings manually: ${join(directory, "pi-progress.json")}; then /reload.`,
      type: "info",
    }),
  );
  for (const mode of ["print", "json"] as const) {
    const headless = createContext({ mode });
    await harness.emit("session_start", headless.ctx);
    await assert.rejects(invoke(headless.ctx), /requires TUI or RPC mode/u);
  }

  const current = createContext();
  const starting = harness.emit("session_start", current.ctx);
  await invoke(current.ctx);
  assert.match(current.notifications.at(-1)?.message ?? "", /loading or already open/u);
  await starting;
  await invoke(current.ctx, "settings extra");
  await invoke(createContext().ctx);
  assert.equal(load.mock.calls.length, 0);
  const pending = holdImport();
  const running = invoke(current.ctx);
  try {
    await pending.entered;
    await invoke(current.ctx);
    await invoke(current.ctx, "");
    assert.match(current.notifications.at(-1)?.message ?? "", /loading or already open/u);
    assert.equal(showProgressSettings.mock.calls.length, 0);
  } finally {
    pending.release();
    await running;
    await harness.emit("session_shutdown", current.ctx);
  }
  assert.equal(load.mock.calls.length, 1);
  assert.equal(showProgressSettings.mock.calls.length, 1);
});

for (const boundary of ["replacement", "tree", "shutdown", "mode", "UI loss"] as const) {
  test(`${boundary} prevents a delayed import from opening a stale screen`, async ({ onTestFinished }) => {
    const { createContext, harness, invoke, showProgressSettings, holdImport } = await setup(onTestFinished);
    const current = createContext();
    const replacement = createContext();
    await harness.emit("session_start", current.ctx);
    const pending = holdImport();
    const running = invoke(current.ctx);
    const completionOrder: string[] = [];
    const completed = running.then(() => {
      completionOrder.push("command");
    });
    let shutdown: Promise<void> | undefined;
    try {
      await pending.entered;
      if (boundary === "replacement") await harness.emit("session_start", replacement.ctx);
      if (boundary === "tree") await harness.emit("session_tree", current.ctx);
      if (boundary === "shutdown") {
        shutdown = harness.emit("session_shutdown", current.ctx).then(() => {
          completionOrder.push("shutdown");
        });
      }
      if (boundary === "mode") Object.assign(current.ctx, { mode: "rpc" });
      if (boundary === "UI loss") Object.assign(current.ctx, { hasUI: false });
    } finally {
      pending.release();
      await completed;
      await shutdown;
      await harness.emit("session_shutdown", boundary === "replacement" ? replacement.ctx : current.ctx);
    }
    if (boundary === "shutdown") assert.deepEqual(completionOrder, ["command", "shutdown"]);
    assert.equal(showProgressSettings.mock.calls.length, 0);
    assert.deepEqual(current.notifications, []);
  });
}

test("tree navigation cancels the menu's first settings import without mounting the editor", async ({
  onTestFinished,
}) => {
  const { createContext, harness, invoke, load, showProgressSettings, holdImport } = await setup(onTestFinished);
  const { createTuiHarness } = await import("@narumitw/pi-tui-kit/testing");
  const current = createContext();
  const tui = createTuiHarness();
  Object.assign(current.ctx.ui, { custom: tui.custom });
  await harness.emit("session_start", current.ctx);
  const pending = holdImport();
  const running = invoke(current.ctx, "");
  try {
    await tui.waitForOpen();
    assert.equal(load.mock.calls.length, 0);
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await pending.entered;
    await harness.emit("session_tree", current.ctx);
  } finally {
    pending.release();
    tui.dispose();
    await running;
    await harness.emit("session_shutdown", current.ctx);
  }
  assert.equal(showProgressSettings.mock.calls.length, 0);
  assert.deepEqual(current.notifications, []);
});

for (const stale of [false, true]) {
  test(`a settings import failure ${stale ? "is discarded after owner change" : "releases the command slot"}`, async ({
    onTestFinished,
  }) => {
    const { createContext, harness, invoke, showProgressSettings, holdImport } = await setup(onTestFinished);
    const current = createContext();
    await harness.emit("session_start", current.ctx);
    const pending = holdImport();
    const running = invoke(current.ctx);
    const result = running.catch((error: unknown) => error);
    try {
      await pending.entered;
      if (stale) await harness.emit("session_tree", current.ctx);
      const failure = new Error("settings module unavailable");
      pending.reject(failure);
      const error = await result;
      if (stale) assert.equal(error, undefined);
      else assert.equal((error as Error).cause, failure);
      Object.assign(current.ctx, { mode: "rpc" });
      await invoke(current.ctx);
      assert.match(current.notifications.at(-1)?.message ?? "", /Edit settings manually:/u);
      assert.equal(showProgressSettings.mock.calls.length, 0);
    } finally {
      pending.release();
      await result;
      await harness.emit("session_shutdown", current.ctx);
    }
  });
}
