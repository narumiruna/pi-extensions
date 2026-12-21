import assert from "node:assert/strict";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import {
  createGroup,
  type FleetMessage,
  type FleetPeerDescription,
  formatInvite,
} from "../src/peers/protocol/index.js";
import type { FleetDeliveryAck, FleetTransportOptions } from "../src/peers/transport.js";
import { FleetController, type FleetControllerDependencies } from "../src/sessions/controller.js";

class FakeTransport {
  started = false;
  stopped = 0;
  messages: FleetMessage[] = [];
  peers: FleetPeerDescription[] = [];
  startHook?: () => Promise<void>;
  listPeersHook?: () => Promise<FleetPeerDescription[]>;
  get endpointManifest() {
    return {
      directory: "/tmp/pi-fleet-test",
      endpointId: "endpoint1234",
      socketPath: "/tmp/pi-fleet-test/endpoint1234.sock",
      manifestPath: "/tmp/pi-fleet-test/endpoint1234.json",
      peer: this.options.peer,
    };
  }

  constructor(readonly options: FleetTransportOptions) {}
  async start() {
    await this.startHook?.();
    this.started = true;
  }
  async stop() {
    this.stopped += 1;
  }
  async listPeers() {
    return this.listPeersHook ? this.listPeersHook() : [...this.peers];
  }
  async getLaunchId(): Promise<string | undefined> {
    assert.fail("unexpected launch lookup");
  }
  async waitForIdle() {
    assert.fail("unexpected wait");
  }
  async requestShutdown() {
    assert.fail("unexpected shutdown");
  }
  async send(_target: string, message: FleetMessage): Promise<FleetDeliveryAck> {
    this.messages.push(message);
    return { accepted: true, duplicate: false };
  }
  setAcceptsRequests(value: boolean) {
    this.options.peer.acceptsRequests = value;
  }
  get peerDescription() {
    return { ...this.options.peer, idle: this.options.isIdle?.() ?? true, endpointId: "a".repeat(24) };
  }
}

function dependencies(
  overrides: Partial<FleetControllerDependencies> = {},
): FleetControllerDependencies & { transports: FakeTransport[] } {
  const transports: FakeTransport[] = [];
  return {
    transports,
    createTransport: (options) => {
      const transport = new FakeTransport(options);
      transports.push(transport);
      return transport;
    },
    createTerminal: (terminal) => assert.fail(`unexpected terminal: ${terminal}`),
    resolveInvocation: () => ({ command: "/bin/pi", args: [] }),
    createLauncher: async () => ({
      path: "/tmp/pi-fleet-test/launch.sh",
      command: "/tmp/pi-fleet-test/launch.sh",
      cleanup: async () => undefined,
    }),
    realpath: async (value) => value,
    isDirectory: async () => true,
    now: () => 1_800_000_000_000,
    randomId: (prefix) => `${prefix}_1234567890abcdef`,
    sleep: async () => undefined,
    environment: {},
    ...overrides,
  };
}

test("factory and ordinary session start create no resources or warning", async () => {
  const mock = createMockPi();
  const deps = dependencies();
  const controller = new FleetController(mock.pi, deps);
  assert.equal(deps.transports.length, 0);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  assert.equal(deps.transports.length, 0);
  assert.deepEqual(context.notifications, []);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  assert.equal(context.statuses.get("fleet"), undefined);
});

test("a multiline task or message over 16 KiB in UTF-8 cannot launch or send", async () => {
  const deps = dependencies();
  const controller = new FleetController(createMockPi().pi, deps);
  const { ctx } = createMockContext({ mode: "tui" });
  await controller.sessionStart({ reason: "startup" }, ctx);
  const text = `a\n${"界".repeat(5461)}`;
  assert.equal(Buffer.byteLength(text), 16 * 1024 + 1);
  await assert.rejects(controller.spawn(ctx, { task: text, terminal: "tmux" }), /task is invalid or too large/);
  assert.equal(deps.transports.length, 0);
  await controller.startNewGroup(ctx, false);
  await assert.rejects(controller.send(ctx, { targetSessionId: "peer", mode: "notify", text }), /message is too large/);
  await controller.sessionShutdown({ reason: "quit" }, ctx);
});

