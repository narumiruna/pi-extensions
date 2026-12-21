import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import {
  FleetController,
  type FleetControllerDependencies,
  type FleetTerminal,
  type FleetTerminalPort,
  type FleetTransportPort,
  type SpawnSessionInput,
} from "../src/fleet-controller.js";
import type { FleetMessage, FleetPeerDescription } from "../src/protocol.js";
import { RexLaunchError } from "../src/rex.js";
import {
  createInMemoryFleetSettingsRuntime,
  DEFAULT_FLEET_SETTINGS,
  type FleetSettings,
  type FleetSettingsPatch,
  type FleetSettingsRuntime,
  type FleetSettingsState,
} from "../src/settings.js";
import { type DetachedTerminalPort, terminalCheckError } from "../src/terminal.js";
import { TmuxLaunchError } from "../src/tmux.js";
import type { FleetDeliveryAck, FleetSendAuthorization, FleetTransportOptions } from "../src/transport.js";
import { ZellijLaunchError } from "../src/zellij.js";
import { ZmxLaunchError } from "../src/zmx.js";
import { fleetDebugFixture } from "./debug-fixture.js";

const zmxId = "pifleet-0123456789abcdef01234567";

class SpawnTransport implements FleetTransportPort {
  peers: FleetPeerDescription[] = [];
  messages: FleetMessage[] = [];
  authorizations: Array<FleetSendAuthorization | undefined> = [];
  stopped = 0;
  beforeList?: () => void;
  readonly endpointManifest = {
    directory: "/tmp/pi-fleet-spawn-test",
    socketPath: "/tmp/pi-fleet-spawn-test/endpoint.sock",
    manifestPath: "/tmp/pi-fleet-spawn-test/endpoint.json",
  };
  constructor(readonly options: FleetTransportOptions) {}
  async start() {}
  async stop() {
    this.stopped += 1;
  }
  async listPeers() {
    this.beforeList?.();
    return [...this.peers];
  }
  async getLaunchId(sessionId: string) {
    return (await this.listPeers()).find((peer) => peer.sessionId === sessionId)?.launchId;
  }
  async waitForIdle() {
    assert.fail("unexpected wait");
  }
  requestShutdown = vi.fn<FleetTransportPort["requestShutdown"]>(async () => undefined);
  async send(
    _targetSessionId: string,
    message: FleetMessage,
    _signal?: AbortSignal,
    authorization?: FleetSendAuthorization,
  ): Promise<FleetDeliveryAck> {
    this.messages.push(message);
    this.authorizations.push(authorization);
    return { accepted: true, duplicate: false };
  }
  setAcceptsRequests(value: boolean) {
    this.options.peer.acceptsRequests = value;
  }
  get peerDescription() {
    return { ...this.options.peer, idle: true, endpointId: "a".repeat(24) };
  }
}

