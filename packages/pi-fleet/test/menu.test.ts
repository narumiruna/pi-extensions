import assert from "node:assert/strict";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { createRpcHarness, createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { createFleetMenu, type FleetMenuSource, type FleetMenuState, showFleetMenu } from "../src/pi/menu.js";
import { DEFAULT_FLEET_SETTINGS, type FleetSettingsPatch, type FleetSettingsState } from "../src/pi/settings.js";
import type { SpawnSessionInput } from "../src/sessions/controller.js";
import { createTerminalLaunchError } from "../src/terminals/factory.js";

const defaultSettings: FleetSettingsState = {
  settings: { ...DEFAULT_FLEET_SETTINGS },
  sources: {
    defaultTerminal: "built-in",
    confirmSessionLaunch: "built-in",
    launchTimeoutMs: "built-in",
    debug: "built-in",
  },
  canSave: true,
};
const disconnected: FleetMenuState = {
  connected: false,
  acceptsRequests: false,
  peers: [],
  ...defaultSettings,
  settingsPath: "/tmp/pi-fleet.json",
};
const connected: FleetMenuState = {
  connected: true,
  groupId: "a".repeat(32),
  invite: `pifleet:v1:${"A".repeat(43)}`,
  acceptsRequests: false,
  self: {
    protocolVersion: 3,
    idle: true,
    sessionId: "self",
    endpointId: "a".repeat(24),
    name: "Main",
    cwd: "/tmp/main",
    pid: 123,
    acceptsRequests: false,
  },
  peers: [
    {
      protocolVersion: 3,
      idle: true,
      sessionId: "peer",
      endpointId: "b".repeat(24),
      name: "Peer",
      cwd: "/tmp/peer",
      pid: 456,
      acceptsRequests: true,
    },
  ],
  ...defaultSettings,
  settingsPath: "/tmp/pi-fleet.json",
};

function source(overrides: Partial<FleetMenuSource> = {}) {
  const calls: unknown[] = [];
  const value: FleetMenuSource = {
    snapshot: async () => disconnected,
    resolveTerminal: (preference) => (preference === "auto" ? "tmux" : preference),
    spawn: async (_ctx, input) => {
      calls.push({ kind: "spawn", input });
    },
    start: async () => {
      calls.push({ kind: "start" });
    },
    join: async (_ctx, invite) => {
      calls.push({ kind: "join", invite });
    },
    send: async (_ctx, options) => {
      calls.push({ kind: "send", options });
    },
    updateSettings: async (patch) => {
      calls.push({ kind: "settings", patch });
    },
    setAcceptsRequests: (value) => {
      calls.push({ kind: "policy", value });
    },
    leave: async () => {
      calls.push({ kind: "leave" });
    },
    ...overrides,
  };
  return { source: value, calls };
}

test("main menu exposes New Pi session first plus Settings and Status", async () => {
  const first = source({ snapshot: async () => disconnected });
  const firstMenu = createFleetMenu(first.source);
  assert.deepEqual(
    (
      firstMenu.menu.screens.main({ state: disconnected }) as unknown as {
        items: ReadonlyArray<{ label: string }>;
      }
    ).items.map(({ label }) => label),
    ["New Pi session…", "Join with invite", "Start local group", "Settings", "Status"],
  );
  const second = source({ snapshot: async () => connected });
  const secondMenu = createFleetMenu(second.source);
  assert.deepEqual(
    (
      secondMenu.menu.screens.main({ state: connected }) as unknown as {
        items: ReadonlyArray<{ label: string }>;
      }
    ).items.map(({ label }) => label),
    [
      "New Pi session…",
      "Send message",
      "Sessions",
      "Invite another session",
      "Request policy",
      "Settings",
      "Status",
      "Leave group…",
    ],
  );

  const context = createMockContext({ mode: "rpc", hasUI: true, select: async () => undefined });
  await showFleetMenu(context.ctx, second.source, { signal: new AbortController().signal, isCurrent: () => true });
  assert.deepEqual(second.calls, []);

  const settings = firstMenu.menu.screens.settings({ state: disconnected });
  assert.equal(settings.kind, "settings");
  if (settings.kind !== "settings") assert.fail("Expected settings screen");
  assert.deepEqual(
    settings.items.map((item) => [item.id, item.currentValue]),
    [
      ["defaultTerminal", "Automatic"],
      ["confirmSessionLaunch", "Ask"],
      ["debug", "Off"],
    ],
  );
  assert.deepEqual(settings.items[0]?.values, ["Automatic", "tmux", "Ghostty", "Zellij", "Herdr", "Rex", "zmx"]);
  assert.match((settings.lines ?? []).join("\n"), /\/tmp\/pi-fleet\.json/u);

  const invalidState: FleetMenuState = {
    ...disconnected,
    issue: { kind: "invalid", message: "invalid file" },
    canSave: false,
  };
  const invalidMain = firstMenu.menu.screens.main({ state: invalidState });
  assert.equal(invalidMain.kind, "actions");
  if (invalidMain.kind !== "actions") assert.fail("Expected actions screen");
  const invalidSettings = invalidMain.items.find((item) => item.id === "settings");
  assert.equal(invalidSettings && "to" in invalidSettings ? invalidSettings.to : undefined, "settingsInvalid");
});

test("setting actions persist exact patches and reject failed saves", async () => {
  const first = source();
  const firstMenu = createFleetMenu(first.source).menu;
  const context = createMockContext({ mode: "tui", hasUI: true });
  assert.deepEqual(
    await firstMenu.actions.setTerminal({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "Automatic",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await firstMenu.actions.setTerminal({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "Ghostty",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await firstMenu.actions.setTerminal({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "Zellij",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await firstMenu.actions.setTerminal({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "Rex",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await firstMenu.actions.setTerminal({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "zmx",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await firstMenu.actions.setConfirmation({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "confirmSessionLaunch",
      value: "Skip",
    }),
    { kind: "stay" },
  );
  for (const value of ["On", "Off"]) {
    assert.deepEqual(
      await firstMenu.actions.setDebug({
        ctx: context.ctx,
        state: disconnected,
        signal: new AbortController().signal,
        itemId: "debug",
        value,
      }),
      { kind: "stay" },
    );
  }
  assert.deepEqual(first.calls, [
    { kind: "settings", patch: { defaultTerminal: "auto" } },
    { kind: "settings", patch: { defaultTerminal: "ghostty" } },
    { kind: "settings", patch: { defaultTerminal: "zellij" } },
    { kind: "settings", patch: { defaultTerminal: "rex" } },
    { kind: "settings", patch: { defaultTerminal: "zmx" } },
    { kind: "settings", patch: { confirmSessionLaunch: false } },
    { kind: "settings", patch: { debug: true } },
    { kind: "settings", patch: { debug: false } },
  ]);
  assert.equal(context.notifications.at(-1)?.level, "info");

  const second = source({ updateSettings: async () => Promise.reject(new Error("save rejected")) });
  const failedContext = createMockContext({ mode: "tui", hasUI: true });
  assert.deepEqual(
    await createFleetMenu(second.source).menu.actions.setTerminal({
      ctx: failedContext.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "defaultTerminal",
      value: "Ghostty",
    }),
    { kind: "rejected" },
  );
  assert.match(failedContext.notifications.at(-1)?.message ?? "", /previous value remains/u);
});

function editorContext(select: ExtensionCommandContext["ui"]["select"]) {
  const tui = createTuiHarness();
  const ctx = createMockContext({
    mode: "tui",
    custom: tui.custom,
    input: async () => assert.fail("Unexpected single-line input"),
    editor: async () => assert.fail("Unexpected native editor"),
  }).ctx as ExtensionCommandContext;
  ctx.ui.select = select;
  return { ctx, tui };
}

test("spawn previews and pins the automatically resolved split backend", async () => {
  const { source: menuSource, calls } = source({ snapshot: async () => disconnected });
  const { menu } = createFleetMenu(menuSource);
  const selectionTitles: string[] = [];
  const selectionOptions: string[][] = [];
  const { ctx, tui } = editorContext(async (title, options) => {
    selectionTitles.push(title);
    selectionOptions.push(options);
    return "Down";
  });
  const result = menu.actions.spawn({
    ctx,
    state: disconnected,
    signal: new AbortController().signal,
    itemId: "spawn",
  });
  await tui.waitForOpen();
  assert.match(tui.render().join("\n"), /Optional first task.*idle/);
  tui.type("Investigate tests");
  tui.send("\n");
  tui.type("Report back");
  assert.deepEqual(calls, []);
  tui.send("\r");
  assert.deepEqual(await result, { kind: "close" });
  assert.deepEqual(selectionTitles, ["tmux split direction"]);
  assert.deepEqual(selectionOptions, [["Right", "Down", "Left", "Up"]]);
  assert.deepEqual(calls, [
    {
      kind: "spawn",
      input: {
        terminal: "tmux",
        direction: "down",
        task: "Investigate tests\nReport back",
      } satisfies SpawnSessionInput,
    },
  ]);
});

test("spawn uses Ghostty after it is selected in Settings", async () => {
  const ghosttyState: FleetMenuState = {
    ...disconnected,
    settings: { ...disconnected.settings, defaultTerminal: "ghostty" },
  };
  const { source: menuSource, calls } = source({ snapshot: async () => ghosttyState });
  const { menu } = createFleetMenu(menuSource);
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    select: async (title: string, options: string[]) => {
      assert.equal(title, "Ghostty split direction");
      assert.deepEqual(options, ["Right", "Down", "Left", "Up"]);
      return "Left";
    },
    input: async (title: string, hint: string) => {
      assert.equal(title, "Optional first task");
      assert.equal(hint, "Submit an empty value for an idle child session");
      return "";
    },
  });
  const result = await menu.actions.spawn({
    ctx: context.ctx,
    state: ghosttyState,
    signal: new AbortController().signal,
    itemId: "spawn",
  });
  assert.deepEqual(result, { kind: "close" });
  assert.deepEqual(calls, [
    {
      kind: "spawn",
      input: { terminal: "ghostty", direction: "left" } satisfies SpawnSessionInput,
    },
  ]);
});

test("spawn uses Zellij after it is selected in Settings", async () => {
  const zellijState: FleetMenuState = {
    ...disconnected,
    settings: { ...disconnected.settings, defaultTerminal: "zellij" },
  };
  const { source: menuSource, calls } = source({ snapshot: async () => zellijState });
  const { menu } = createFleetMenu(menuSource);
  const titles: string[] = [];
  const { ctx, tui } = editorContext(async (title) => {
    titles.push(title);
    return "Up";
  });
  const running = menu.actions.spawn({
    ctx,
    state: zellijState,
    signal: new AbortController().signal,
    itemId: "spawn",
  });
  await tui.waitForOpen();
  tui.send("\r");
  assert.deepEqual(await running, { kind: "close" });
  assert.deepEqual(titles, ["Zellij split direction"]);
  assert.deepEqual(calls, [
    {
      kind: "spawn",
      input: { terminal: "zellij", direction: "up" } satisfies SpawnSessionInput,
    },
  ]);
});

test.for(["auto", "zmx"] as const)("TUI %s launches a detached zmx session without a direction", async (preference) => {
  const state: FleetMenuState = {
    ...disconnected,
    settings: { ...disconnected.settings, defaultTerminal: preference },
  };
  const { source: menuSource, calls } = source({
    resolveTerminal: (value) => (value === "auto" ? "zmx" : value),
  });
  const { ctx, tui } = editorContext(async () => assert.fail("Unexpected split direction"));
  const launch = createFleetMenu(menuSource).menu.actions.spawn({
    ctx,
    state,
    signal: new AbortController().signal,
    itemId: "spawn",
  });
  await tui.waitForOpen();
  assert.match(tui.render().join("\n"), /Optional first task.*detached zmx session/u);
  state.settings.defaultTerminal = "tmux";
  tui.type("Investigate tests");
  tui.send("\r");
  assert.deepEqual(await launch, { kind: "close" });
  assert.deepEqual(calls, [{ kind: "spawn", input: { terminal: "zmx", task: "Investigate tests" } }]);
});

test("cancelled zmx launches keep recovery hints without exposing the first task", async () => {
  const { ctx, tui } = editorContext(async () => assert.fail("Unexpected split direction"));
  const messages: string[] = [];
  ctx.ui.notify = (message) => messages.push(message);
  const terminalId = "local-pifleet-0123456789abcdef01234567";
  const { source: menuSource } = source({
    resolveTerminal: () => "zmx",
    spawn: async (_ctx, _input, signal) => {
      assert.ok(signal);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      throw createTerminalLaunchError("zmx", "Launch interrupted.", true, terminalId);
    },
  });
  const launch = createFleetMenu(menuSource).menu.actions.spawn({
    ctx,
    state: disconnected,
    signal: new AbortController().signal,
    itemId: "spawn",
  });
  await tui.waitForOpen();
  tui.type("private task");
  tui.send("\r");
  await tui.waitForOpen();
  assert.match(tui.render().join("\n"), /Launching a detached zmx session/u);
  tui.press("tui.select.cancel");
  assert.deepEqual(await launch, { kind: "stay" });
  assert.equal(messages.length, 1);
  assert.match(messages[0], /detached zmx session.*may have received the first task/u);
  assert.match(messages[0], /zmx list --short.*env -u ZMX_SESSION_PREFIX zmx attach/u);
  assert.ok(messages[0].includes(terminalId));
  assert.doesNotMatch(messages[0], /private task|split/u);
});

test.for(["before split", "idle split", "possible kickoff", "stale"])("launch cancellation: %s", async (stage) => {
  const { ctx, tui } = editorContext(async (_title, options) => options[0]);
  const messages: string[] = [];
  ctx.ui.notify = (message) => messages.push(message);
  const owner = new AbortController();
  const { source: menuSource } = source({
    spawn: async (_ctx, _input, signal) => {
      assert.ok(signal);
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      throw createTerminalLaunchError("tmux", "untrusted error", stage !== "before split", "%42");
    },
  });
  const { menu } = createFleetMenu(menuSource);
  const launch = menu.actions.spawn({ ctx, signal: owner.signal, state: disconnected, itemId: "spawn" });
  await tui.waitForOpen();
  if (stage === "possible kickoff") tui.type("private task");
  tui.send("\r");
  await tui.waitForOpen();
  if (stage === "stale") owner.abort();
  else tui.press("tui.select.cancel");
  assert.deepEqual(await launch, { kind: stage === "stale" ? "close" : "stay" });
  if (stage === "before split" || stage === "stale") assert.deepEqual(messages, []);
  else {
    assert.equal(messages.length, 1);
    assert.match(messages[0], /split.*before retrying/iu);
    assert.equal(messages[0].includes("first task"), stage === "possible kickoff");
    assert.doesNotMatch(messages[0], /private task|untrusted error/u);
  }
});

test("canceling during launcher cleanup preserves a successful split instead of offering a retry", async () => {
  const { ctx, tui } = editorContext(async (_title, options) => options[0]);
  const cleanup = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const { source: menuSource } = source({
    spawn: async () => {
      ready.resolve();
      await cleanup.promise;
    },
  });
  const { menu } = createFleetMenu(menuSource);
  const launch = menu.actions.spawn({
    ctx,
    signal: new AbortController().signal,
    state: disconnected,
    itemId: "spawn",
  });
  await tui.waitForOpen();
  tui.type("first task");
  tui.send("\r");
  await tui.waitForOpen();
  await ready.promise;
  tui.press("tui.select.cancel");
  cleanup.resolve();
  assert.deepEqual(await launch, { kind: "close" });
});

test("the Launching loader owns cancellation only after task submission", async () => {
  const { ctx, tui } = editorContext(async (_title, options) => options[0]);
  const calls: SpawnSessionInput[] = [];
  let launch: AbortSignal | undefined;
  const { source: menuSource } = source({
    spawn: async (_ctx, input, signal) => {
      calls.push(input);
      assert.ok(signal);
      launch = signal;
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      signal.throwIfAborted();
    },
  });
  const running = showFleetMenu(ctx, menuSource, { signal: new AbortController().signal, isCurrent: () => true });
  await tui.waitForOpen();
  tui.send("\r");
  await tui.waitForOpen();
  assert.match(tui.render().join("\n"), /Optional first task/);
  assert.deepEqual(calls, []);
  tui.send("\r");
  await tui.waitForOpen();
  assert.match(tui.render().join("\n"), /Launching/);
  assert.deepEqual(calls, [{ terminal: "tmux", direction: "right" }]);
  tui.press("tui.select.cancel");
  await waitForOpenCount(tui, 4);
  assert.equal(launch?.aborted, true);
  assert.match(tui.render().join("\n"), /New Pi session/);
  tui.press("ctrl+c");
  await running;
});

for (const end of ["dispose", "stale"])
  test(`the Fleet menu cannot reopen after editor ${end}`, async () => {
    let current = true;
    const { ctx, tui } = editorContext(async (_title, options) => options[0]);
    const { source: menuSource, calls } = source();
    const running = showFleetMenu(ctx, menuSource, { signal: new AbortController().signal, isCurrent: () => current });
    await tui.waitForOpen();
    tui.send("\r");
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Optional first task/);
    if (end === "dispose") tui.dispose();
    else {
      current = false;
      tui.send("\r");
    }
    await running;
    assert.equal(tui.openCount, 2);
    assert.deepEqual(calls, []);
  });

for (const action of ["spawn", "send"] as const) {
  for (const exit of ["back", "close", "abort"])
    test(`${action}: ${exit} while editing has no effect`, async () => {
      const { source: menuSource, calls } = source();
      const { ctx, tui } = editorContext(async (_title, options) => options[0]);
      const controller = new AbortController();
      const pending = createFleetMenu(menuSource).menu.actions[action]({
        ctx,
        state: connected,
        signal: controller.signal,
        itemId: action,
      });
      await tui.waitForOpen();
      tui.type("unsent");
      if (exit === "abort") controller.abort();
      else tui.send(exit === "close" ? "\x03" : "\x1b");
      await pending;
      tui.send("\r");
      assert.deepEqual(calls, []);
    });
}

for (const mode of ["notify", "request", "blank"] as const)
  test(`Message editor: ${mode}`, async () => {
    const { source: menuSource, calls } = source();
    const { ctx, tui } = editorContext(async (title, options) => {
      if (title !== "Delivery mode") return options[0];
      assert.match(options[1], /paid turn/);
      return options[Number(mode === "request")];
    });
    const pending = createFleetMenu(menuSource).menu.actions.send({
      ctx,
      state: connected,
      signal: new AbortController().signal,
      itemId: "send",
    });
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Message/);
    const text = mode === "blank" ? "   " : "Check this\nThen reply";
    tui.send(`\x1b[200~${text}\x1b[201~`);
    tui.send("\r");
    await pending;
    assert.deepEqual(
      calls,
      mode === "blank" ? [] : [{ kind: "send", options: { targetSessionId: "peer", mode, text } }],
    );
  });

test("RPC Message still requests one input with the caller signal", async () => {
  const { source: menuSource, calls } = source();
  const signal = new AbortController().signal;
  const { ctx } = createMockContext({
    mode: "rpc",
    select: async (_: string, options: string[]) => options[0],
    input: async (title: string, _: string, opts: { signal: AbortSignal }) => {
      assert.equal(title, "Message");
      assert.equal(opts.signal, signal);
      return "sent";
    },
  });
  await createFleetMenu(menuSource).menu.actions.send({ ctx, state: connected, signal, itemId: "send" });
  assert.deepEqual(calls, [{ kind: "send", options: { targetSessionId: "peer", text: "sent", mode: "notify" } }]);
});

test("cancelled direction choice creates no spawn side effects", async () => {
  const { source: menuSource, calls } = source({ snapshot: async () => disconnected });
  const { menu } = createFleetMenu(menuSource);
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    select: async () => undefined,
  });
  assert.deepEqual(
    await menu.actions.spawn({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "spawn",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(calls, []);
});

test("cancelled dialogs create no group or join side effects", async () => {
  const { source: menuSource, calls } = source();
  const { menu } = createFleetMenu(menuSource);
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    confirm: async () => false,
  });
  assert.deepEqual(
    await menu.actions.start({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "start",
    }),
    { kind: "stay" },
  );
  assert.deepEqual(
    await menu.actions.join({
      ctx: context.ctx,
      state: disconnected,
      signal: new AbortController().signal,
      itemId: "join",
      value: `pifleet:v1:${"A".repeat(43)}`,
    }),
    { kind: "stay" },
  );
  assert.deepEqual(calls, []);
});

test("request policy warns before enabling and leave requires its review action", async () => {
  const { source: menuSource, calls } = source({ snapshot: async () => connected });
  const { menu } = createFleetMenu(menuSource);
  const context = createMockContext({ mode: "tui", hasUI: true, confirm: async () => true });
  assert.deepEqual(
    await menu.actions.setPolicy({
      ctx: context.ctx,
      state: connected,
      signal: new AbortController().signal,
      itemId: "allow",
    }),
    { kind: "to", screen: "requestPolicy" },
  );
  assert.deepEqual(
    await menu.actions.leave({
      ctx: context.ctx,
      state: connected,
      signal: new AbortController().signal,
      itemId: "leave",
    }),
    { kind: "to", screen: "main" },
  );
  assert.deepEqual(calls, [{ kind: "policy", value: true }, { kind: "leave" }]);
});

test("TUI Settings changes apply immediately and failed saves restore the previous value", async () => {
  let state = disconnected;
  const patches: FleetSettingsPatch[] = [];
  const tui = createTuiHarness({ width: 70, rows: 24 });
  const successfulSource = source({
    snapshot: async () => state,
    updateSettings: async (patch) => {
      patches.push(patch);
      state = { ...state, settings: { ...state.settings, ...patch } };
    },
  }).source;
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = showFleetMenu(context.ctx, successfulSource, {
    signal: new AbortController().signal,
    isCurrent: () => true,
  });
  await tui.waitForOpen();
  for (let index = 0; index < 3; index += 1) tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await waitForOpenCount(tui, 2);
  tui.press("tui.select.confirm");
  await tui.waitForPending();
  await waitForOpenCount(tui, 3);
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await tui.waitForPending();
  await waitForOpenCount(tui, 4);
  tui.press("tui.select.cancel");
  await waitForOpenCount(tui, 5);
  tui.press("ctrl+c");
  await running;
  assert.deepEqual(patches, [{ defaultTerminal: "tmux" }, { confirmSessionLaunch: false }]);

  const failingTui = createTuiHarness({ width: 70, rows: 24 });
  const failedContext = createMockContext({
    mode: "tui",
    hasUI: true,
    custom: failingTui.custom,
  });
  const failing = showFleetMenu(
    failedContext.ctx,
    source({ updateSettings: async () => Promise.reject(new Error("save rejected")) }).source,
    { signal: new AbortController().signal, isCurrent: () => true },
  );
  await failingTui.waitForOpen();
  for (let index = 0; index < 3; index += 1) failingTui.press("tui.select.down");
  failingTui.press("tui.select.confirm");
  await waitForOpenCount(failingTui, 2);
  failingTui.press("tui.select.confirm");
  await failingTui.waitForPending();
  assert.match(failingTui.render().join("\n"), /Default terminal\s+Automatic/u);
  failingTui.press("ctrl+c");
  await failing;
  assert.match(failedContext.notifications.at(-1)?.message ?? "", /previous value remains/u);
});

test("RPC Settings persists terminal, confirmation, and Debug mode through the shared menu", async () => {
  let state = disconnected;
  const patches: FleetSettingsPatch[] = [];
  const menuSource = source({
    snapshot: async () => state,
    updateSettings: async (patch) => {
      patches.push(patch);
      state = { ...state, settings: { ...state.settings, ...patch } };
    },
  }).source;
  const rpc = createRpcHarness([
    {
      kind: "select",
      options: ["New Pi session…", "Join with invite", "Start local group", "Settings", "Status"],
      response: "Settings",
    },
    {
      kind: "select",
      options: ["Default terminal (Automatic)", "Confirm new sessions (Ask)", "Debug mode (Off)", "Back"],
      response: "Default terminal (Automatic)",
    },
    {
      kind: "select",
      options: ["Default terminal (tmux)", "Confirm new sessions (Ask)", "Debug mode (Off)", "Back"],
      response: "Confirm new sessions (Ask)",
    },
    {
      kind: "select",
      options: ["Default terminal (tmux)", "Confirm new sessions (Skip)", "Debug mode (Off)", "Back"],
      response: "Debug mode (Off)",
    },
    {
      kind: "select",
      options: ["Default terminal (tmux)", "Confirm new sessions (Skip)", "Debug mode (On)", "Back"],
      response: undefined,
    },
    {
      kind: "select",
      options: ["New Pi session…", "Join with invite", "Start local group", "Settings", "Status"],
      response: undefined,
    },
  ]);
  const context = createMockContext({ mode: "rpc", hasUI: true, ...rpc.ui });
  await showFleetMenu(context.ctx, menuSource, {
    signal: new AbortController().signal,
    isCurrent: () => true,
  });
  assert.deepEqual(patches, [{ defaultTerminal: "tmux" }, { confirmSessionLaunch: false }, { debug: true }]);
  rpc.assertConsumed();
});

async function waitForOpenCount(tui: ReturnType<typeof createTuiHarness>, expected: number): Promise<void> {
  while (tui.openCount < expected) {
    if (tui.isOpen) await Promise.resolve();
    else await tui.waitForOpen();
  }
}
