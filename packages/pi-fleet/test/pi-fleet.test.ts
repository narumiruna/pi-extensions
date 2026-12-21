import assert from "node:assert/strict";
import { chmodSync, writeFileSync } from "node:fs";
import type { EditorHandoff } from "@narumitw/pi-tui-kit";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { FleetController, type FleetControllerDependencies } from "../src/fleet-controller.js";
import { createPiFleetExtension } from "../src/pi-fleet.js";
import { createGroup, formatInvite } from "../src/protocol.js";
import { DEFAULT_FLEET_SETTINGS, type FleetSettingsRuntime, type FleetSettingsState } from "../src/settings.js";
import { fleetDebugFixture } from "./debug-fixture.js";

function dependencies(): FleetControllerDependencies {
  return {
    createTransport: (options) => ({
      start: async () => undefined,
      stop: async () => undefined,
      listPeers: async () => [],
      getLaunchId: async () => assert.fail("unexpected launch lookup"),
      waitForIdle: async () => assert.fail("unexpected wait"),
      requestShutdown: async () => assert.fail("unexpected shutdown"),
      send: async () => ({ accepted: true, duplicate: false }),
      setAcceptsRequests: (value) => {
        options.peer.acceptsRequests = value;
      },
      get peerDescription() {
        return { ...options.peer, idle: true, endpointId: "a".repeat(24) };
      },
      endpointManifest: {
        directory: "/tmp/pi-fleet-test",
        socketPath: "/tmp/pi-fleet-test/endpoint.sock",
        manifestPath: "/tmp/pi-fleet-test/endpoint.json",
      },
    }),
    createTmux: () => ({
      assertAvailable: async () => "3.4",
      spawnSplit: async () => ({ terminalId: "%42", version: "3.4" }),
    }),
    createGhostty: () => ({
      assertAvailable: async () => "1.3.1",
      spawnSplit: async () => ({ terminalId: "child", version: "1.3.1" }),
    }),
    createZellij: () => ({
      assertAvailable: async () => "0.44.3",
      spawnSplit: async () => ({ terminalId: "terminal_42", version: "0.44.3" }),
    }),
    createHerdr: () => ({
      assertAvailable: async () => "0.9.5",
      spawnSplit: async () => ({ terminalId: "w1:p42", version: "0.9.5" }),
    }),
    createRex: () => assert.fail("Rex must not be selected by this fixture"),
    createZmx: () => assert.fail("zmx must not be selected by this fixture"),
    resolveInvocation: () => ({ command: "/bin/pi", args: [] }),
    createLauncher: async () => ({
      path: "/tmp/launch.sh",
      command: "/tmp/launch.sh",
      cleanup: async () => undefined,
    }),
    realpath: async (value) => value,
    isDirectory: async () => true,
    now: Date.now,
    randomId: (prefix) => `${prefix}_1234567890abcdef`,
    sleep: async () => undefined,
    launchTimeoutMs: 1,
    environment: {},
  };
}

async function emit(mock: ReturnType<typeof createMockPi>, name: string, event: unknown, ctx: unknown): Promise<void> {
  for (const handler of mock.events.get(name) ?? []) await handler(event, ctx);
}

test("extension registers its command, tools, renderer, and lifecycle without factory resources", async () => {
  const mock = createMockPi();
  const settings = memorySettingsRuntime();
  let menuLoads = 0;
  createPiFleetExtension({
    controllerDependencies: dependencies(),
    settingsRuntime: settings,
    loadMenu: async () => {
      menuLoads += 1;
      return { showFleetMenu: async () => undefined };
    },
  })(mock.pi);
  assert.ok(mock.commands.get("fleet"));
  assert.deepEqual(
    mock.tools.map(({ name }) => name),
    ["fleet_new", "fleet_list", "fleet_send", "fleet_kill", "fleet_wait"],
  );
  assert.ok(mock.messageRenderers.get("pi-fleet-message"));
  assert.equal(menuLoads, 0);
  const context = createMockContext({ mode: "tui", hasUI: true });
  await emit(mock, "session_start", { reason: "startup" }, context.ctx);
  assert.equal(menuLoads, 0);
  assert.equal(settings.calls.reload, 1);
  await emit(mock, "session_shutdown", { reason: "quit" }, context.ctx);
  assert.equal(settings.calls.flush, 1);
});