function harness(options: { ready?: boolean; launchError?: Error; rejectKickoff?: boolean } = {}) {
  const mock = createMockPi();
  const transports: SpawnTransport[] = [];
  type SplitTerminal = Exclude<FleetTerminal, "zmx">;
  const zmxCalls: Parameters<DetachedTerminalPort["spawnDetached"]>[0][] = [];
  const splitCalls: Record<SplitTerminal, Parameters<FleetTerminalPort["spawnSplit"]>[0][]> = {
    tmux: [],
    ghostty: [],
    zellij: [],
    herdr: [],
    rex: [],
  };
  const versions = { tmux: "3.4", ghostty: "1.3.1", zellij: "0.44.3", herdr: "0.9.5", rex: "1.0.1" };
  let now = 1_800_000_000_000;
  let tmuxCreated = 0;
  let ghosttyCreated = 0;
  let zellijCreated = 0;
  let herdrCreated = 0;
  let rexCreated = 0;
  let launcherCleaned = false;
  const launcherEnvironments: Array<Readonly<Record<string, string>> | undefined> = [];
  let cleanupStateAtFirstPoll: boolean | undefined;
  let pendingPeer: FleetPeerDescription | undefined;
  const registerChild = (spawnOptions: Parameters<DetachedTerminalPort["spawnDetached"]>[0]) => {
    if (options.launchError) throw options.launchError;
    if (options.ready !== false) {
      const childEnvironment =
        Object.keys(spawnOptions.environment).length > 0
          ? spawnOptions.environment
          : (launcherEnvironments.at(-1) ?? {});
      pendingPeer = {
        protocolVersion: 3,
        idle: true,
        sessionId: "child-session",
        endpointId: "b".repeat(24),
        name: childEnvironment.PI_FLEET_CHILD_NAME,
        cwd: spawnOptions.cwd,
        pid: 456,
        launchId: childEnvironment.PI_FLEET_LAUNCH_ID,
        acceptsRequests: false,
      };
    }
  };
  const spawnSplit = async (terminal: SplitTerminal, spawnOptions: Parameters<FleetTerminalPort["spawnSplit"]>[0]) => {
    splitCalls[terminal].push(spawnOptions);
    registerChild(spawnOptions);
    return {
      terminalId: `${terminal}-child`,
      version: versions[terminal],
    };
  };
  const deps: FleetControllerDependencies = {
    createTransport: (transportOptions) => {
      const transport = new SpawnTransport(transportOptions);
      if (options.rejectKickoff)
        transport.send = async (_id, message) => {
          transport.messages.push(message);
          return { accepted: false, duplicate: false, error: "rejected" };
        };
      transport.beforeList = () => {
        if (
          (zmxCalls.length > 0 || Object.values(splitCalls).some((calls) => calls.length > 0)) &&
          cleanupStateAtFirstPoll === undefined
        ) {
          cleanupStateAtFirstPoll = launcherCleaned;
        }
        if (pendingPeer) {
          transport.peers.push(pendingPeer);
          pendingPeer = undefined;
        }
      };
      transports.push(transport);
      return transport;
    },
    createTmux: () => {
      tmuxCreated += 1;
      return {
        assertAvailable: async () => "3.4",
        spawnSplit: (spawnOptions) => spawnSplit("tmux", spawnOptions),
      };
    },
    createGhostty: () => {
      ghosttyCreated += 1;
      return {
        assertAvailable: async () => "1.3.1",
        spawnSplit: (spawnOptions) => spawnSplit("ghostty", spawnOptions),
      };
    },
    createZellij: () => {
      zellijCreated += 1;
      return {
        assertAvailable: async () => "0.44.3",
        spawnSplit: (spawnOptions) => spawnSplit("zellij", spawnOptions),
      };
    },
    createHerdr: () => {
      herdrCreated += 1;
      return {
        assertAvailable: async () => "0.9.5",
        spawnSplit: (spawnOptions) => spawnSplit("herdr", spawnOptions),
      };
    },
    createRex: () => {
      rexCreated += 1;
      return {
        assertAvailable: async () => versions.rex,
        spawnSplit: (spawnOptions) => spawnSplit("rex", spawnOptions),
      };
    },
    createZmx: () => ({
      assertAvailable: async () => "1.0.2",
      spawnDetached: async (input) => {
        zmxCalls.push(input);
        registerChild(input);
        return { terminalId: zmxId, version: "1.0.2" };
      },
    }),
    resolveInvocation: (args) => ({ command: "/bin/pi", args }),
    createLauncher: async (_invocation, _directory, environment) => {
      launcherEnvironments.push(environment);
      return {
        path: "/tmp/pi-fleet-spawn-test/launch.sh",
        command: "/tmp/pi-fleet-spawn-test/launch.sh",
        cleanup: async () => {
          launcherCleaned = true;
        },
      };
    },
    realpath: async (value) => `/real${value}`,
    isDirectory: async () => true,
    now: () => now,
    randomId: (prefix) => `${prefix}_1234567890abcdef`,
    sleep: async () => {
      now += 101;
    },
    launchTimeoutMs: 200,
    environment: {
      TMUX: "/tmp/tmux-1000/default,1234,0",
      TMUX_PANE: "%7",
    },
  };
  return {
    mock,
    deps,
    transports,
    splitCalls: splitCalls.tmux,
    ghosttySplitCalls: splitCalls.ghostty,
    zellijSplitCalls: splitCalls.zellij,
    herdrSplitCalls: splitCalls.herdr,
    rexSplitCalls: splitCalls.rex,
    zmxCalls,
    launcherEnvironments,
    get tmuxCreated() {
      return tmuxCreated;
    },
    get ghosttyCreated() {
      return ghosttyCreated;
    },
    get zellijCreated() {
      return zellijCreated;
    },
    get herdrCreated() {
      return herdrCreated;
    },
    get rexCreated() {
      return rexCreated;
    },
    get launcherCleaned() {
      return launcherCleaned;
    },
    get cleanupStateAtFirstPoll() {
      return cleanupStateAtFirstPoll;
    },
  };
}

test("spawn auto-creates a group, preserves parent, inherits model, and sends kickoff", async () => {
  const runtime = harness();
  const { mock, deps, transports, splitCalls } = runtime;
  const controller = new FleetController(mock.pi, deps);
  const confirmationMessages: string[] = [];
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    cwd: "/project",
    model: { provider: "provider", id: "model" },
    thinkingLevel: "high",
    confirm: async (_title: string, message: string) => {
      confirmationMessages.push(message);
      return true;
    },
  });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const result = await controller.spawn(context.ctx, {
    direction: "down",
    name: "Child",
    task: "Check tests",
    cwd: "worktree",
  });
  assert.equal(confirmationMessages.length, 1);
  assert.equal(
    confirmationMessages.some((message) => /tmux split: down/u.test(message)),
    true,
  );
  assert.equal(transports.length, 1);
  assert.equal(splitCalls.length, 1);
  assert.equal(runtime.tmuxCreated, 1);
  assert.equal(runtime.ghosttyCreated, 0);
  assert.equal(splitCalls[0]?.direction, "down");
  assert.equal(runtime.cleanupStateAtFirstPoll, false);
  assert.equal(runtime.launcherEnvironments[0], undefined);
  assert.equal(splitCalls[0]?.cwd, "/real/project/worktree");
  assert.equal(splitCalls[0]?.environment.PI_FLEET_MODEL_PROVIDER, "provider");
  assert.equal(splitCalls[0]?.environment.PI_FLEET_MODEL_ID, "model");
  assert.equal(splitCalls[0]?.environment.PI_FLEET_THINKING, "high");
  assert.match(splitCalls[0]?.environment.PI_FLEET_INVITE ?? "", /^pifleet:v1:/u);
  assert.match(splitCalls[0]?.environment.PI_FLEET_KICKOFF_CAPABILITY ?? "", /^kickoff_/u);
  assert.equal(transports[0]?.messages[0]?.mode, "kickoff");
  assert.equal(
    transports[0]?.authorizations[0]?.kickoffCapability,
    splitCalls[0]?.environment.PI_FLEET_KICKOFF_CAPABILITY,
  );
  assert.equal(transports[0]?.messages[0]?.text, "Check tests");
  assert.equal(result.sessionId, "child-session");
  assert.equal(result.terminal, "tmux");
  assert.equal(result.terminalId, "tmux-child");
  assert.equal(result.terminalVersion, "3.4");
  assert.equal(result.ghosttyVersion, undefined);
  assert.equal(result.kickoffAccepted, true);
  assert.equal(runtime.launcherCleaned, true);
  assert.equal(mock.sentMessages.length, 0);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("only a direct child can be stopped, including after a same-session reload without a kickoff", async () => {
  const { mock, deps, splitCalls, transports } = harness();
  const parent = new FleetController(mock.pi, deps);
  const { ctx } = createMockContext({ mode: "tui" });
  await parent.sessionStart({ reason: "startup" }, ctx);
  const result = await parent.spawn(ctx, {});
  const key = splitCalls[0]?.environment.PI_FLEET_SHUTDOWN_KEY;
  assert.ok(key);
  assert.ok(!JSON.stringify(result).includes(key));
  assert.ok(!JSON.stringify(await parent.snapshot()).includes(key));
  await assert.rejects(parent.kill(ctx, "unrelated"), /only stop a child/u);
  await assert.rejects(parent.kill(ctx, "test-session"), /only stop a child/u);
  assert.equal(transports[0]?.requestShutdown.mock.calls.length, 0);
  await parent.sessionShutdown({ reason: "reload" }, ctx);

  const reloaded = new FleetController(mock.pi, deps);
  await reloaded.sessionStart({ reason: "reload" }, ctx);
  await reloaded.kill(ctx, result.sessionId);
  const [id, control] = transports[1].requestShutdown.mock.calls[0];
  assert.equal(id, result.sessionId);
  assert.equal(control.launchId, splitCalls[0]?.environment.PI_FLEET_LAUNCH_ID);
  assert.equal(control.shutdownKey.toString("base64url"), key);
  await assert.rejects(reloaded.kill(ctx, result.sessionId), /only stop a child/u);
  await reloaded.sessionShutdown({ reason: "quit" }, ctx);
});

