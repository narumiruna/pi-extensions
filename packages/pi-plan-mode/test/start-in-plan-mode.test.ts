import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import planMode from "../src/plan-mode.js";
import { createMockContext, createMockPi } from "./support.js";

function setup() {
  const mock = createMockPi({ activeTools: ["read", "bash", "edit", "write"] });
  planMode(mock.pi, { readSettings: async () => ({ kind: "missing" as const }) });
  const context = createMockContext();
  return {
    mock,
    context,
    start: (reason: string) => mock.events.get("session_start")?.[0]?.({ reason }, context.ctx),
  };
}

afterEach(() => {
  delete process.env.PI_PLAN_MODE;
});

test("PI_PLAN_MODE starts a new session in Plan mode", async () => {
  process.env.PI_PLAN_MODE = "1";
  const { mock, context, start } = setup();

  await start("new");

  assert.ok(
    context.notifications.some((notification) => notification.message.startsWith("Plan mode enabled")),
    "the session should announce that Plan mode is active",
  );
  const blocked = (await mock.events.get("tool_call")?.[0]?.(
    { toolName: "edit", input: { path: "notes.md", content: "hi" } },
    context.ctx,
  )) as { block?: boolean } | undefined;
  assert.equal(blocked?.block, true, "the first turn must already be read-only");
});

test("PI_PLAN_MODE leaves resumed sessions to their saved state", async () => {
  process.env.PI_PLAN_MODE = "1";
  const { context, start } = setup();

  await start("startup");

  assert.equal(
    context.notifications.some((notification) => notification.message.startsWith("Plan mode enabled")),
    false,
  );
});

test("Plan mode does not start without PI_PLAN_MODE", async () => {
  const { context, start } = setup();

  await start("new");

  assert.equal(
    context.notifications.some((notification) => notification.message.startsWith("Plan mode enabled")),
    false,
  );
});