test("child launch envelope is consumed, redacted, named, and joined quietly", async () => {
  const mock = createMockPi();
  const environment: NodeJS.ProcessEnv = {
    PI_FLEET_INVITE: formatInvite(createGroup(Buffer.alloc(32, 9)).secret),
    PI_FLEET_PARENT_SESSION_ID: "parent",
    PI_FLEET_LAUNCH_ID: "launch_1234567890",
    PI_FLEET_KICKOFF_CAPABILITY: "kickoff_1234567890abcdef",
    PI_FLEET_SHUTDOWN_KEY: Buffer.alloc(32, 17).toString("base64url"),
    PI_FLEET_CHILD_NAME: "Child",
    PI_FLEET_ACCEPT_REQUESTS: "0",
    PI_FLEET_MODEL_PROVIDER: "provider",
    PI_FLEET_MODEL_ID: "model",
    PI_FLEET_THINKING: "high",
  };
  const deps = dependencies({ environment });
  const controller = new FleetController(mock.pi, deps);
  const inheritedModel = { provider: "provider", id: "model" };
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    modelRegistry: { find: () => inheritedModel },
    sessionManager: {
      getSessionId: () => "test-session",
      getSessionName: () => undefined,
      getEntries: () => [],
      getBranch: () => [
        {
          type: "custom_message",
          customType: "pi-fleet-message",
          details: {
            message: {
              id: "msg_previous_1234",
              mode: "kickoff",
              launchId: "launch_1234567890",
            },
          },
        },
      ],
    },
  });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  assert.equal(Object.keys(environment).length, 0);
  assert.equal(deps.transports.length, 1);
  assert.equal(deps.transports[0]?.started, true);
  assert.deepEqual(deps.transports[0]?.options.seenMessageIds, ["msg_previous_1234"]);
  assert.equal(deps.transports[0]?.options.kickoffCapability, "kickoff_1234567890abcdef");
  assert.equal(deps.transports[0]?.options.kickoffConsumed, true);
  assert.deepEqual(deps.transports[0]?.options.parent?.shutdownKey, Buffer.alloc(32, 17));
  assert.equal(deps.transports[0]?.options.parent?.sessionId, "parent");
  assert.deepEqual(context.notifications, []);
  assert.equal(mock.sessionName, "Child");
  assert.deepEqual(mock.setModels, [inheritedModel]);
  assert.deepEqual(mock.thinkingLevels, ["high"]);
  assert.equal(JSON.stringify(context.notifications).includes("pifleet:v1"), false);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  assert.equal(deps.transports[0]?.stopped, 1);
  await assert.rejects(controller.snapshot(), /stale/u);
});

test("a launched session exposes live Pi state and only its active launch can abort and shut it down", async () => {
  const mock = createMockPi();
  const deps = dependencies({
    environment: {
      PI_FLEET_INVITE: formatInvite(createGroup().secret),
      PI_FLEET_PARENT_SESSION_ID: "parent",
      PI_FLEET_LAUNCH_ID: "launch",
      PI_FLEET_KICKOFF_CAPABILITY: "kickoff",
      PI_FLEET_SHUTDOWN_KEY: Buffer.alloc(32, 7).toString("base64url"),
    },
  });
  let idle = true;
  let queued = false;
  const actions: string[] = [];
  const { ctx } = createMockContext({
    mode: "tui",
    isIdle: () => idle,
    hasPendingMessages: () => queued,
    abort: () => actions.push("abort"),
    shutdown: () => actions.push("shutdown"),
  });
  const child = new FleetController(mock.pi, deps);
  await child.sessionStart({ reason: "startup" }, ctx);
  const first = deps.transports[0].options;
  assert.equal(first.isIdle?.(), true);
  queued = true;
  assert.equal(first.isIdle?.(), false);
  queued = false;
  idle = false;
  assert.equal(first.isIdle?.(), false);
  await assert.rejects(child.wait(ctx, "test-session"), /current session/u);
  await assert.rejects(child.wait(ctx, "peer", 0), /timeoutMs/u);
  await child.sessionShutdown({ reason: "reload" }, ctx);

  let acceptedDuringStart: boolean | undefined;
  deps.createTransport = (options) => {
    const transport = new FakeTransport(options);
    transport.startHook = async () => {
      acceptedDuringStart = options.parent?.onShutdown();
    };
    deps.transports.push(transport);
    return transport;
  };
  const reloaded = new FleetController(mock.pi, deps);
  await reloaded.sessionStart({ reason: "reload" }, ctx);
  assert.equal(acceptedDuringStart, false);
  assert.equal(first.parent?.onShutdown(), false);
  assert.deepEqual(actions, []);
  const current = deps.transports[1].options;
  assert.deepEqual(current.parent?.shutdownKey, Buffer.alloc(32, 7));
  assert.equal(current.parent?.onShutdown(), true);
  assert.deepEqual(actions, ["abort", "shutdown"]);
  await reloaded.sessionShutdown({ reason: "quit" }, ctx);
});