test("leaving a group revokes child control even after joining with the same invite", async () => {
  const { mock, deps } = harness();
  const parent = new FleetController(mock.pi, deps);
  const { ctx } = createMockContext({ mode: "tui" });
  await parent.sessionStart({ reason: "startup" }, ctx);
  const child = await parent.spawn(ctx, {});
  const { invite } = await parent.snapshot();
  assert.ok(invite);
  await parent.leave(ctx);
  await parent.joinInvite(ctx, invite, false);
  await assert.rejects(parent.kill(ctx, child.sessionId), /only stop a child/u);
  await parent.sessionShutdown({ reason: "quit" }, ctx);
});

test("spawn reuses an existing group and supports all split directions", async () => {
  for (const direction of ["right", "down", "left", "up"] as const) {
    const { mock, deps, transports, splitCalls } = harness();
    const controller = new FleetController(mock.pi, deps);
    const context = createMockContext({ mode: "rpc", hasUI: true, confirm: async () => true });
    await controller.sessionStart({ reason: "startup" }, context.ctx);
    await controller.startNewGroup(context.ctx, false);
    await controller.spawn(context.ctx, { direction });
    assert.equal(transports.length, 1);
    assert.equal(splitCalls[0]?.direction, direction);
    await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  }
});

test("spawn uses the configured terminal when omitted and lets an explicit argument override it", async () => {
  for (const explicitTerminal of [undefined, "tmux"] as const) {
    const runtime = harness();
    runtime.deps.environment = {};
    const settings = memorySettingsRuntime({ defaultTerminal: "ghostty" });
    const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      confirm: async () => true,
    });
    await controller.sessionStart({ reason: "startup" }, context.ctx);
    const result = await controller.spawn(context.ctx, {
      ...(explicitTerminal ? { terminal: explicitTerminal } : {}),
    });
    assert.equal(result.terminal, explicitTerminal ?? "ghostty");
    assert.equal(runtime.tmuxCreated, explicitTerminal === "tmux" ? 1 : 0);
    assert.equal(runtime.ghosttyCreated, explicitTerminal === "tmux" ? 0 : 1);
    await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  }
});

test("spawn rejects an invalid explicit terminal instead of treating it as omitted", async () => {
  const runtime = harness();
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await assert.rejects(
    controller.spawn(context.ctx, { terminal: "" } as unknown as SpawnSessionInput),
    /must be tmux, ghostty, zellij, herdr, rex, or zmx/u,
  );
  assert.equal(runtime.tmuxCreated, 0);
  assert.equal(runtime.transports.length, 0);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("spawn resolves the automatic default to one concrete current backend", async () => {
  for (const [environment, terminal] of [
    [{ TMUX: "/tmp/tmux-1000/default,1234,0", TMUX_PANE: "%7" }, "tmux"],
    [{ ZELLIJ: "0", ZELLIJ_PANE_ID: "7", TERM_PROGRAM: "ghostty" }, "zellij"],
    [{ HERDR_ENV: "1", HERDR_PANE_ID: "w77:pE", TERM_PROGRAM: "ghostty" }, "herdr"],
    [{ REX_BLOCK: "block:01a26092-9619-7429-b992-b147bf7623a5", TERM_PROGRAM: "ghostty" }, "rex"],
    [{ TERM_PROGRAM: "ghostty" }, "ghostty"],
  ] as const) {
    const runtime = harness();
    runtime.deps.environment = environment;
    const controller = new FleetController(runtime.mock.pi, runtime.deps);
    const confirmations: string[] = [];
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      confirm: async (_title: string, message: string) => {
        confirmations.push(message);
        return true;
      },
    });
    await controller.sessionStart({ reason: "startup" }, context.ctx);
    const result = await controller.spawn(context.ctx, {});
    assert.equal(result.terminal, terminal);
    assert.equal(runtime.tmuxCreated, terminal === "tmux" ? 1 : 0);
    assert.equal(runtime.zellijCreated, terminal === "zellij" ? 1 : 0);
    assert.equal(runtime.ghosttyCreated, terminal === "ghostty" ? 1 : 0);
    assert.equal(runtime.herdrCreated, terminal === "herdr" ? 1 : 0);
    assert.equal(runtime.rexCreated, terminal === "rex" ? 1 : 0);
    if (terminal === "herdr") {
      assert.deepEqual(runtime.herdrSplitCalls[0]?.environment, {});
      assert.match(runtime.launcherEnvironments[0]?.PI_FLEET_INVITE ?? "", /^pifleet:v1:/u);
      assert.equal(runtime.launcherEnvironments[0]?.PI_FLEET_LAUNCH_ID, "launch_1234567890abcdef");
    }
    assert.equal(
      confirmations.some((message) =>
        new RegExp(
          `${terminal === "ghostty" ? "Ghostty" : terminal === "herdr" ? "Herdr" : terminal} split`,
          "iu",
        ).test(message),
      ),
      true,
    );
    await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  }
});

