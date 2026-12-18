import assert from "node:assert/strict";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { startFreshImplementationSession } from "../src/fresh-implementation.js";
import { latestModeContract } from "../src/mode-contract.js";
import planMode from "../src/plan-mode.js";
import { restorePlanModeState } from "../src/state.js";
import { createMockContext, createMockPi } from "./support.js";

const STATE_TYPE = "plan-mode-state";

function setup(mode = "rpc") {
  const manager = SessionManager.inMemory();
  manager.appendModelChange("fixture", "test");
  manager.appendThinkingLevelChange("low");
  const mock = createMockPi({ activeTools: ["read", "bash", "edit", "write"] });
  mock.rawPi.appendEntry = (type, data) => manager.appendCustomEntry(type, data);
  planMode(mock.pi, { readSettings: async () => ({ kind: "missing" as const }) });
  const abort = vi.fn();
  const context = createMockContext({ sessionManager: manager, mode, abort });
  const emit = async (name: string, event: unknown) => mock.events.get(name)?.[0]?.(event, context.ctx);
  return {
    mock,
    context,
    manager,
    abort,
    emit,
    start: (reason: string) => emit("session_start", { reason }),
    command: (args: string) => mock.commands.get("plan")?.handler(args, context.ctx),
    input: (text = "hello") => emit("input", { text, source: "extension" }),
    edit: async () =>
      (await emit("tool_call", { toolName: "edit", input: { path: "notes.md" } })) as { block: boolean } | undefined,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
});

test.each([
  ["startup", "1"],
  ["startup", "  TrUe "],
  ["new", "yes"],
  ["new", "ON"],
])("%s with PI_PLAN_MODE=%s protects the first turn", async (reason, value) => {
  vi.stubEnv("PI_PLAN_MODE", value);
  const session = setup();
  await session.start(reason);
  assert.equal(session.context.statuses.get("plan-mode"), "plan active");
  assert.equal((await session.edit())?.block, true);
  assert.equal(await session.input(), undefined);
  await session.emit("before_agent_start", { messageType: "user" });
  assert.equal(restorePlanModeState(session.manager.getBranch(), STATE_TYPE).startupPending, true);
  await session.emit("agent_start", {});
  assert.equal(session.abort.mock.calls.length, 0);
  assert.equal(
    session.context.notifications.filter(({ message }) => message.startsWith("Plan mode enabled")).length,
    1,
  );
  assert.equal(restorePlanModeState(session.manager.getBranch(), STATE_TYPE).startupPending, undefined);
  assert.equal((await session.edit())?.block, true);
  await session.command("exit");
  assert.equal(await session.edit(), undefined);
});

test.each([undefined, "0", "false", "unknown"])("PI_PLAN_MODE=%s leaves a new session unchanged", async (value) => {
  vi.stubEnv("PI_PLAN_MODE", value);
  const session = setup();
  await session.start("new");
  assert.equal(await session.edit(), undefined);
  assert.deepEqual(session.mock.sentMessages, []);
});

test.each(["resume", "fork", "reload"])("PI_PLAN_MODE does not override %s", async (reason) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start(reason);
  assert.equal(await session.edit(), undefined);
});

test("hidden extension setup contracts do not prevent Plan mode on launch", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  session.manager.appendCustomEntry("pi-context-management-state", {});
  session.manager.appendCustomMessageEntry("pi-context-management-contract", "Context setup", false);
  await session.start("startup");
  assert.equal(await session.input(), undefined);
  assert.equal((await session.edit())?.block, true);
});

test("visible messages and Plan transitions still count as existing history", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  for (const customType of ["visible-note", "plan-mode-transition"]) {
    const session = setup();
    session.manager.appendCustomMessageEntry(customType, "Earlier message", customType === "visible-note");
    await session.start("startup");
    assert.equal(await session.edit(), undefined);
  }
});

