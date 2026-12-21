import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "vitest";
import type { FleetTerminalPort } from "../src/terminals/registry.js";
import { RexAdapter, RexLaunchError } from "../src/terminals/rex.js";

type AdapterOptions = ConstructorParameters<typeof RexAdapter>[0];
type RexResult = Awaited<ReturnType<AdapterOptions["execute"]>>;

const parent = "block:01a26092-9619-7429-b992-b147bf7623a5";
const child = "block:01a26092-96c4-7543-ab8f-3a5d33f850fb";
const session = "session:01a26092-9619-71a7-b75e-39b418013f8a";
const endpoint = "unix:///tmp/rex terminal/server.sock";
const binDirectory = "/opt/Rex bundle/bin";
const environment = { REX_BIN_DIR: binDirectory, REX_BLOCK: parent };
const identity = {
  rex_version: "1.0.2",
  endpoint,
  principal: { transport: "unix", uid: 1000 },
  block_id: parent,
  session_id: session,
};
const splitOptions: Parameters<FleetTerminalPort["spawnSplit"]>[0] = {
  cwd: "/workspace with spaces/project's folder",
  launcherCommand: "/private directory/launcher's path.sh",
  environment: {},
  direction: "right",
  isCurrent: () => true,
};

function json(value: unknown, overrides: Partial<RexResult> = {}): RexResult {
  return { stdout: JSON.stringify(value), code: 0, killed: false, ...overrides };
}

const created = json({ anchor_id: parent, block_ids: [child] });

function harness(replies: Array<RexResult | (() => RexResult)> = [], overrides: Partial<AdapterOptions> = {}) {
  const calls: Parameters<AdapterOptions["execute"]>[] = [];
  const adapter = new RexAdapter({
    platform: "linux",
    uid: 1000,
    environment,
    execute: async (...call) => {
      const index = calls.push(call) - 1;
      const reply = replies[index] ?? [json({ rex_version: "1.0.1" }), json(identity), created][index];
      assert.ok(reply, "unexpected Rex command");
      return typeof reply === "function" ? reply() : reply;
    },
    ...overrides,
  });
  return { adapter, calls };
}

test("Rex validates its pane before launch and targets it with separate arguments in every direction", async () => {
  for (const [direction, rexDirection] of [
    ["right", "right"],
    ["down", "below"],
    ["left", "left"],
    ["up", "above"],
  ] as const) {
    const { adapter, calls } = harness();
    assert.equal(await adapter.assertAvailable(), "1.0.2");
    assert.deepEqual(await adapter.spawnSplit({ ...splitOptions, direction }), {
      terminalId: child,
      version: "1.0.2",
    });
    const common = ["--autostart=false", "--timeout=3s"];
    const binary = join(binDirectory, "rex");
    assert.deepEqual(calls, [
      [binary, [...common, "version", "--json"], { timeoutMs: 5_000 }],
      [binary, [...common, "whoami", "--json"], { timeoutMs: 5_000 }],
      [
        binary,
        [
          ...common,
          "--server",
          endpoint,
          "split",
          "--session",
          session,
          "--block",
          parent,
          `--split=${rexDirection}`,
          "--cwd",
          splitOptions.cwd,
          "--focus=false",
          "--keep-open",
          "--json",
          "--shell=none",
          "--",
          splitOptions.launcherCommand,
        ],
        { timeoutMs: 5_000 },
      ],
    ]);
  }
});

test("Rex permits an explicit Unix socket and uses the verified identity, not REX_SESSION", async () => {
  const { adapter, calls } = harness([], {
    platform: "darwin",
    environment: { ...environment, REX_SERVER: endpoint, REX_SESSION: "stale session" },
  });
  await adapter.spawnSplit(splitOptions);
  assert.deepEqual(calls[1]?.[1].slice(2), ["--server", endpoint, "whoami", "--json"]);
  assert.deepEqual(calls[2]?.[1].slice(2, 9), ["--server", endpoint, "split", "--session", session, "--block", parent]);
});

test("Rex rejects unsupported platforms, incomplete context, and remote selectors without running a command", async () => {
  for (const [overrides, error] of [
    [{ platform: "win32" }, /macOS and Linux only/u],
    [{ environment: {} }, /valid REX_BLOCK/u],
    [{ environment: { ...environment, REX_BLOCK: "editor" } }, /valid REX_BLOCK/u],
    [{ environment: { REX_BLOCK: parent } }, /official Rex CLI at REX_BIN_DIR\/rex/u],
    [{ environment: { ...environment, REX_BIN_DIR: "relative/path" } }, /official Rex CLI/u],
    [{ environment: { ...environment, REX_SERVER: "tcp://server:5555" } }, /local Rex Unix socket/u],
  ] as const) {
    const { adapter, calls } = harness([], overrides);
    await assert.rejects(adapter.assertAvailable(), error);
    assert.equal(calls.length, 0);
  }
  const missing = harness([
    () => {
      throw Object.assign(new Error("raw executable path"), { code: "ENOENT" });
    },
  ]);
  await assert.rejects(missing.adapter.assertAvailable(), { message: /official Rex CLI at REX_BIN_DIR\/rex/u });
  assert.equal(missing.calls.length, 1);
});