test("automatic resolution fails before launch side effects and never falls back after preflight", async () => {
  const missing = harness();
  missing.deps.environment = {};
  const missingController = new FleetController(missing.mock.pi, missing.deps);
  const missingContext = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await missingController.sessionStart({ reason: "startup" }, missingContext.ctx);
  await assert.rejects(missingController.spawn(missingContext.ctx, {}), /detect a supported terminal/u);
  assert.equal(missing.tmuxCreated, 0);
  assert.equal(missing.zellijCreated, 0);
  assert.equal(missing.ghosttyCreated, 0);
  assert.equal(missing.transports.length, 0);
  await missingController.sessionShutdown({ reason: "quit" }, missingContext.ctx);

  const unavailable = harness();
  unavailable.deps.environment = {
    ZELLIJ: "0",
    ZELLIJ_PANE_ID: "7",
    TERM_PROGRAM: "ghostty",
  };
  let zellijChecks = 0;
  unavailable.deps.createZellij = () => {
    zellijChecks += 1;
    return {
      assertAvailable: async () => {
        throw new ZellijLaunchError("Zellij unavailable");
      },
      spawnSplit: async () => assert.fail("split must not start after failed preflight"),
    };
  };
  const unavailableController = new FleetController(unavailable.mock.pi, unavailable.deps);
  const unavailableContext = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async () => true,
  });
  await unavailableController.sessionStart({ reason: "startup" }, unavailableContext.ctx);
  await assert.rejects(unavailableController.spawn(unavailableContext.ctx, {}), /Zellij unavailable/u);
  assert.equal(zellijChecks, 1);
  assert.equal(unavailable.tmuxCreated, 0);
  assert.equal(unavailable.ghosttyCreated, 0);
  assert.equal(unavailable.transports.length, 0);
  await unavailableController.sessionShutdown({ reason: "quit" }, unavailableContext.ctx);
});

test("spawn routes configured and explicit Zellij launches without changing the auto default", async () => {
  for (const configured of [false, true]) {
    const runtime = harness();
    const settings = memorySettingsRuntime(configured ? { defaultTerminal: "zellij" } : {});
    const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      confirm: async () => true,
    });
    await controller.sessionStart({ reason: "startup" }, context.ctx);
    const result = await controller.spawn(context.ctx, configured ? {} : { terminal: "zellij", direction: "up" });
    assert.equal(result.terminal, "zellij");
    assert.equal(result.terminalVersion, "0.44.3");
    assert.equal(runtime.zellijCreated, 1);
    assert.equal(runtime.zellijSplitCalls.length, 1);
    assert.equal(runtime.zellijSplitCalls[0]?.direction, configured ? "right" : "up");
    assert.deepEqual(runtime.zellijSplitCalls[0]?.environment, {});
    assert.match(runtime.launcherEnvironments[0]?.PI_FLEET_INVITE ?? "", /^pifleet:v1:/u);
    assert.equal(runtime.tmuxCreated, 0);
    assert.equal(runtime.ghosttyCreated, 0);
    await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  }
});

test.each(["auto", "configured", "override"])(
  "zmx %s launches without a split and keeps the envelope private",
  async (source) => {
    const runtime = harness();
    if (source === "auto") runtime.deps.environment = { ZMX_SESSION: "outer" };
    const settings = memorySettingsRuntime({ defaultTerminal: source === "configured" ? "zmx" : "auto" });
    const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
    const confirmations: string[] = [];
    const { ctx } = createMockContext({
      mode: "rpc",
      hasUI: true,
      model: { provider: "example", id: "model" },
      thinkingLevel: "high",
      confirm: async (_title: string, message: string) => {
        confirmations.push(message);
        return true;
      },
    });
    await controller.sessionStart({ reason: "startup" }, ctx);
    try {
      const result = await controller.spawn(ctx, source === "override" ? { terminal: "zmx", task: "first" } : {});
      assert.equal(result.terminalId, zmxId);
      assert.equal(result.terminal, "zmx");
      assert.equal(result.kickoffAccepted, source === "override");
      assert.equal(runtime.transports[0].messages.length, source === "override" ? 1 : 0);
      assert.equal(runtime.tmuxCreated, 0);
      assert.equal(runtime.zmxCalls.length, 1);
      assert.equal("direction" in runtime.zmxCalls[0], false);
      assert.deepEqual(runtime.zmxCalls[0].environment, {});
      const envelope = runtime.launcherEnvironments[0];
      assert.ok(envelope?.PI_FLEET_SHUTDOWN_KEY);
      assert.equal(envelope.PI_FLEET_MODEL_ID, "model");
      assert.equal(envelope.PI_FLEET_THINKING, "high");
      assert.equal(envelope.PI_FLEET_ACCEPT_REQUESTS, "0");
      assert.equal(runtime.cleanupStateAtFirstPoll, false);
      assert.equal(runtime.launcherCleaned, true);
      assert.match(confirmations[0], /Detached zmx session/u);
      assert.doesNotMatch(confirmations[0], /split/u);
    } finally {
      await controller.sessionShutdown({ reason: "quit" }, ctx);
    }
  },
);