test("quit during reload retires the Fleet editor and waits for cleanup", async () => {
  const mock = createMockPi();
  const gate = Promise.withResolvers<void>();
  let handoff: EditorHandoff | undefined;
  createPiFleetExtension({
    controllerDependencies: dependencies(),
    settingsRuntime: memorySettingsRuntime(),
    loadMenu: async () => ({
      showFleetMenu: async (_ctx, _source, owner) => {
        handoff = owner.handoff;
        assert.ok(handoff);
        handoff.pending = gate.promise;
      },
    }),
  })(mock.pi);
  const { ctx } = createMockContext({ mode: "tui" });
  await emit(mock, "session_start", { reason: "startup" }, ctx);
  await mock.commands.get("fleet")?.handler("", ctx);
  assert.ok(handoff);
  const reload = emit(mock, "session_shutdown", { reason: "reload" }, ctx);
  await emit(mock, "session_shutdown", { reason: "quit" }, createMockContext().ctx);
  assert.notEqual(handoff.retired, true);
  const quit = emit(mock, "session_shutdown", { reason: "quit" }, ctx);
  const early = await Promise.race([quit.then(() => true), new Promise((resolve) => setImmediate(resolve, false))]);
  gate.resolve();
  await Promise.all([reload, quit]);
  assert.equal(handoff.retired, true);
  assert.equal(early, false);
});

test("fleet menu loads on demand, caches success, retries failure, and suppresses stale loads", async () => {
  const mock = createMockPi();
  let loads = 0;
  let shows = 0;
  let release: (() => void) | undefined;
  createPiFleetExtension({
    controllerDependencies: dependencies(),
    settingsRuntime: memorySettingsRuntime(),
    loadMenu: async () => {
      loads += 1;
      if (loads === 1) throw new Error("temporary menu failure");
      if (loads === 2) {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }
      return {
        showFleetMenu: async () => {
          shows += 1;
        },
      };
    },
  })(mock.pi);
  const first = createMockContext({ mode: "tui", hasUI: true });
  await emit(mock, "session_start", { reason: "startup" }, first.ctx);
  const command = mock.commands.get("fleet");
  assert.ok(command);
  await assert.rejects(Promise.resolve(command.handler("", first.ctx)), /temporary menu failure/u);
  const pending = command.handler("", first.ctx);
  await Promise.resolve();
  await emit(mock, "session_shutdown", { reason: "new" }, first.ctx);
  const second = createMockContext({ mode: "tui", hasUI: true });
  await emit(mock, "session_start", { reason: "new" }, second.ctx);
  release?.();
  await pending;
  assert.equal(shows, 0);
  await command.handler("", second.ctx);
  await command.handler("", second.ctx);
  assert.equal(loads, 2);
  assert.equal(shows, 2);
  await emit(mock, "session_shutdown", { reason: "quit" }, second.ctx);
});

test("RPC /fleet opens Settings without a detected terminal and reports detection failure only on launch", async () => {
  const mock = createMockPi();
  createPiFleetExtension({ controllerDependencies: dependencies(), settingsRuntime: memorySettingsRuntime() })(mock.pi);
  const choices = ["Settings", undefined, "New Pi session…"];
  const input = vi.fn(async () => "");
  const { ctx, notifications } = createMockContext({ mode: "rpc", select: async () => choices.shift(), input });
  await emit(mock, "session_start", { reason: "startup" }, ctx);
  await mock.commands.get("fleet")?.handler("", ctx);
  await emit(mock, "session_shutdown", { reason: "quit" }, ctx);
  assert.deepEqual(choices, []);
  assert.equal(input.mock.calls.length, 0);
  assert.match(notifications.at(-1)?.message ?? "", /could not detect.*Settings/iu);
});