test("reload hands membership only to the same session manager", async () => {
  const mock = createMockPi();
  const firstDeps = dependencies();
  const first = new FleetController(mock.pi, firstDeps);
  const sessionManager = {
    getSessionId: () => "same-session",
    getSessionName: () => undefined,
    getBranch: () => [],
    getEntries: () => [],
  };
  const context = createMockContext({ mode: "tui", hasUI: true, sessionManager });
  await first.sessionStart({ reason: "startup" }, context.ctx);
  await first.startNewGroup(context.ctx, false);
  const groupId = firstDeps.transports[0]?.options.group.id;
  await first.sessionShutdown({ reason: "reload" }, context.ctx);

  const secondDeps = dependencies();
  const second = new FleetController(mock.pi, secondDeps);
  await second.sessionStart({ reason: "reload" }, context.ctx);
  assert.equal(secondDeps.transports[0]?.options.group.id, groupId);
  assert.equal(context.notifications.length, 0);

  const otherDeps = dependencies();
  const other = new FleetController(mock.pi, otherDeps);
  const otherContext = createMockContext({
    mode: "tui",
    hasUI: true,
    sessionManager: { ...sessionManager, getSessionId: () => "other-session" },
  });
  await other.sessionStart({ reason: "new" }, otherContext.ctx);
  assert.equal(otherDeps.transports.length, 0);
  await second.sessionShutdown({ reason: "quit" }, context.ctx);
  await other.sessionShutdown({ reason: "quit" }, otherContext.ctx);
});

