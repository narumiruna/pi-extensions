import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createContextBoundary } from "../src/context-boundary.js";
import {
  CONTEXT_RESTORATION_TYPE,
  contextRestorations,
  restoreImplementationContext,
  restoreModeContext,
} from "../src/context-restoration.js";
import { formatImplementationHandoff } from "../src/fresh-implementation.js";
import { createImplementationRetentionCoordinator } from "../src/implementation-retention.js";
import { createInteractionContractMessage } from "../src/interaction-contract.js";
import { createImplementationContextMessage } from "../src/message-transform.js";
import { createModeContractMessage, modeContractFromMessage, type PlanModeContract } from "../src/mode-contract.js";
import planMode from "../src/plan-mode.js";
import type { ActiveImplementationPlan } from "../src/state.js";
import { createMockContext, createMockPi } from "./support.js";

const user = (content: string, timestamp = 1) => ({ role: "user", content, timestamp });
const retained = [{ role: "compactionSummary", summary: "Old work", timestamp: 20 }, user("Keep working")];
const plan: ActiveImplementationPlan = {
  id: "first-approval",
  plan: "# Approved plan\n\n1. Test the retained history.",
  source: "plan_mode_complete",
  startedAt: 22,
  retention: "keep",
};

function branchHarness(branch: unknown[] = []) {
  const persist: Parameters<typeof restoreModeContext>[4] = (data) => {
    branch.push({ type: "custom", customType: CONTEXT_RESTORATION_TYPE, data });
  };
  const mode = (raw: unknown[], expected: PlanModeContract = "normal", id?: string) =>
    restoreModeContext(raw, contextRestorations(branch), expected, id, persist);
  const project = (raw: unknown[], active: ActiveImplementationPlan = plan, id?: string) => {
    const messages = createImplementationRetentionCoordinator().transformContext(raw, {
      enabled: false,
      awaitingAction: false,
      activeImplementation: active,
    }).messages;
    return restoreImplementationContext(mode(messages, "normal", id), contextRestorations(branch), active, persist);
  };
  return { branch, project, mode };
}

test("a reloaded branch replays both first tail placements from independently rebuilt history", () => {
  const h = branchHarness();
  const first = h.project(retained, plan, "delayed-normal");
  assert.deepEqual(first.slice(0, 2), retained);
  assert.equal(modeContractFromMessage(first[2]), "normal");
  assert.deepEqual(first[3], createImplementationContextMessage(plan));
  assert.equal(h.branch.length, 2);
  const hReloaded = branchHarness(structuredClone(h.branch));
  const next = user("Next turn");
  const delayedMode = createModeContractMessage("normal", 300, "delayed-normal");
  const handoff = user(formatImplementationHandoff(plan.plan));
  const raw = [{ ...retained[0], timestamp: 21 }, { ...retained[1], timestamp: 3 }, next, delayedMode, handoff];
  assert.deepEqual(hReloaded.project(raw).slice(2), [...first.slice(2), next]);
  assert.equal(hReloaded.branch.length, 2);
  assert.deepEqual(hReloaded.project(raw), hReloaded.project(raw));
});

test("resume preserves the v1 Plan and questionnaire prefix at a saved compaction boundary", async () => {
  const branch: unknown[] = [];
  const fresh = branchHarness(branch).mode(retained, "plan", "first-mode");
  const record = contextRestorations(branch)[0];
  assert.ok(record?.kind === "mode" && record.version === 2);
  const planMessage = {
    ...createModeContractMessage("plan", 0, "first-mode"),
    content: readFileSync(new URL("../templates/pre-tool-question-plan-contract.txt", import.meta.url), "utf8").replace(
      /\r\n/g,
      "\n",
    ),
  };
  const restoredPlan = { ...planMessage, details: { ...planMessage.details, restorationHash: record.boundary.hash } };
  const before = [...retained, restoredPlan];
  const boundary = createContextBoundary(before, true);
  const questions = createInteractionContractMessage("questions", 0, 1);
  const interaction = { ...questions, details: { ...questions.details, contextBoundary: boundary } };
  const next = user("Another turn");
  const normalized = (messages: unknown[]) =>
    convertToLlm(messages as never).map(({ role, content }) => ({ role, content }));
  const current = branchHarness(structuredClone(branch)).mode([...retained, next], "plan", "first-mode");
  assert.deepEqual(normalized(current), normalized([...fresh, next]));

  const legacyBranch = [
    { type: "custom", customType: CONTEXT_RESTORATION_TYPE, data: { ...record, version: 1 } },
    {
      type: "custom",
      customType: "plan-mode-state",
      data: {
        enabled: true,
        awaitingAction: false,
        interactionMode: "questions",
        interactionRestorations: [{ version: 1, mode: "questions", boundary }],
      },
    },
  ];
  const mock = createMockPi({ activeTools: ["read"] });
  const { ctx } = createMockContext({ sessionManager: { getBranch: () => legacyBranch } });
  planMode(mock.pi, { readSettings: async () => ({ kind: "missing" }) });
  await mock.events.get("session_start")?.[0]?.({ reason: "resume" }, ctx);
  try {
    const transform = mock.events.get("context_with_system")?.[0];
    assert.ok(transform);
    for (const late of [[], [planMessage, interaction]]) {
      const result = (await transform({ messages: [...retained, next, ...late] }, ctx)) as { messages: unknown[] };
      assert.deepEqual(normalized(result.messages), normalized([...before, interaction, next]));
    }
    assert.equal(mock.sentMessages.length, 0);
  } finally {
    await mock.events.get("session_shutdown")?.[0]?.({ reason: "quit" }, ctx);
  }
});