test.for([
  { preference: "auto", prefix: "", confirmation: "approve" },
  { preference: "zmx", prefix: "work-", confirmation: "skip" },
  { preference: "zmx", prefix: "", confirmation: "decline" },
] as const)("RPC /fleet launches zmx from $preference: $confirmation", async ({ preference, prefix, confirmation }) => {
  const mock = createMockPi();
  const settings = memorySettingsRuntime();
  settings.get().settings.defaultTerminal = preference;
  settings.get().settings.confirmSessionLaunch = confirmation !== "skip";
  const deps = dependencies();
  deps.environment = preference === "auto" ? { ZMX_SESSION: "parent" } : { ZMX_SESSION_PREFIX: prefix };
  const terminalId = `${prefix}pifleet-0123456789abcdef01234567`;
  const spawnDetached = vi.fn(async () => ({ terminalId, version: "1.0.2" }));
  deps.createZmx = () => ({ assertAvailable: async () => "1.0.2", spawnDetached });
  const makeTransport = deps.createTransport;
  deps.createTransport = (options) => ({
    ...makeTransport(options),
    listPeers: async () => [
      {
        ...options.peer,
        idle: true,
        endpointId: "b".repeat(24),
        sessionId: "child-id",
        name: "Child",
        launchId: deps.randomId("launch"),
      },
    ],
  });
  createPiFleetExtension({ controllerDependencies: deps, settingsRuntime: settings })(mock.pi);
  const prompts: string[] = [];
  const confirmations: string[] = [];
  const { ctx, notifications } = createMockContext({
    mode: "rpc",
    select: async (title: string, options: string[]) => {
      prompts.push(title);
      return prompts.length === 1 ? options[0] : undefined;
    },
    input: async (title: string, hint: string) => {
      prompts.push(`${title}: ${hint}`);
      settings.get().settings.defaultTerminal = "tmux";
      return "";
    },
    confirm: async (_title: string, message: string) => {
      confirmations.push(message);
      return confirmation === "approve";
    },
  });
  await emit(mock, "session_start", { reason: "startup" }, ctx);
  await mock.commands.get("fleet")?.handler("", ctx);
  await emit(mock, "session_shutdown", { reason: "quit" }, ctx);
  assert.match(prompts[1], /Optional first task.*detached zmx session/u);
  assert.doesNotMatch(prompts.join("\n"), /split/iu);
  assert.equal(confirmations.length, confirmation === "skip" ? 0 : 1);
  if (confirmations.length) assert.match(confirmations[0], /detached zmx session/iu);
  const message = notifications.at(-1)?.message ?? "";
  if (confirmation === "decline") {
    assert.equal(spawnDetached.mock.calls.length, 0);
    assert.doesNotMatch(message, /ready|attach|split/iu);
    return;
  }
  assert.equal(spawnDetached.mock.calls.length, 1);
  assert.match(message, /Child.*child-id.*ready.*detached zmx session/u);
  const command = prefix ? "env -u ZMX_SESSION_PREFIX zmx attach" : "zmx attach";
  assert.ok(message.endsWith(`\nAttach: ${command} ${terminalId}`));
});

test("direct invite joins in TUI and RPC but rejects unknown, trailing, JSON, and print input", async () => {
  for (const mode of ["tui", "rpc"] as const) {
    const mock = createMockPi();
    createPiFleetExtension({
      controllerDependencies: dependencies(),
      settingsRuntime: memorySettingsRuntime(),
    })(mock.pi);
    const context = createMockContext({ mode, hasUI: true, confirm: async () => true });
    await emit(mock, "session_start", { reason: "startup" }, context.ctx);
    const command = mock.commands.get("fleet");
    assert.ok(command);
    const invite = formatInvite(createGroup(Buffer.alloc(32, 12)).secret);
    await command.handler(invite, context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /joined/iu);
    assert.equal(JSON.stringify(context.notifications).includes(invite), false);
    await assert.rejects(Promise.resolve(command.handler(`${invite} trailing`, context.ctx)), /Usage/u);
    await assert.rejects(Promise.resolve(command.handler("unknown", context.ctx)), /Usage/u);
    await emit(mock, "session_shutdown", { reason: "quit" }, context.ctx);
  }
  for (const mode of ["json", "print"] as const) {
    const mock = createMockPi();
    createPiFleetExtension({
      controllerDependencies: dependencies(),
      settingsRuntime: memorySettingsRuntime(),
    })(mock.pi);
    const context = createMockContext({ mode, hasUI: false });
    await emit(mock, "session_start", { reason: "startup" }, context.ctx);
    const command = mock.commands.get("fleet");
    assert.ok(command);
    await assert.rejects(Promise.resolve(command.handler("", context.ctx)), /unavailable.*mode/iu);
    assert.equal(context.notifications.length, 0);
    await emit(mock, "session_shutdown", { reason: "quit" }, context.ctx);
  }
});

test.for(["json", "print"] as const)("saved Debug mode stays unavailable in %s mode", async (mode, context) => {
  const { settings, records } = fleetDebugFixture(context);
  await settings.update({ debug: true });
  const mock = createMockPi();
  createPiFleetExtension({ controllerDependencies: dependencies(), settingsRuntime: settings })(mock.pi);
  const { ctx } = createMockContext({ mode, hasUI: false });
  await emit(mock, "session_start", { reason: "startup" }, ctx);
  await emit(mock, "session_shutdown", { reason: "quit" }, ctx);
  assert.deepEqual(records(), []);
  assert.ok(!mock.tools.some(({ name }) => name === "fleet_debug"));
});