test("partial group startup stops its transport and leaves disconnected state", async () => {
  const mock = createMockPi();
  let transport: FakeTransport | undefined;
  const deps = dependencies({
    createTransport: (options) => {
      transport = new FakeTransport(options);
      transport.startHook = async () => {
        throw new Error("partial startup failed");
      };
      return transport;
    },
  });
  const controller = new FleetController(mock.pi, deps);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await assert.rejects(controller.startNewGroup(context.ctx, false), /partial startup/u);
  assert.equal(transport?.stopped, 1);
  assert.deepEqual(await controller.snapshot(), {
    connected: false,
    acceptsRequests: false,
    peers: [],
  });
  assert.equal(context.statuses.get("fleet"), undefined);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("concurrent group starts publish one transport without leaking the loser", async () => {
  const mock = createMockPi();
  const transports: FakeTransport[] = [];
  let releaseStart!: () => void;
  let signalStartEntered!: () => void;
  const startEntered = new Promise<void>((resolve) => {
    signalStartEntered = resolve;
  });
  const startReleased = new Promise<void>((resolve) => {
    releaseStart = resolve;
  });
  const deps = dependencies({
    createTransport: (options) => {
      const transport = new FakeTransport(options);
      transport.startHook = async () => {
        signalStartEntered();
        await startReleased;
      };
      transports.push(transport);
      return transport;
    },
  });
  const controller = new FleetController(mock.pi, deps);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const first = controller.startNewGroup(context.ctx, false);
  await startEntered;
  const second = controller.startNewGroup(context.ctx, false);
  assert.equal(transports.length, 1);
  releaseStart();
  const [firstSnapshot, secondSnapshot] = await Promise.all([first, second]);
  assert.equal(transports.length, 1);
  assert.equal(secondSnapshot.groupId, firstSnapshot.groupId);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  assert.equal(transports[0]?.stopped, 1);
});

test("the newest start survives overlapping shutdown and replacement", async () => {
  const deps = dependencies();
  const controller = new FleetController(createMockPi().pi, deps);
  const first = createMockContext({ mode: "tui" }).ctx;
  const skipped = createMockContext({ mode: "tui" }).ctx;
  const next = createMockContext({ mode: "tui" }).ctx;
  await controller.sessionStart({ reason: "startup" }, first);
  await controller.startNewGroup(first, false);
  const stopped = Promise.withResolvers<void>();
  const transport = deps.transports[0];
  let stops = 0;
  transport.stop = async () => {
    stops++;
    await stopped.promise;
  };
  const closing = controller.sessionShutdown({ reason: "quit" }, first);
  const replacing = controller.sessionStart({ reason: "new" }, skipped);
  const starting = controller.sessionStart({ reason: "new" }, next);
  assert.equal(controller.isCurrent(first), false);
  stopped.resolve();
  await Promise.all([closing, replacing, starting]);
  assert.equal(stops, 1);
  assert.equal(controller.isCurrent(skipped), false);
  assert.equal(controller.isCurrent(next), true);
  assert.equal((await controller.snapshot()).connected, false);
  await controller.sessionShutdown({ reason: "quit" }, next);
});

test("a failed stop clears the old owner and does not poison the next session", async () => {
  const deps = dependencies();
  const controller = new FleetController(createMockPi().pi, deps);
  const first = createMockContext({ mode: "tui" }).ctx;
  const next = createMockContext({ mode: "tui" }).ctx;
  await controller.sessionStart({ reason: "startup" }, first);
  await controller.startNewGroup(first, false);
  const transport = deps.transports[0];
  transport.stop = async () => {
    throw new Error("stop failed");
  };
  await assert.rejects(controller.sessionStart({ reason: "new" }, next), /stop failed/u);
  assert.equal(controller.isCurrent(first), false);
  assert.deepEqual(transport.options.group.secret, Buffer.alloc(32));
  await controller.sessionStart({ reason: "new" }, next);
  assert.equal(controller.isCurrent(next), true);
  await controller.sessionShutdown({ reason: "quit" }, next);
});

test("snapshot rejects a result that completes after session shutdown", async () => {
  const mock = createMockPi();
  const deps = dependencies();
  const controller = new FleetController(mock.pi, deps);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await controller.startNewGroup(context.ctx, false);
  let resolveList!: (peers: FleetPeerDescription[]) => void;
  const transport = deps.transports[0];
  assert.ok(transport);
  transport.listPeersHook = () =>
    new Promise((resolve) => {
      resolveList = resolve;
    });
  const snapshot = controller.snapshot();
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  resolveList([]);
  await assert.rejects(snapshot, /stale/u);
});

test("deferred requests stay busy between turns and reset with the session", async () => {
  const deps = dependencies();
  const controller = new FleetController(createMockPi().pi, deps);
  let idle = true;
  const { ctx } = createMockContext({ mode: "rpc", isIdle: () => idle });
  await controller.sessionStart({ reason: "startup" }, ctx);
  await controller.startNewGroup(ctx, true);
  const { isIdle, onMessage } = deps.transports[0].options;
  const message = {
    id: "msg_deferred",
    fromSessionId: "peer",
    toSessionId: "test-session",
    text: "Review this change",
    issuedAt: Date.now(),
    expiresAt: Date.now() + 120_000,
  };
  await onMessage({ ...message, mode: "notify" }, controller.sessionSignal);
  assert.equal(isIdle?.(), true);
  const first = { ...message, mode: "request" } as const;
  const second = { ...first, id: "msg_second" };
  await onMessage(first, controller.sessionSignal);
  await onMessage(second, controller.sessionSignal);
  assert.equal(isIdle?.(), false);
  idle = false;
  controller.beforeAgentStart(ctx, { message: first });
  controller.agentStart(ctx);
  idle = true;
  assert.equal(isIdle?.(), false);
  idle = false;
  controller.beforeAgentStart(ctx, { message: second });
  controller.agentStart(ctx);
  assert.equal(isIdle?.(), false);
  idle = true;
  assert.equal(isIdle?.(), true);

  await onMessage({ ...first, id: "msg_dropped" }, controller.sessionSignal);
  assert.equal(isIdle?.(), false);
  await controller.sessionShutdown({ reason: "quit" }, ctx);
  await controller.sessionStart({ reason: "startup" }, ctx);
  await controller.startNewGroup(ctx, true);
  assert.equal(deps.transports[1].options.isIdle?.(), true);
  await controller.sessionShutdown({ reason: "quit" }, ctx);
});

test("a failed preparation releases the dropped deferred batch, even without a startup event", async () => {
  let now = Date.now();
  let idle = true;
  let queued = false;
  const deps = dependencies({ now: () => now });
  const controller = new FleetController(createMockPi().pi, deps);
  const { ctx } = createMockContext({ mode: "rpc", isIdle: () => idle, hasPendingMessages: () => queued });
  await controller.sessionStart({ reason: "startup" }, ctx);
  await controller.startNewGroup(ctx, true);
  const { isIdle, onMessage } = deps.transports[0].options;
  const request = (id: string): FleetMessage => ({
    id,
    fromSessionId: "peer",
    toSessionId: "test-session",
    mode: "request",
    text: "work",
    issuedAt: now,
    expiresAt: now + 120_000,
  });
  const first = request("msg_preparing");
  await onMessage(first, controller.sessionSignal);
  await onMessage(request("msg_skipped"), controller.sessionSignal);
  idle = false;
  controller.beforeAgentStart(ctx, { message: first });
  assert.equal(isIdle?.(), false);
  idle = true;
  assert.equal(isIdle?.(), true);

  await onMessage(request("msg_unobserved"), controller.sessionSignal);
  assert.equal(isIdle?.(), false);
  now += 120_001;
  queued = true;
  assert.equal(isIdle?.(), false);
  queued = false;
  assert.equal(isIdle?.(), false);
  now += 120_001;
  assert.equal(isIdle?.(), true);
  await controller.sessionShutdown({ reason: "quit" }, ctx);
});

test("incoming modes use follow-up delivery and only requests trigger a turn", async () => {
  const mock = createMockPi();
  const deps = dependencies();
  const controller = new FleetController(mock.pi, deps);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await controller.startNewGroup(context.ctx, true);
  const receive = deps.transports[0]?.options.onMessage;
  assert.ok(receive);
  const issuedAt = Date.now();
  const expiry = { issuedAt, expiresAt: issuedAt + 120_000 };
  const deliverySignal = new AbortController().signal;
  await receive(
    {
      id: "msg_notify_123456",
      fromSessionId: "peer",
      fromName: "Peer",
      fromCwd: "/tmp/peer",
      toSessionId: "test-session",
      mode: "notify",
      text: "hello",
      ...expiry,
    },
    deliverySignal,
  );
  await receive(
    {
      id: "msg_request_12345",
      fromSessionId: "peer",
      toSessionId: "test-session",
      mode: "request",
      text: "check tests",
      ...expiry,
    },
    deliverySignal,
  );
  await receive(
    {
      id: "msg_reply_1234567",
      fromSessionId: "peer",
      toSessionId: "test-session",
      mode: "reply",
      text: "done",
      replyTo: "msg_request_12345",
      ...expiry,
    },
    deliverySignal,
  );
  await receive(
    {
      id: "msg_kickoff_12345",
      fromSessionId: "peer",
      toSessionId: "test-session",
      mode: "kickoff",
      text: "begin",
      launchId: "launch_12345678",
      ...expiry,
    },
    deliverySignal,
  );
  assert.deepEqual(
    mock.sentMessages.map(({ options }) => options),
    [
      { deliverAs: "followUp", triggerTurn: false },
      { deliverAs: "followUp", triggerTurn: true },
      { deliverAs: "followUp", triggerTurn: false },
      { deliverAs: "followUp", triggerTurn: true },
    ],
  );
  assert.equal(JSON.stringify(mock.sentMessages).includes("/tmp/peer"), true);
  assert.match(
    JSON.stringify(mock.sentMessages),
    /fleet_send with sessionId peer, mode reply, and replyTo msg_request_12345/u,
  );
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});