test("zmx rejects direction before preflight and cancels before any session is created", async () => {
  const runtime = harness();
  const createZmx = vi.spyOn(runtime.deps, "createZmx");
  const controller = new FleetController(
    runtime.mock.pi,
    runtime.deps,
    memorySettingsRuntime({ defaultTerminal: "zmx" }),
  );
  const { ctx } = createMockContext({ mode: "tui", confirm: async () => false });
  await controller.sessionStart({ reason: "startup" }, ctx);
  await assert.rejects(controller.spawn(ctx, { direction: "right" }), /do not support a split direction/u);
  assert.equal(createZmx.mock.calls.length, 0);
  await assert.rejects(controller.spawn(ctx, {}), /cancelled before creating a detached zmx session/u);
  assert.deepEqual(runtime.transports, []);
  assert.deepEqual(runtime.zmxCalls, []);
  await controller.sessionShutdown({ reason: "quit" }, ctx);
});

test.each(["before submission", "unknown submission", "timeout", "kickoff rejected"])(
  "zmx recovery: %s",
  async (scenario) => {
    const runtime = harness({
      ready: scenario !== "timeout",
      rejectKickoff: scenario === "kickoff rejected",
      launchError:
        scenario === "before submission"
          ? new ZmxLaunchError("cancelled")
          : scenario === "unknown submission"
            ? new ZmxLaunchError("interrupted", true, zmxId)
            : undefined,
    });
    const controller = new FleetController(runtime.mock.pi, runtime.deps);
    const { ctx } = createMockContext({ mode: "tui" });
    await controller.sessionStart({ reason: "startup" }, ctx);
    const partial = scenario !== "before submission";
    await assert.rejects(controller.spawn(ctx, { terminal: "zmx", task: "test" }), (error: unknown) => {
      assert.ok(error instanceof ZmxLaunchError);
      assert.equal(error.splitCreated, partial);
      if (partial) {
        assert.equal(error.terminalId, zmxId);
        assert.match(error.message, /zmx list --short.*zmx attach pifleet-/u);
        assert.doesNotMatch(error.message, /split/u);
      }
      return true;
    });
    assert.equal(runtime.launcherCleaned, true);
    assert.equal((await controller.snapshot()).connected, partial);
    assert.equal(runtime.zmxCalls.length, 1);
    const transport = runtime.transports[0];
    assert.equal(transport.messages.length, scenario === "kickoff rejected" ? 1 : 0);
    assert.equal(transport.requestShutdown.mock.calls.length, 0);
    if (partial) {
      if (!transport.peers.length)
        transport.peers.push({
          ...transport.peerDescription,
          sessionId: "child-session",
          launchId: runtime.launcherEnvironments[0]?.PI_FLEET_LAUNCH_ID,
        });
      await controller.kill(ctx, "child-session");
      assert.equal(transport.requestShutdown.mock.calls.length, 1);
    }
    await controller.sessionShutdown({ reason: "quit" }, ctx);
  },
);

test("Rex pin and override use only the private launcher for the envelope", async () => {
  for (const explicit of [true, false]) {
    const runtime = harness();
    const settings = memorySettingsRuntime({ defaultTerminal: explicit ? "tmux" : "rex" });
    const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
    const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
    await controller.sessionStart({ reason: "startup" }, context.ctx);
    try {
      const result = await controller.spawn(context.ctx, { ...(explicit ? { terminal: "rex" } : {}), task: "hello" });
      assert.equal(runtime.tmuxCreated, 0);
      assert.equal(runtime.rexSplitCalls.length, 1);
      assert.deepEqual(runtime.rexSplitCalls[0]?.environment, {});
      const envelope = runtime.launcherEnvironments[0];
      assert.match(envelope?.PI_FLEET_INVITE ?? "", /^pifleet:v1:/u);
      assert.equal(runtime.transports[0]?.authorizations[0]?.kickoffCapability, envelope?.PI_FLEET_KICKOFF_CAPABILITY);
      assert.equal(result.terminal, "rex");
      assert.equal(result.terminalId, "rex-child");
      assert.equal(result.terminalVersion, "1.0.1");
      assert.equal(result.ghosttyVersion, undefined);
      assert.equal(result.kickoffAccepted, true);
    } finally {
      await controller.sessionShutdown({ reason: "quit" }, context.ctx);
    }
  }
});

test("auto does not fall back to Ghostty if Rex preflight fails", async () => {
  const runtime = harness();
  runtime.deps.environment = {
    REX_BLOCK: "block:01a26092-9619-7429-b992-b147bf7623a5",
    TERM_PROGRAM: "ghostty",
  };
  runtime.deps.createRex = () => ({
    assertAvailable: async () => {
      throw new RexLaunchError("Rex unavailable");
    },
    spawnSplit: async () => assert.fail("split must not start after failed preflight"),
  });
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  try {
    await assert.rejects(controller.spawn(context.ctx, {}), /Rex unavailable/u);
    assert.equal(runtime.ghosttyCreated, 0);
    assert.equal(runtime.transports.length, 0);
    assert.equal(runtime.launcherEnvironments.length, 0);
  } finally {
    await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  }
});

test("disabled launch confirmation skips every confirmation", async () => {
  const runtime = harness();
  const settings = memorySettingsRuntime({ confirmSessionLaunch: false });
  const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
  const confirmationTitles: string[] = [];
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async (title: string) => {
      confirmationTitles.push(title);
      return true;
    },
  });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await controller.spawn(context.ctx, {});
  assert.deepEqual(confirmationTitles, []);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("settings reload on session start, report invalid data, and flush on shutdown", async () => {
  const runtime = harness();
  const settings = memorySettingsRuntime({}, "invalid settings");
  const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  assert.equal(settings.calls.reload, 1);
  assert.match(context.notifications.at(-1)?.message ?? "", /invalid settings/u);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  assert.equal(settings.calls.flush, 1);
});

