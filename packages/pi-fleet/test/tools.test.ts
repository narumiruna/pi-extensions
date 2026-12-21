import assert from "node:assert/strict";
import type { TSchema } from "typebox";
import { Value } from "typebox/value";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import type { FleetDeliveryAck } from "../src/peers/connection-types.js";
import { type FleetToolController, registerFleetDebugTool, registerFleetTools } from "../src/pi/tools.js";
import type { FleetSnapshot, SpawnSessionResult } from "../src/sessions/controller.js";

type RegisteredTool = {
  name: string;
  description: string;
  promptGuidelines?: string[];
  parameters: {
    properties: Record<
      string,
      { enum?: string[]; default?: number; minimum?: number; maximum?: number; description?: string }
    >;
    required?: string[];
    additionalProperties: boolean;
  };
  outputSchema: TSchema;
  execute(...args: unknown[]): Promise<{
    content: Array<{ text: string }>;
    details: unknown;
    structuredContent: unknown;
  }>;
};

function setup(overrides: Partial<FleetToolController> = {}, mode = "tui") {
  const mock = createMockPi();
  const { ctx } = createMockContext({ mode, hasUI: true });
  const { signal } = new AbortController();
  const calls: unknown[] = [];
  const snapshot: FleetSnapshot = {
    connected: true,
    invite: "pifleet:v1:secret",
    groupId: "private-group",
    acceptsRequests: false,
    peers: [
      {
        protocolVersion: 3,
        sessionId: "peer-1",
        endpointId: "b".repeat(24),
        name: "Peer One",
        cwd: "/tmp/peer",
        pid: 123,
        acceptsRequests: true,
        idle: true,
      },
    ],
  };
  const spawnResult: SpawnSessionResult = {
    sessionId: "child-42",
    name: "Child",
    cwd: "/tmp/child",
    terminal: "tmux",
    terminalId: "%42",
    terminalVersion: "3.4",
    kickoffAccepted: true,
  };
  const acknowledgement: FleetDeliveryAck = { accepted: true, duplicate: false };
  const controller: FleetToolController = {
    spawn: async (_ctx, input) => {
      calls.push({ kind: "spawn", input });
      return spawnResult;
    },
    snapshot: async (requestSignal) => {
      assert.equal(requestSignal, signal);
      return snapshot;
    },
    send: async (_ctx, input, requestSignal) => {
      assert.equal(requestSignal, signal);
      calls.push({ kind: "send", input });
      const issuedAt = Date.now();
      return {
        message: {
          id: "msg_1234567890",
          fromSessionId: "self",
          toSessionId: input.targetSessionId,
          mode: input.mode,
          text: input.text,
          issuedAt,
          expiresAt: issuedAt + 120_000,
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
        },
        acknowledgement,
      };
    },
    kill: async (ctx, sessionId, signal) => {
      calls.push({ kind: "kill", ctx, sessionId, signal });
    },
    wait: async (ctx, sessionId, timeoutMs, signal) => {
      calls.push({ kind: "wait", ctx, sessionId, timeoutMs, signal });
    },
    ...overrides,
  };
  registerFleetTools(mock.pi, controller);
  const tools = mock.tools as RegisteredTool[];
  const updates: unknown[] = [];
  async function execute(name: string, params: object) {
    const tool = tools.find((tool) => tool.name === name);
    assert.ok(tool, `Missing tool: ${name}`);
    const result = await tool.execute(`call-${name}`, params, signal, (update: unknown) => updates.push(update), ctx);
    assert.deepEqual(result.structuredContent, result.details);
    assert.equal(Value.Check(tool.outputSchema, result.structuredContent), true, `${name} output schema`);
    return result;
  }
  return { tools, execute, ctx, signal, calls, updates, snapshot, spawnResult, acknowledgement };
}