test("same-mode publications from newer transitions and changed branch prefixes do not use a stale anchor", () => {
  const h = branchHarness();
  const restored = h.mode(retained, "plan", "first-mode");
  const originalNormal = createModeContractMessage("normal", 200, "normal-transition");
  const laterPlan = createModeContractMessage("plan", 201, "later-mode");
  assert.deepEqual(h.mode([...retained, originalNormal, laterPlan], "plan", "later-mode"), [
    ...restored,
    originalNormal,
    laterPlan,
  ]);
  const changed = [retained[0], user("Different same-length branch"), user("More context")];
  const onBranch = h.mode(changed, "plan");
  assert.deepEqual(onBranch.slice(0, changed.length), changed);
  assert.equal(modeContractFromMessage(onBranch.at(-1)), "plan");
  assert.equal(h.branch.length, 2);
});

test("clearing and same-text supersession discard the old implementation recovery", () => {
  const h = branchHarness();
  h.project(retained);
  const olderContext = createImplementationContextMessage(plan);
  const replacement = { ...plan, id: "new-approval" };
  const next = user("New turn");
  const current = h.project([...retained, olderContext, next], replacement);
  assert.deepEqual(current.slice(-2), [next, createImplementationContextMessage(replacement)]);
  assert.ok(!current.includes(olderContext));
  const cleared = createImplementationRetentionCoordinator().transformContext([...retained, olderContext], {
    enabled: false,
    awaitingAction: false,
  }).messages;
  assert.deepEqual(cleared, retained);
});

test("an exact retained handoff keeps its original placement", () => {
  const h = branchHarness();
  const mode = createModeContractMessage("normal");
  const handoff = user(formatImplementationHandoff(plan.plan));
  const next = user("Inspect the work");
  assert.deepEqual(h.project([mode, handoff, next, handoff]), [mode, handoff, next]);
  assert.equal(h.branch.length, 0);
});

test("required recovery aborts the request when its branch record cannot be saved", async () => {
  const mock = createMockPi({ activeTools: ["read"] });
  const append = mock.rawPi.appendEntry;
  mock.rawPi.appendEntry = (type, data) => {
    if (type === CONTEXT_RESTORATION_TYPE) throw new Error("simulation: unwritable session");
    append(type, data);
  };
  let aborted = 0;
  const { ctx } = createMockContext({
    abort: () => {
      aborted += 1;
    },
  });
  planMode(mock.pi, { readSettings: async () => ({ kind: "missing" }) });
  await mock.events.get("session_start")?.[0]?.({ reason: "startup" }, ctx);
  await mock.commands.get("plan")?.handler("start", ctx);
  const hook = mock.events.get("context_with_system")?.[0];
  assert.ok(hook);
  assert.equal(mock.events.has("context"), false);
  assert.throws(() => hook({ messages: retained }, ctx), /unwritable session/u);
  assert.equal(aborted, 1);
  assert.ok(!mock.entries.some((entry) => entry.customType === CONTEXT_RESTORATION_TYPE));
  await mock.events.get("session_shutdown")?.[0]?.({ reason: "quit" }, ctx);
});

test("an aborted recovery does not consume a restored first-run implementation", async () => {
  const mock = createMockPi({ activeTools: ["read"] });
  const activeImplementation: ActiveImplementationPlan = { ...plan, retention: "clear-after-first-run" };
  const stateEntry = {
    type: "custom",
    customType: "plan-mode-state",
    data: { enabled: false, awaitingAction: false, activeImplementation },
  };
  const normal = createModeContractMessage("normal", 20);
  const branch = [stateEntry, { type: "custom_message", ...normal }];
  const { ctx, statuses } = createMockContext({ sessionManager: { getBranch: () => branch } });
  const append = mock.rawPi.appendEntry;
  let unwritable = true;
  mock.rawPi.appendEntry = (type, data) => {
    if (unwritable && type === CONTEXT_RESTORATION_TYPE) throw new Error("simulation: unwritable session");
    append(type, data);
  };
  planMode(mock.pi, { readSettings: async () => ({ kind: "missing" }) });
  await mock.events.get("session_start")?.[0]?.({ reason: "resume" }, ctx);
  const hook = mock.events.get("context_with_system")?.[0];
  assert.ok(hook);
  assert.throws(() => hook({ messages: [normal, ...retained] }, ctx), /unwritable session/u);
  await mock.events.get("agent_settled")?.[0]?.({}, ctx);
  assert.equal(statuses.get("plan-mode"), "plan implementing");
  unwritable = false;
  const retry = hook({ messages: [normal, ...retained] }, ctx) as { messages: unknown[] };
  assert.deepEqual(retry.messages.at(-1), createImplementationContextMessage(activeImplementation));
  await mock.events.get("agent_settled")?.[0]?.({}, ctx);
  assert.equal(statuses.get("plan-mode"), undefined);
  await mock.events.get("session_shutdown")?.[0]?.({ reason: "quit" }, ctx);
});