test("startup preserves existing conversations and explicit Plan state even before the first message", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  for (const existing of ["conversation", "saved plan"]) {
    const session = setup();
    if (existing === "conversation") {
      session.manager.appendMessage({ role: "user", content: "existing", timestamp: 1 });
    } else {
      session.manager.appendCustomEntry(STATE_TYPE, {
        enabled: false,
        savedPlan: { plan: "Saved plan", source: "plan_mode_complete" },
      });
    }
    const before = session.manager.getBranch();
    await session.start("startup");
    assert.equal(await session.edit(), undefined);
    assert.deepEqual(session.manager.getBranch(), before);
  }
});

test.each(["rpc", "print"])("%s blocks prompts and tools after failed activation until retry or exit", async (mode) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup(mode);
  const tools = session.mock.rawPi.getActiveTools();
  session.mock.rawPi.setActiveTools(["read", "edit", "write"]);
  const start = session.start("new");
  if (mode === "print") await assert.rejects(start, /plan_mode_question/);
  else await start;
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
  await session.emit("agent_start", {});
  assert.equal(session.abort.mock.calls.length, 1);
  await session.start("reload");
  assert.deepEqual(await session.input(), { action: "handled" });
  if (mode === "rpc") {
    session.mock.rawPi.setActiveTools(tools);
    await session.command("start");
  } else {
    await session.command("exit");
  }
  assert.equal(await session.input(), undefined);
  assert.equal((await session.edit())?.block, mode === "rpc" ? true : undefined);
});

test.each([
  ["startup", "start"],
  ["startup", "exit"],
  ["new", "start"],
  ["new", "exit"],
])("%s: losing a helper before the first prompt blocks input until /plan %s", async (reason, command) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  const tools = session.mock.rawPi.getActiveTools();
  await session.start(reason);
  assert.equal(session.context.statuses.get("plan-mode"), "plan active");
  session.mock.rawPi.setActiveTools(tools.filter((name) => name !== "plan_mode_question"));

  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
  assert.equal(restorePlanModeState(session.manager.getBranch(), STATE_TYPE).startupPending, true);
  session.mock.rawPi.setActiveTools(tools);
  assert.deepEqual(await session.input(), { action: "handled" });
  await session.command(command);
  assert.equal(await session.input(), undefined);
  assert.equal((await session.edit())?.block, command === "start" ? true : undefined);
});

test.each(["rpc", "print"])("%s preserves automatic protection across reload before the first prompt", async (mode) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup(mode);
  await session.start("startup");
  const tools = session.mock.rawPi.getActiveTools();
  vi.stubEnv("PI_PLAN_MODE", undefined);
  session.mock.rawPi.setActiveTools(["read", "edit"]);
  await session.start("reload");

  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
  session.mock.rawPi.setActiveTools(tools);
  await session.command("start");
  assert.equal(await session.input(), undefined);
  assert.equal((await session.edit())?.block, true);
});

test.each(["startup", "new"])("%s keeps protection if Pi rejects input before the first turn", async (reason) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start(reason);
  assert.equal(await session.input(), undefined);
  session.mock.rawPi.setActiveTools(["edit"]);
  await session.start("reload");
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
  await session.command("exit");
  assert.equal(await session.edit(), undefined);
});

test("the first turn aborts if a helper is lost after input", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start("startup");
  assert.equal(await session.input(), undefined);
  await session.emit("before_agent_start", { messageType: "user" });
  session.mock.rawPi.setActiveTools(["edit"]);
  await session.emit("agent_start", {});
  assert.equal(session.abort.mock.calls.length, 1);
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
});

test("failure to save admission aborts the turn and keeps the startup check", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start("new");
  assert.equal(await session.input(), undefined);
  const append = session.mock.rawPi.appendEntry;
  session.mock.rawPi.appendEntry = (type, data) => {
    append(type, data);
    session.mock.rawPi.appendEntry = append;
    throw new Error("Cannot save admission");
  };
  await assert.rejects(session.emit("agent_start", {}), /Cannot save admission/);
  assert.equal(session.abort.mock.calls.length, 1);
  assert.equal(restorePlanModeState(session.manager.getBranch(), STATE_TYPE).startupPending, true);
  assert.equal((await session.edit())?.block, true);
});