test("registers the five fleet tools in order with focused input and output schemas", () => {
  const { tools } = setup();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["fleet_new", "fleet_list", "fleet_send", "fleet_kill", "fleet_wait"],
  );
  for (const tool of tools) {
    assert.equal(tool.parameters.additionalProperties, false);
    assert.ok(tool.outputSchema);
  }
  const [spawn, list, send, kill, wait] = tools.map((tool) => tool.parameters);
  assert.deepEqual(Object.keys(spawn.properties).sort(), ["cwd", "direction", "name", "task", "terminal"]);
  assert.deepEqual(spawn.properties.terminal.enum, ["tmux", "ghostty", "zellij", "herdr", "rex", "zmx"]);
  assert.deepEqual(spawn.properties.direction.enum, ["right", "down", "left", "up"]);
  assert.equal(
    spawn.properties.direction.description,
    "Split direction (default right). Omit for detached zmx sessions.",
  );
  assert.match(tools[0].description, /in a terminal split or detached zmx session,/u);
  assert.equal(
    tools[0].promptGuidelines?.[2],
    "For zmx, omit direction. Show the user the returned attach command and use sessionId for Fleet operations.",
  );
  assert.deepEqual(Object.keys(list.properties), []);
  assert.deepEqual(Object.keys(send.properties).sort(), ["message", "mode", "replyTo", "sessionId"]);
  assert.deepEqual(send.required, ["sessionId", "message"]);
  assert.deepEqual(send.properties.mode.enum, ["notify", "request", "reply"]);
  assert.deepEqual(Object.keys(kill.properties), ["sessionId"]);
  assert.deepEqual(kill.required, ["sessionId"]);
  assert.deepEqual(Object.keys(wait.properties), ["sessionId", "timeoutMs"]);
  assert.deepEqual(wait.required, ["sessionId"]);
  assert.equal(wait.properties.timeoutMs.default, 300_000);
  assert.equal(wait.properties.timeoutMs.minimum, 1);
  assert.equal(wait.properties.timeoutMs.maximum, 3_600_000);
});

test("fleet_new delegates launch input and reports the named child's ID without secrets", async () => {
  const { execute, calls, spawnResult } = setup();
  const input = { direction: "down", task: "check tests", name: "Child", cwd: "/tmp/child" };
  const result = await execute("fleet_new", input);
  assert.deepEqual(calls, [{ kind: "spawn", input }]);
  assert.match(result.content[0].text, /Child.*child-42.*ready.*tmux.*first task was accepted/u);
  assert.doesNotMatch(result.content[0].text, /attach/iu);
  assert.deepEqual(result.details, spawnResult);
  assert.equal(JSON.stringify(result).includes("pifleet:v1"), false);
});

test("fleet_new keeps the exact child directory but sanitizes terminal text", async () => {
  const { execute, spawnResult } = setup();
  spawnResult.cwd = "/tmp/project\u0007 ";
  const result = await execute("fleet_new", { cwd: spawnResult.cwd });
  assert.deepEqual(result.details, spawnResult);
  assert.match(result.content[0].text, /\(\/tmp\/project\)/u);
});

test.each([
  { terminal: "ghostty", direction: "right", version: "1.3.1", label: "Ghostty" },
  { terminal: "zellij", direction: "left", version: "0.44.3", label: "Zellij" },
] as const)(
  "fleet_new forwards and labels an explicit $terminal override",
  async ({ terminal, direction, version, label }) => {
    const { execute, calls, updates, spawnResult } = setup({}, "rpc");
    delete spawnResult.name;
    spawnResult.terminal = terminal;
    spawnResult.terminalVersion = version;
    if (terminal === "ghostty") spawnResult.ghosttyVersion = version;
    spawnResult.kickoffAccepted = false;
    const result = await execute("fleet_new", { terminal, direction });
    assert.deepEqual(calls, [{ kind: "spawn", input: { terminal, direction } }]);
    assert.deepEqual(updates, [
      {
        content: [{ type: "text", text: `Preparing a Pi session launch using ${label}…` }],
        details: { phase: "preparing", terminal },
      },
    ]);
    assert.ok(result.content[0].text.includes(`child-42 is ready in ${label}`));
    assert.match(result.content[0].text, /No first task was sent/u);
    assert.deepEqual(result.details, spawnResult);
  },
);

test.for([
  { input: { terminal: "zmx", task: "private task" }, prefix: "", command: "zmx attach" },
  { input: {}, prefix: "work-", command: "env -u ZMX_SESSION_PREFIX zmx attach" },
])("fleet_new reports the Pi ID and a detached zmx attach command: $command", async ({ input, prefix, command }) => {
  const { execute, calls, updates, spawnResult } = setup({}, "rpc");
  const terminalId = `${prefix}pifleet-0123456789abcdef01234567`;
  spawnResult.terminal = "zmx";
  spawnResult.terminalId = terminalId;
  spawnResult.terminalVersion = "1.0.2";
  spawnResult.kickoffAccepted = "task" in input;
  const result = await execute("fleet_new", input);
  assert.deepEqual(calls, [{ kind: "spawn", input }]);
  const progress = input.terminal
    ? "Preparing a detached zmx session…"
    : "Preparing a Pi session launch using the configured terminal preference…";
  assert.deepEqual(updates, [
    {
      content: [{ type: "text", text: progress }],
      details: { phase: "preparing", terminal: input.terminal ?? "configured" },
    },
  ]);
  assert.deepEqual(result.details, spawnResult);
  const text = result.content[0].text;
  assert.match(text, /Child.*child-42.*ready.*detached zmx session/u);
  assert.match(text, spawnResult.kickoffAccepted ? /first task was accepted/u : /No first task was sent/u);
  assert.ok(text.endsWith(`\nAttach: ${command} ${terminalId}`));
  assert.doesNotMatch(text, /private task|split/u);
});