test.skipIf(process.getuid === undefined)(
  "reports local membership without probing any Fleet peer or writing the log",
  async (context) => {
    const fixture = fleetDebugFixture(context);
    await fixture.settings.update({ debug: true });
    const deps = dependencies();
    deps.environment = { TMUX: "canary", TMUX_PANE: "%2" };
    deps.createRex = () => ({
      assertAvailable: async () => "1.0.1",
      spawnSplit: async () => assert.fail("diagnostic must not split"),
    });
    const makeTransport = deps.createTransport;
    const list = vi.fn(async () => []);
    deps.createTransport = (options) => ({
      ...makeTransport(options),
      listPeers: list,
      send: async () => assert.fail("diagnostic must not send"),
    });
    deps.createLauncher = async () => assert.fail("diagnostic must not create a launcher");
    const mock = createMockPi();
    const { ctx } = createMockContext({
      mode: "tui",
      hasUI: true,
      confirm: async () => assert.fail("diagnostic must not prompt"),
    });
    const controller = new FleetController(mock.pi, deps, fixture.settings);
    await controller.sessionStart({ reason: "startup" }, ctx);
    const before = fixture.records();
    assert.deepEqual(await controller.diagnose(ctx), {
      defaultTerminal: "auto",
      launchTimeoutMs: 15000,
      confirmSessionLaunch: true,
      settingsInvalid: false,
      joined: false,
      acceptsRequests: false,
      terminal: { source: "auto", backend: "tmux", status: "available", version: "3.4" },
    });
    assert.deepEqual(fixture.records(), before);
    await controller.startNewGroup(ctx, false);
    controller.setAcceptsRequests(ctx, true);
    const checked = await controller.diagnose(ctx, "rex");
    assert.equal(checked.joined, true);
    assert.equal(checked.acceptsRequests, true);
    assert.deepEqual(checked.terminal, { source: "override", backend: "rex", status: "available", version: "1.0.1" });
    assert.equal(list.mock.calls.length, 1);
    assert.deepEqual(
      fixture
        .records()
        .slice(before.length)
        .map(({ event }) => event),
      ["group_connect", "peer_list"],
    );
    await controller.leave(ctx);
    assert.equal((await controller.diagnose(ctx)).joined, false);

    writeFileSync(fixture.settingsPath, '{"debug":"not a boolean"}');
    await assert.rejects(fixture.settings.update({ debug: false }));
    assert.equal((await controller.diagnose(ctx)).settingsInvalid, true);
    await controller.sessionShutdown({ reason: "reload" }, ctx);
    const records = fixture.records();
    await controller.sessionStart({ reason: "reload" }, ctx);
    await assert.rejects(controller.diagnose(ctx), /Debug mode on/u);
    await controller.sessionShutdown({ reason: "quit" }, ctx);
    assert.deepEqual(fixture.records(), records);
  },
);

test.skipIf(process.getuid === undefined)(
  "logging failure does not disable live diagnostics; cancellation and reload discard results",
  async (context) => {
    const fixture = fleetDebugFixture(context);
    await fixture.settings.update({ debug: true, defaultTerminal: "tmux" });
    writeFileSync(fixture.logPath, "canary log");
    chmodSync(fixture.logPath, 0o644);
    const deps = dependencies();
    const { promise: started, resolve: start } = Promise.withResolvers<AbortSignal>();
    const { promise: version, resolve: finish } = Promise.withResolvers<string>();
    const makeTmux = deps.createTmux;
    deps.createTmux = () => ({
      ...makeTmux(),
      assertAvailable: (signal) => {
        assert.ok(signal);
        start(signal);
        return version;
      },
    });
    const { ctx, notifications } = createMockContext({ mode: "rpc", hasUI: true });
    const controller = new FleetController(createMockPi().pi, deps, fixture.settings);
    await controller.sessionStart({ reason: "startup" }, ctx);
    const tool = new AbortController();
    const cancelled = controller.diagnose(ctx, undefined, tool.signal);
    const replaced = controller.diagnose(ctx);
    await started;
    tool.abort(new Error("tool cancelled"));
    await controller.sessionShutdown({ reason: "reload" }, ctx);
    await fixture.settings.update({ debug: false });
    await controller.sessionStart({ reason: "reload" }, ctx);
    finish("3.4");
    await assert.rejects(cancelled, /tool cancelled/u);
    await assert.rejects(replaced, /abort/iu);
    assert.equal(notifications.filter(({ message }) => message.includes("could not write")).length, 1);
    assert.equal((await started).aborted, true);
    await controller.sessionShutdown({ reason: "quit" }, ctx);
  },
);

function memorySettingsRuntime(): FleetSettingsRuntime & {
  calls: { reload: number; flush: number };
} {
  const state: FleetSettingsState = {
    settings: { ...DEFAULT_FLEET_SETTINGS },
    sources: {
      defaultTerminal: "built-in",
      confirmSessionLaunch: "built-in",
      launchTimeoutMs: "built-in",
      debug: "built-in",
    },
    canSave: true,
  };
  const calls = { reload: 0, flush: 0 };
  return {
    calls,
    get: () => state,
    getPath: () => "/tmp/pi-fleet.json",
    reload: async () => {
      calls.reload += 1;
      return state;
    },
    update: async () => state,
    flush: async () => {
      calls.flush += 1;
    },
  };
}