test("spawn uses Ghostty only after explicit selection and reports compatible metadata", async () => {
  const runtime = harness();
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const confirmations: string[] = [];
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async (_title: string, message: string) => {
      confirmations.push(message);
      return true;
    },
  });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const result = await controller.spawn(context.ctx, { terminal: "ghostty", direction: "left" });
  assert.equal(runtime.splitCalls.length, 0);
  assert.equal(runtime.tmuxCreated, 0);
  assert.equal(runtime.ghosttyCreated, 1);
  assert.equal(runtime.ghosttySplitCalls.length, 1);
  assert.equal(runtime.ghosttySplitCalls[0]?.direction, "left");
  assert.equal(
    confirmations.some((message) => /Ghostty split: left/u.test(message)),
    true,
  );
  assert.equal(result.terminal, "ghostty");
  assert.equal(result.terminalVersion, "1.3.1");
  assert.equal(result.ghosttyVersion, "1.3.1");
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("a concurrent launch failure cannot roll back another launch's automatic group", async () => {
  const runtime = harness();
  let terminalIndex = 0;
  let availabilityCount = 0;
  let releaseAvailability!: () => void;
  const availabilityReleased = new Promise<void>((resolve) => {
    releaseAvailability = resolve;
  });
  runtime.deps.createTmux = () => {
    const index = terminalIndex;
    terminalIndex += 1;
    return {
      assertAvailable: async () => {
        availabilityCount += 1;
        if (availabilityCount === 2) releaseAvailability();
        await availabilityReleased;
        return "1.3.1";
      },
      spawnSplit: async (options) => {
        if (index === 1) throw new TmuxLaunchError("second launch denied", false);
        const transport = runtime.transports[0];
        assert.ok(transport);
        transport.peers.push({
          protocolVersion: 3,
          idle: true,
          sessionId: "successful-child",
          endpointId: "c".repeat(24),
          cwd: options.cwd,
          pid: 789,
          launchId: options.environment.PI_FLEET_LAUNCH_ID,
          acceptsRequests: false,
        });
        return { terminalId: "successful-terminal", version: "1.3.1" };
      },
    };
  };
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const results = await Promise.allSettled([
    controller.spawn(context.ctx, { name: "First" }),
    controller.spawn(context.ctx, { name: "Second" }),
  ]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(results.filter((result) => result.status === "rejected").length, 1);
  assert.equal((await controller.snapshot()).connected, true);
  assert.equal(runtime.transports[0]?.stopped, 0);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
  assert.equal(runtime.transports[0]?.stopped, 1);
});

test("spawn rejects an overlong canonical cwd before side effects", async () => {
  const { mock, deps, transports, splitCalls } = harness();
  const controller = new FleetController(mock.pi, deps);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await assert.rejects(controller.spawn(context.ctx, { cwd: "x".repeat(5_000) }), /cwd/u);
  assert.equal(transports.length, 0);
  assert.equal(splitCalls.length, 0);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test("spawn rejects unsupported modes and cancellation before side effects", async () => {
  const firstHarness = harness();
  const first = new FleetController(firstHarness.mock.pi, firstHarness.deps);
  const json = createMockContext({ mode: "json", hasUI: false });
  await first.sessionStart({ reason: "startup" }, json.ctx);
  await assert.rejects(first.spawn(json.ctx, {}), /TUI or RPC/u);
  assert.equal(firstHarness.transports.length, 0);
  assert.equal(firstHarness.splitCalls.length, 0);
  await first.sessionShutdown({ reason: "quit" }, json.ctx);

  const secondHarness = harness();
  const second = new FleetController(secondHarness.mock.pi, secondHarness.deps);
  const cancelled = createMockContext({ mode: "tui", hasUI: true, confirm: async () => false });
  await second.sessionStart({ reason: "startup" }, cancelled.ctx);
  await assert.rejects(second.spawn(cancelled.ctx, {}), /cancelled/u);
  assert.equal(secondHarness.transports.length, 0);
  assert.equal(secondHarness.splitCalls.length, 0);
  await second.sessionShutdown({ reason: "quit" }, cancelled.ctx);
});

test("session shutdown suppresses a split after delayed launcher creation", async () => {
  const runtime = harness();
  let signalLauncherStarted!: () => void;
  const launcherStarted = new Promise<void>((resolve) => {
    signalLauncherStarted = resolve;
  });
  let releaseLauncher!: () => void;
  const launcherReleased = new Promise<void>((resolve) => {
    releaseLauncher = resolve;
  });
  let launcherCleaned = false;
  runtime.deps.createLauncher = async () => {
    signalLauncherStarted();
    await launcherReleased;
    return {
      path: "/tmp/pi-fleet-test/launch.sh",
      command: "/tmp/pi-fleet-test/launch.sh",
      cleanup: async () => {
        launcherCleaned = true;
      },
    };
  };
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const spawning = controller.spawn(context.ctx, {});
  await launcherStarted;
  const shuttingDown = controller.sessionShutdown({ reason: "quit" }, context.ctx);
  releaseLauncher();
  await assert.rejects(spawning, /stale|aborted/u);
  await shuttingDown;
  assert.equal(runtime.splitCalls.length, 0);
  assert.equal(launcherCleaned, true);
});

test("session shutdown waits for an in-flight launch to release its launcher", async () => {
  const runtime = harness({ ready: false });
  let signalSleepEntered!: () => void;
  const sleepEntered = new Promise<void>((resolve) => {
    signalSleepEntered = resolve;
  });
  runtime.deps.sleep = async (_milliseconds, signal) => {
    signalSleepEntered();
    await new Promise<void>((_resolve, reject) => {
      const abort = () => reject(new Error("launch wait aborted"));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    });
  };
  let releaseCleanup!: () => void;
  let signalCleanupStarted!: () => void;
  const cleanupStarted = new Promise<void>((resolve) => {
    signalCleanupStarted = resolve;
  });
  const cleanupReleased = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  runtime.deps.createLauncher = async () => ({
    path: "/tmp/pi-fleet-test/launch.sh",
    command: "/tmp/pi-fleet-test/launch.sh",
    cleanup: async () => {
      signalCleanupStarted();
      await cleanupReleased;
    },
  });
  const controller = new FleetController(runtime.mock.pi, runtime.deps);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  const spawning = controller.spawn(context.ctx, {});
  await sleepEntered;
  let shutdownResolved = false;
  const shuttingDown = controller.sessionShutdown({ reason: "quit" }, context.ctx).then(() => {
    shutdownResolved = true;
  });
  await cleanupStarted;
  const shutdownState = await Promise.race([
    shuttingDown.then(() => "resolved" as const),
    new Promise<"pending">((resolve) => setImmediate(() => resolve("pending"))),
  ]);
  assert.equal(shutdownState, "pending");
  assert.equal(shutdownResolved, false);
  releaseCleanup();
  await assert.rejects(spawning, /split|ready|aborted/u);
  await shuttingDown;
  assert.equal(context.statuses.get("fleet"), undefined);
});

test("pre-split failure rolls back an automatic group while readiness timeout keeps it", async () => {
  const failedHarness = harness({ launchError: new TmuxLaunchError("denied", false) });
  const failed = new FleetController(failedHarness.mock.pi, failedHarness.deps);
  const firstContext = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await failed.sessionStart({ reason: "startup" }, firstContext.ctx);
  await assert.rejects(failed.spawn(firstContext.ctx, {}), /denied/u);
  assert.equal(failedHarness.transports[0]?.stopped, 1);
  assert.equal(failedHarness.launcherCleaned, true);
  assert.equal((await failed.snapshot()).connected, false);
  await failed.sessionShutdown({ reason: "quit" }, firstContext.ctx);

  const timeoutHarness = harness({ ready: false });
  const timeout = new FleetController(timeoutHarness.mock.pi, timeoutHarness.deps);
  const secondContext = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await timeout.sessionStart({ reason: "startup" }, secondContext.ctx);
  await assert.rejects(
    timeout.spawn(secondContext.ctx, {}),
    (error: unknown) => error instanceof TmuxLaunchError && error.splitCreated,
  );
  assert.equal(timeoutHarness.launcherCleaned, true);
  assert.equal((await timeout.snapshot()).connected, true);
  await timeout.sessionShutdown({ reason: "quit" }, secondContext.ctx);
});

test.each([true, false])("late child shutdown remembers a successful lookup (listed: %s)", async (listed) => {
  const { mock, deps, splitCalls, transports } = harness({ ready: false });
  const parent = new FleetController(mock.pi, deps);
  const { ctx } = createMockContext({ mode: "tui" });
  await parent.sessionStart({ reason: "startup" }, ctx);
  await assert.rejects(parent.spawn(ctx, {}), /readiness timed out/u);
  const environment = splitCalls[0].environment;
  await parent.sessionShutdown({ reason: "reload" }, ctx);

  const reloaded = new FleetController(mock.pi, deps);
  await reloaded.sessionStart({ reason: "reload" }, ctx);
  const transport = transports[1];
  const late = {
    ...transport.peerDescription,
    sessionId: "late-child",
    launchId: environment.PI_FLEET_LAUNCH_ID,
  };
  transport.peers.push(late, { ...late, sessionId: "other", launchId: "another_launch" });
  await assert.rejects(reloaded.kill(ctx, "other"), /only stop a child/u);
  assert.equal(transport.requestShutdown.mock.calls.length, 0);
  if (listed) {
    await reloaded.snapshot();
    transport.peers = [];
  }
  transport.requestShutdown.mockRejectedValueOnce(new Error("not ready"));
  await assert.rejects(reloaded.kill(ctx, late.sessionId), /not ready/u);
  transport.peers = [];
  await reloaded.kill(ctx, late.sessionId);
  const [id, control] = transport.requestShutdown.mock.calls[1];
  assert.equal(id, late.sessionId);
  assert.equal(control.launchId, late.launchId);
  assert.equal(control.shutdownKey.toString("base64url"), environment.PI_FLEET_SHUTDOWN_KEY);
  await assert.rejects(reloaded.kill(ctx, late.sessionId), /only stop a child/u);
  await reloaded.sessionShutdown({ reason: "quit" }, ctx);
});

test("the child readiness deadline comes from settings, not only the built-in default", async () => {
  const runtime = harness({ ready: false });
  const settings = createInMemoryFleetSettingsRuntime();
  await settings.update({ launchTimeoutMs: 1_000 });
  const controller = new FleetController(runtime.mock.pi, runtime.deps, settings);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  await controller.sessionStart({ reason: "startup" }, context.ctx);
  await assert.rejects(controller.spawn(context.ctx, {}), /readiness timed out after 1000ms/u);
  assert.equal(runtime.launcherCleaned, true);
  await controller.sessionShutdown({ reason: "quit" }, context.ctx);
});

test.each(["cancel", "replace", "reject"] as const)(
  "first-use launch import: %s cannot create a backend or group",
  async (outcome) => {
    const runtime = harness();
    const controller = new FleetController(runtime.mock.pi, runtime.deps);
    const original = createMockContext({ mode: "rpc", hasUI: true, confirm: async () => true });
    const replacement = createMockContext({ mode: "rpc", hasUI: true, confirm: async () => true });
    const cancellation = new AbortController();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const loadError = new Error("fixture launch runtime failed to load");
    vi.doMock("../src/launch-runtime.js", async (importOriginal) => {
      entered.resolve();
      await release.promise;
      if (outcome === "reject") throw loadError;
      return importOriginal<typeof import("../src/launch-runtime.js")>();
    });
    let activeContext = original.ctx;
    try {
      await controller.sessionStart({ reason: "startup" }, original.ctx);
      const expectedError = {
        cancel: /aborted/u,
        replace: /stale/u,
        reject: (error: unknown) => error instanceof Error && (error === loadError || error.cause === loadError),
      }[outcome];
      const rejected = assert.rejects(controller.spawn(original.ctx, {}, cancellation.signal), expectedError);
      await entered.promise;
      let replacing: Promise<void> | undefined;
      if (outcome === "cancel") cancellation.abort();
      if (outcome === "replace") {
        replacing = controller.sessionStart({ reason: "startup" }, replacement.ctx);
        assert.equal(controller.sessionSignal.aborted, true);
      }
      release.resolve();
      await rejected;
      if (replacing) {
        await replacing;
        activeContext = replacement.ctx;
      }
      assert.equal(runtime.tmuxCreated, 0);
      assert.equal(runtime.transports.length, 0);
      assert.equal((await controller.snapshot()).connected, false);
    } finally {
      release.resolve();
      vi.doUnmock("../src/launch-runtime.js");
      await controller.sessionShutdown({ reason: "quit" }, activeContext);
    }
  },
);

test.skipIf(process.getuid === undefined).for([
  { scenario: "ready", phase: "ready", outcome: "completed" },
  { scenario: "cancelled", phase: "confirmation", outcome: "cancelled" },
  { scenario: "preflight", phase: "preflight", outcome: "failed", reason: "command_failed" },
  { scenario: "timeout", phase: "readiness", outcome: "partial", reason: "readiness_timeout" },
  { scenario: "adapter partial", phase: "split", outcome: "partial" },
  { scenario: "zmx partial", phase: "detached", outcome: "partial" },
])("records only safe spawn fields for $scenario", async ({ scenario, phase, outcome, reason }, context) => {
  const fixture = fleetDebugFixture(context);
  await fixture.settings.update({ debug: true, launchTimeoutMs: 1000 });
  const { mock, deps, transports } = harness({
    ready: scenario !== "timeout",
    ...(scenario === "zmx partial" ? { launchError: new ZmxLaunchError("canary", true, zmxId) } : {}),
    ...(scenario === "adapter partial" ? { launchError: new TmuxLaunchError("canary raw error", true, "%325") } : {}),
  });
  if (scenario === "zmx partial") deps.environment = { ZMX_SESSION: "canary" };
  if (scenario === "preflight") {
    const original = deps.createTmux;
    deps.createTmux = () => ({
      ...original(),
      assertAvailable: async () => {
        throw terminalCheckError(new Error("canary preflight error"), "command_failed");
      },
    });
  }
  const controller = new FleetController(mock.pi, deps, fixture.settings);
  const { ctx } = createMockContext({ mode: "tui", hasUI: true, confirm: async () => scenario !== "cancelled" });
  await controller.sessionStart({ reason: "startup" }, ctx);
  try {
    const spawn = controller.spawn(ctx, { task: "canary task", name: "canary child name", cwd: "/canary path" });
    if (scenario === "ready") {
      const child = await spawn;
      await controller.send(ctx, { targetSessionId: child.sessionId, text: "canary message", mode: "notify" });
      await controller.snapshot();
      await controller.leave(ctx);
      assert.equal(transports[0]?.messages.length, 2);
    } else await assert.rejects(spawn);
  } finally {
    await controller.sessionShutdown({ reason: "quit" }, ctx);
  }
  const records = fixture.records();
  const spawn = records.find(({ event }) => event === "spawn");
  assert.ok(spawn);
  assert.deepEqual(
    { outcome: spawn.outcome, phase: spawn.phase, reason: spawn.reason, terminal: spawn.terminal },
    { outcome, phase, reason, terminal: scenario === "zmx partial" ? "zmx" : "tmux" },
  );
  if (scenario === "ready") {
    assert.deepEqual(
      records.map(({ event }) => event),
      ["startup", "group_connect", "spawn", "delivery", "peer_list", "group_leave", "shutdown"],
    );
    assert.equal(records.find(({ event }) => event === "delivery")?.outcome, "accepted");
  }
  assert.doesNotMatch(readFileSync(fixture.logPath, "utf8"), /canary|pifleet:v1|child-session|%325|kickoff_/u);
});

function memorySettingsRuntime(
  overrides: Partial<FleetSettings> = {},
  issue?: string,
): FleetSettingsRuntime & {
  calls: { reload: number; flush: number };
  patches: FleetSettingsPatch[];
} {
  let state: FleetSettingsState = {
    settings: { ...DEFAULT_FLEET_SETTINGS, ...overrides },
    sources: {
      defaultTerminal: Object.hasOwn(overrides, "defaultTerminal") ? "user" : "built-in",
      confirmSessionLaunch: Object.hasOwn(overrides, "confirmSessionLaunch") ? "user" : "built-in",
      launchTimeoutMs: Object.hasOwn(overrides, "launchTimeoutMs") ? "user" : "built-in",
      debug: Object.hasOwn(overrides, "debug") ? "user" : "built-in",
    },
    canSave: issue === undefined,
    ...(issue ? { issue: { kind: "invalid", message: issue } } : {}),
  };
  const calls = { reload: 0, flush: 0 };
  const patches: FleetSettingsPatch[] = [];
  return {
    calls,
    patches,
    get: () => state,
    getPath: () => "/tmp/pi-fleet.json",
    reload: async () => {
      calls.reload += 1;
      return state;
    },
    update: async (patch) => {
      patches.push(patch);
      state = { ...state, settings: { ...state.settings, ...patch } };
      return state;
    },
    flush: async () => {
      calls.flush += 1;
    },
  };
}