test("fleet_new never interpolates arbitrary terminal output into a zmx command", async () => {
  const { execute, spawnResult } = setup();
  spawnResult.terminal = "zmx";
  spawnResult.terminalId = "pifleet-0123456789abcdef01234567; echo unsafe";
  await assert.rejects(execute("fleet_new", { terminal: "zmx" }), /invalid.*zmx/iu);
});

test("fleet_debug includes zmx in its input and diagnostic output schemas", async () => {
  const mock = createMockPi();
  registerFleetDebugTool(mock.pi, {
    diagnose: async (_ctx, terminal) => {
      assert.equal(terminal, "zmx");
      return {
        defaultTerminal: "zmx",
        launchTimeoutMs: 15_000,
        confirmSessionLaunch: true,
        settingsInvalid: false,
        joined: false,
        acceptsRequests: false,
        terminal: { source: "override", backend: terminal, status: "available", version: "1.0.2" },
      };
    },
  });
  const [debug] = mock.tools as RegisteredTool[];
  assert.ok(debug.parameters.properties.terminal.enum?.includes("zmx"));
  const result = await debug.execute("debug", { terminal: "zmx" }, undefined, undefined, createMockContext().ctx);
  assert.ok(Value.Check(debug.outputSchema, result.structuredContent));
  assert.match(result.content[0].text, /zmx 1\.0\.2: preflight passed/u);
});

test("fleet_list shows idle and busy peers, sanitizes display fields, and omits group secrets", async () => {
  const { execute, snapshot } = setup();
  const busy = {
    ...snapshot.peers[0],
    sessionId: "peer-2",
    name: "Peer\nTwo\u001b",
    cwd: "/tmp/second\u0007",
    acceptsRequests: false,
    idle: false,
  };
  snapshot.peers.push(busy);
  const result = await execute("fleet_list", {});
  assert.match(result.content[0].text, /Peer One.*peer-1.*idle.*requests allowed/u);
  assert.match(result.content[0].text, /Peer Two.*peer-2.*busy.*requests blocked/u);
  assert.deepEqual(result.details, {
    connected: true,
    peers: [snapshot.peers[0], { ...busy, name: "Peer Two", cwd: "/tmp/second" }],
    truncated: false,
  });
  assert.doesNotMatch(JSON.stringify(result), /pifleet:v1|private-group/u);
});

test("fleet_list distinguishes a disconnected session from an empty group with discovery issues", async () => {
  const { execute, snapshot } = setup();
  snapshot.connected = false;
  const disconnected = await execute("fleet_list", {});
  assert.match(disconnected.content[0].text, /not connected/u);
  assert.deepEqual(disconnected.details, { connected: false, peers: [] });

  snapshot.connected = true;
  snapshot.peers = [];
  snapshot.discoveryIssues = [{ code: "peer_unreachable", sessionId: "peer-1", endpointId: "b".repeat(24) }];
  snapshot.discoverySaturated = true;
  const result = await execute("fleet_list", {});
  assert.match(result.content[0].text, /no other live sessions/u);
  assert.match(result.content[0].text, /transport issue/u);
  assert.deepEqual(result.details, {
    connected: true,
    peers: [],
    truncated: false,
    discoveryIssues: snapshot.discoveryIssues,
    discoverySaturated: true,
  });
  assert.doesNotMatch(JSON.stringify(result), /pifleet:v1|private-group/u);
});

test("fleet_list bounds the combined text, details, and structured content by UTF-8 bytes", async () => {
  const { execute, snapshot } = setup();
  snapshot.peers = Array.from({ length: 64 }, (_, index) => ({
    protocolVersion: 3,
    sessionId: `peer-${index}`,
    endpointId: index.toString(16).padStart(24, "0"),
    name: `Peer ${index} ${"名".repeat(60)}`,
    cwd: `/${"界".repeat(1_365)}`,
    pid: index + 1,
    acceptsRequests: false,
    idle: false,
  }));
  const result = await execute("fleet_list", {});
  const { peers, truncated } = result.details as { peers: FleetSnapshot["peers"]; truncated: boolean };
  assert.ok(Buffer.byteLength(JSON.stringify(result), "utf8") <= 40 * 1024);
  assert.ok(peers.length > 0 && peers.length < snapshot.peers.length);
  assert.equal(truncated, true);
  assert.ok(peers.every((peer) => result.content[0].text.includes(peer.sessionId)));
});