test("a custom first turn after reload runs under the restored Plan policy", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start("startup");
  await session.start("reload");
  await session.emit("before_agent_start", { messageType: "custom" });
  await session.emit("agent_start", {});
  assert.equal(session.abort.mock.calls.length, 0);
  assert.equal((await session.edit())?.block, true);
});

test("a successful reload still checks for helper loss before the first prompt", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start("new");
  await session.start("reload");
  session.mock.rawPi.setActiveTools(["edit"]);
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
  await session.command("exit");
  assert.equal(await session.edit(), undefined);
});

test("failed first-prompt restoration still blocks input if the pending state cannot be saved", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  await session.start("new");
  session.mock.rawPi.setActiveTools(["edit"]);
  session.mock.rawPi.appendEntry = () => {
    throw new Error("Cannot save session");
  };
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
});

test("failed persistence and notifications cannot admit a prompt after a failed start", async () => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  session.mock.rawPi.setActiveTools(["edit"]);
  session.mock.rawPi.appendEntry = () => {
    throw new Error("Cannot save session");
  };
  await assert.rejects(session.start("new"), /Cannot save session/);
  const { ui } = session.context.ctx as { ui: { notify: () => void } };
  ui.notify = () => {
    throw new Error("Cannot notify");
  };
  assert.deepEqual(await session.input(), { action: "handled" });
  assert.equal((await session.edit())?.block, true);
});

test.each(["active", "pending", "normal", "setup-first"])("clear-on-start handoff: %s", async (destination) => {
  vi.stubEnv("PI_PLAN_MODE", "1");
  const session = setup();
  const setupFails = destination === "active" || destination === "pending";
  const source = createMockContext({
    mode: "rpc",
    model: { provider: "fixture", id: "test" },
    modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true }) },
    sessionManager: SessionManager.inMemory(),
    newSession: async (options: {
      setup: (manager: SessionManager) => Promise<void>;
      withSession: (ctx: unknown) => Promise<void>;
    }) => {
      if (destination === "pending") session.mock.rawPi.setActiveTools(["read", "edit", "write"]);
      if (destination !== "setup-first") {
        await session.start("new");
        session.mock.rawPi.setActiveTools(["read", "edit", "write"]);
      }
      if (setupFails) {
        vi.spyOn(session.manager, "appendCustomEntry").mockImplementation(() => {
          throw new Error("Destination state write failed");
        });
      }
      await options.setup(session.manager);
      if (destination === "setup-first") await session.start("new");
      await options.withSession({ ...(session.context.ctx as object), sendUserMessage: session.input });
      return { cancelled: false };
    },
  });
  const result = await startFreshImplementationSession(source.ctx, {
    plan: "Implement this plan",
    source: "plan_mode_complete",
    retention: "clear-on-start",
    stateEntryType: STATE_TYPE,
    isCurrent: () => true,
  });
  assert.equal(latestModeContract(session.manager.getBranch())?.mode, "normal");
  assert.ok(!session.context.notifications.some(({ message }) => message.startsWith("Plan mode enabled")));
  if (setupFails) {
    assert.equal(result.kind, "partial");
    assert.equal(session.context.editorText, "");
    const message = session.context.notifications.at(-1)?.message ?? "";
    assert.match(message, /resume the parent planning session/i);
    assert.doesNotMatch(message, /submit it/i);
    return;
  }
  assert.equal(result.kind, "started");
  assert.equal(restorePlanModeState(session.manager.getBranch(), STATE_TYPE).enabled, false);
  assert.equal(await session.edit(), undefined);
});
