import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSession,
  DefaultResourceLoader,
  ExtensionRunner,
  type ModelRegistry,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createHarness } from "../test-harness.js";
import { createInspector, extensionPath, inspectorFirst } from "./inspect.js";
import type { Snapshot } from "./output.js";
import * as sandbox from "./sandbox.js";

const frame: Snapshot = {
  kind: "screen",
  cols: 80,
  rows: 24,
  status: "idle",
  cursor: null,
  tuiMode: "fullscreen",
  pendingReplies: 0,
  header: "Pi",
  text: "private-screen",
};

function mockChild() {
  const request = vi.fn<ReturnType<typeof sandbox.launch>["request"]>(async () => frame);
  const close = vi.fn(async () => {});
  let exit = Promise.withResolvers<void>();
  const launch = vi.spyOn(sandbox, "launch").mockImplementation(() => {
    exit = Promise.withResolvers<void>();
    return { request, close, closed: exit.promise };
  });
  return {
    request,
    close,
    launch,
    get exit() {
      return exit;
    },
  };
}

afterEach(() => vi.restoreAllMocks());

test("rejects unrelated action options, unbounded scripts and invalid matrices before side effects", async () => {
  const { request, launch } = mockChild();
  const { execute } = createHarness();
  for (const args of [
    { action: "start", outcome: "stream" },
    { action: "start", text: "ignored" },
    { action: "start", waitFor: { unexpected: 1 } },
    { action: "start", waitFor: {} },
    { action: "start", sizes: [{ cols: 30, rows: 20 }] },
    { action: "send", record: true },
    { action: "replay", sizes: [{ cols: 0, rows: 20 }] },
    { action: "replay", sizes: Array.from({ length: 7 }, (_, i) => ({ cols: 80, rows: 24 + i })) },
  ])
    await assert.rejects(execute(args), /Invalid pi_debug/);
  assert.equal(launch.mock.calls.length, 0);
  await execute({ action: "start", record: true });
  await execute({ action: "resize", cols: 48, rows: 20 });
  await assert.rejects(execute({ action: "replay", sizes: [{ cols: 48, rows: 20 }] }), /resize/);
  for (let i = 0; i < 30; i++) await execute({ action: "screen" });
  await assert.rejects(execute({ action: "send", text: "overflow" }), /32 steps/);
  assert.equal(request.mock.calls.length, 32);
  await execute({ action: "stop" });
  await execute({ action: "start", record: true });
  for (let i = 0; i < 3; i++) await execute({ action: "send", text: "x".repeat(8192) });
  await assert.rejects(execute({ action: "send", text: "x".repeat(8192) }), /32 KiB/);
  assert.equal(request.mock.calls.length, 36);
  const replay = await execute({ action: "replay" });
  assert.deepEqual(replay.structuredContent, {
    kind: "replay",
    steps: 4,
    runs: [{ cols: 80, rows: 24, status: "ran", checks: 0 }],
  });
  await execute({ action: "stop" });
  await assert.rejects(execute({ action: "replay" }), /start first/);
});

test.each(["abort", "session_shutdown", "session_tree"])("%s prevents relaunch during replay", async (reason) => {
  const { request, launch, close } = mockChild();
  const { execute, emit } = createHarness();
  const controller = new AbortController();
  await execute({ action: "start", record: true });
  const started = Promise.withResolvers<void>();
  request.mockImplementationOnce(async (_command, signal) => {
    assert.ok(signal);
    started.resolve();
    return new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  });
  const result = execute(
    {
      action: "replay",
      sizes: [
        { cols: 55, rows: 20 },
        { cols: 60, rows: 20 },
      ],
    },
    controller.signal,
  );
  await started.promise;
  if (reason === "abort") controller.abort();
  else await emit(reason, {});
  await assert.rejects(result, { name: "AbortError" });
  assert.equal(close.mock.calls.length, 2);
  assert.equal(launch.mock.calls.length, 2);
  await assert.rejects(execute({ action: "replay" }), /start first/);
});

test.each(["outer cancellation", "idle exit"])("drops a completed recording after %s", async (reason) => {
  const { execute, emit } = createHarness();
  const child = mockChild();
  await execute({ action: "start", record: true });
  await execute({ action: "send", text: "private-input" });
  await emit("agent_settled", { aborted: false });
  await execute({ action: "screen" });
  if (reason === "idle exit") {
    child.exit.resolve();
    await child.exit.promise;
  } else await emit("agent_settled", { aborted: true });
  await assert.rejects(execute({ action: "replay" }), /start first/);
  assert.equal(child.launch.mock.calls.length, 1);
  await execute({ action: "start" });
  await assert.rejects(execute({ action: "replay" }), /record: true/);
  await execute({ action: "stop" });
});

test("observes workspace startup failures on the replacement runner before other session_start handlers", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-debug-runner-"));
  const inspector = createInspector([]);
  let runner: ExtensionRunner;
  try {
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir: root,
      settingsManager: SettingsManager.inMemory(),
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      extensionsOverride: inspectorFirst,
      extensionFactories: [
        (api) => {
          api.on("session_start", ({ reason }) => {
            if (reason === "reload") throw new Error("private-error");
          });
        },
        {
          name: "pi-debug",
          factory(api) {
            api.on("session_start", () => inspector.watch(runner));
          },
        },
      ],
    });
    for (const reason of ["startup", "reload"] as const) {
      await loader.reload();
      const { extensions, runtime, errors } = loader.getExtensions();
      assert.deepEqual(errors, []);
      runner = new ExtensionRunner(extensions, runtime, root, SessionManager.inMemory(root), {} as ModelRegistry);
      if (reason === "startup") inspector.watch(runner);
      await runner.emit({ type: "session_start", reason });
      if (reason === "reload")
        assert.deepEqual(inspector.read(runner, frame).errors, [{ extension: null, event: "session_start" }]);
    }
  } finally {
    inspector.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("limits child errors to event categories and detaches from replaced runners", () => {
  type Runner = AgentSession["extensionRunner"];
  const name = "pi-notes";
  const path = extensionPath(name);
  const inspector = createInspector([name]);
  let listener: Parameters<Runner["onError"]>[0] | undefined;
  const unsubscribe = vi.fn();
  const runner = {
    onError(handler: Parameters<Runner["onError"]>[0]) {
      listener = handler;
      return unsubscribe;
    },
    getExtensionPaths: () => [path],
    getRegisteredCommands: () => [{ invocationName: "notes" }, { invocationName: "\x1bprivate-command" }],
    getAllRegisteredTools: () => [],
  } as unknown as Runner;
  inspector.watch(runner);
  assert.ok(listener);
  for (let i = 0; i < 21; i++) {
    listener({ extensionPath: path, event: "session_start", error: "private-error", stack: "private-stack" });
  }
  const info = inspector.read(runner, frame);
  assert.equal(info.errors.length, 20);
  assert.deepEqual(info.errors[0], { extension: name, event: "session_start" });
  assert.equal(info.truncated, true);
  assert.deepEqual(info.commands, ["notes"]);
  assert.doesNotMatch(JSON.stringify(info), /private-|\/repo/);
  assert.equal(unsubscribe.mock.calls.length, 0);
  inspector.watch({ ...runner } as Runner);
  inspector.close();
  assert.equal(unsubscribe.mock.calls.length, 2);
});