test("fleet_send defaults to notify, supports requests, and correlates implicit and explicit replies", async () => {
  const { execute, calls, acknowledgement } = setup();
  const sessionId = "peer-1";
  const replyTo = "msg_original_1234";
  const result = await execute("fleet_send", { sessionId, message: "status" });
  assert.match(result.content[0].text, /accepted message.*does not prove remote task completion/u);
  assert.deepEqual(result.details, { sessionId, messageId: "msg_1234567890", accepted: true, duplicate: false });
  await execute("fleet_send", { sessionId, message: "review", mode: "request" });
  await execute("fleet_send", { sessionId, message: "done", replyTo });
  acknowledgement.duplicate = true;
  const duplicate = await execute("fleet_send", { sessionId, message: "done", mode: "reply", replyTo });
  assert.match(duplicate.content[0].text, /duplicate/u);
  assert.deepEqual(duplicate.details, { sessionId, messageId: "msg_1234567890", accepted: true, duplicate: true });
  assert.deepEqual(calls, [
    { kind: "send", input: { targetSessionId: sessionId, text: "status", mode: "notify" } },
    { kind: "send", input: { targetSessionId: sessionId, text: "review", mode: "request" } },
    { kind: "send", input: { targetSessionId: sessionId, text: "done", mode: "reply", replyTo } },
    { kind: "send", input: { targetSessionId: sessionId, text: "done", mode: "reply", replyTo } },
  ]);
});

test("fleet_send rejects missing fields and inconsistent reply modes before sending", async () => {
  const { execute, calls } = setup();
  const input = { sessionId: "peer-1", message: "review" };
  await assert.rejects(execute("fleet_send", { message: "missing id" }), /sessionId/u);
  await assert.rejects(execute("fleet_send", { ...input, message: "" }), /message/u);
  await assert.rejects(execute("fleet_send", { ...input, mode: "reply" }), /replyTo/u);
  await assert.rejects(execute("fleet_send", { ...input, replyTo: "" }), /replyTo/u);
  for (const mode of ["notify", "request"]) {
    await assert.rejects(execute("fleet_send", { ...input, mode, replyTo: "msg_original_1234" }), /replyTo/u);
  }
  assert.deepEqual(calls, []);
});

test("fleet_send reports rejected acknowledgements without terminal controls", async () => {
  const { execute, acknowledgement } = setup();
  acknowledgement.accepted = false;
  acknowledgement.error = "Target session\u001b]0;owned\u0007 does not allow agent requests\r";
  acknowledgement.code = "requests_disabled";
  await assert.rejects(
    execute("fleet_send", { sessionId: "peer-1", mode: "request", message: "review" }),
    (error: unknown) =>
      error instanceof Error &&
      /requests_disabled.*does not allow agent requests/u.test(error.message) &&
      !error.message.includes("\u001b") &&
      !error.message.includes("\u0007") &&
      !error.message.includes("\r"),
  );
});

test("fleet_kill delegates a direct child shutdown request without claiming process exit", async () => {
  const { execute, ctx, signal, calls } = setup();
  const sessionId = "child-42";
  const result = await execute("fleet_kill", { sessionId });
  assert.deepEqual(calls, [{ kind: "kill", ctx, sessionId, signal }]);
  assert.match(result.content[0].text, /Shutdown requested.*child-42.*exit is not confirmed/u);
  assert.deepEqual(result.details, { sessionId, shutdownRequested: true });
});

test("fleet_wait passes the default and explicit timeout bounds and reports idle without implying success", async () => {
  const { execute, ctx, signal, calls } = setup();
  const sessionId = "peer-1";
  const result = await execute("fleet_wait", { sessionId });
  assert.match(result.content[0].text, /peer-1 is idle.*does not prove task success/u);
  assert.deepEqual(result.details, { sessionId, idle: true });
  await execute("fleet_wait", { sessionId, timeoutMs: 1 });
  await execute("fleet_wait", { sessionId, timeoutMs: 3_600_000 });
  assert.deepEqual(calls, [
    { kind: "wait", ctx, sessionId, timeoutMs: 300_000, signal },
    { kind: "wait", ctx, sessionId, timeoutMs: 1, signal },
    { kind: "wait", ctx, sessionId, timeoutMs: 3_600_000, signal },
  ]);
});

test("fleet_wait rejects non-integer and out-of-range timeouts", async () => {
  const { execute, calls } = setup();
  for (const timeoutMs of [0, 1.5, 3_600_001]) {
    await assert.rejects(execute("fleet_wait", { sessionId: "peer-1", timeoutMs }), /timeoutMs/u);
  }
  assert.deepEqual(calls, []);
});

test("fleet_kill and fleet_wait propagate controller failures", async () => {
  const { execute } = setup({
    kill: async () => {
      throw new Error("Not a direct child");
    },
    wait: async () => {
      throw new Error("Timed out");
    },
  });
  await assert.rejects(execute("fleet_kill", { sessionId: "unrelated" }), /Not a direct child/u);
  await assert.rejects(execute("fleet_wait", { sessionId: "peer-1" }), /Timed out/u);
});