test("Rex rejects old or prerelease CLI and server versions and unverified pane identity", async () => {
  for (const overrides of [
    { rex_version: "1.0.0" },
    { rex_version: "1.0.1-preview.3" },
    { principal: { transport: "unix", uid: 1001 } },
    { principal: { transport: "tcp", uid: 1000 } },
    { endpoint: "unix://remote/run/rex.sock" },
    { session_id: "work" },
    { block_id: child },
  ]) {
    const { adapter, calls } = harness([json({ rex_version: "1.0.1" }), json({ ...identity, ...overrides })]);
    await assert.rejects(adapter.assertAvailable(), { name: "RexLaunchError" });
    assert.equal(calls.length, 2);
  }
  for (const version of ["0.1.55", "1.0.0", "2.0.0-preview.1"]) {
    const { adapter, calls } = harness([json({ rex_version: version })]);
    await assert.rejects(adapter.assertAvailable(), /requires Rex stable 1\.0\.1/u);
    assert.equal(calls.length, 1);
  }
});

test("Rex does not parse failed, malformed, or truncated preflight output", async () => {
  for (const [replies, error] of [
    [[json(null, { stdout: "malformed JSON" })], /invalid version JSON/u],
    [[json({ rex_version: "1.0.1" }, { truncated: true })], /version output exceeded/u],
    [[json({ rex_version: "1.0.1" }), json(identity, { truncated: true })], /identity output exceeded/u],
    [[json({ rex_version: "1.0.1" }), json(identity, { code: 4 })], /could not query the Rex identity/u],
  ] as const) {
    await assert.rejects(harness([...replies]).adapter.assertAvailable(), error);
  }
});

test("Rex rejects unsafe launch input and cancels or suppresses stale work before submission", async () => {
  for (const overrides of [
    { cwd: "relative" },
    { launcherCommand: "run-this" },
    { environment: { PI_FLEET_INVITE: "private" } },
    { direction: "constructor" as typeof splitOptions.direction },
    { signal: AbortSignal.abort() },
  ]) {
    const { adapter, calls } = harness();
    await assert.rejects(adapter.spawnSplit({ ...splitOptions, ...overrides }));
    assert.equal(calls.length, 0);
  }
  const stale = harness();
  await stale.adapter.assertAvailable();
  await assert.rejects(stale.adapter.spawnSplit({ ...splitOptions, isCurrent: () => false }), /stale before/u);
  assert.equal(stale.calls.length, 2);
});

test("Rex does not retry definite split rejections or classify them as partial", async () => {
  for (const code of [2, 3]) {
    const { adapter, calls } = harness([
      json({ rex_version: "1.0.1" }),
      json(identity),
      json(null, { code, stdout: "raw diagnostics with a private path" }),
    ]);
    await assert.rejects(adapter.spawnSplit(splitOptions), (error: unknown) => {
      assert.ok(error instanceof RexLaunchError);
      assert.equal(error.splitCreated, false);
      assert.equal(error.terminalId, undefined);
      assert.doesNotMatch(error.message, /private path/u);
      return true;
    });
    assert.equal(calls.length, 3);
  }
});

test("Rex reports an uncertain split as partial and preserves only a verified child ID", async () => {
  for (const [reply, expectedId] of [
    [{ ...created, killed: true }, child],
    [json(null, { code: 4 }), undefined],
    [json(null, { code: 1 }), undefined],
    [json(null, { stdout: "not JSON" }), undefined],
    [json({ anchor_id: child, block_ids: [parent] }), undefined],
    [json({ anchor_id: parent, block_ids: [parent] }), undefined],
    [json({ anchor_id: parent, block_ids: [child, parent] }), undefined],
    [json({ anchor_id: parent, block_ids: ["short-label"] }), undefined],
    [{ ...created, truncated: true }, undefined],
  ] as const) {
    const { adapter, calls } = harness([json({ rex_version: "1.0.1" }), json(identity), reply]);
    await assert.rejects(adapter.spawnSplit(splitOptions), { splitCreated: true, terminalId: expectedId });
    assert.equal(calls.length, 3);
  }
});

test("Rex reports cancellation and ownership changes after submission as partial", async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    let current = true;
    const { adapter, calls } = harness([
      json({ rex_version: "1.0.1" }),
      json(identity),
      () => {
        if (cancel) controller.abort();
        else current = false;
        return created;
      },
    ]);
    await assert.rejects(adapter.spawnSplit({ ...splitOptions, signal: controller.signal, isCurrent: () => current }), {
      splitCreated: true,
      terminalId: child,
      message: cancel ? /cancelled/u : /became stale/u,
    });
    assert.equal(calls.length, 3);
    assert.equal(calls[2]?.[2].signal, controller.signal);
  }
});
