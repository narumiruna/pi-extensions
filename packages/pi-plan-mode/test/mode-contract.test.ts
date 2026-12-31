import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { restoreModeContext } from "../src/context-restoration.js";
import {
  createModeContractMessage,
  latestModeContract,
  MODE_CONTRACT_MESSAGE_TYPE,
  modeContractContent,
  modeContractFromMessage,
  type PlanModeContract,
} from "../src/mode-contract.js";

const user = (content: string) => ({ role: "user", content });
const reconcileModeContract = (messages: unknown[], mode: PlanModeContract) =>
  restoreModeContext(messages, [], mode, undefined, () => {});

test("mode contracts are bounded, hidden, model-visible, and versioned", () => {
  for (const mode of ["plan", "normal"] as const) {
    const message = createModeContractMessage(mode, 42);
    assert.equal(message.role, "custom");
    assert.equal(message.customType, MODE_CONTRACT_MESSAGE_TYPE);
    assert.equal(message.display, false);
    assert.deepEqual(message.details, { version: 1, mode });
    assert.equal(message.timestamp, 42);
    assert.equal(message.content, modeContractContent(mode));
    assert.ok(message.content.length < 20_000);
    assert.match(message.content, /PI PLAN MODE CONTRACT v1/u);
  }
});

test("reconciliation leaves an effective retained contract byte-for-byte unchanged", () => {
  const messages = [user("A"), createModeContractMessage("plan", 10), user("B")];
  assert.equal(reconcileModeContract(messages, "plan"), messages);
  assert.deepEqual(latestModeContract(messages), { index: 1, mode: "plan" });
});

test.each(["legacy-plan-contract.txt", "pre-template-plan-contract.txt", "pre-tool-question-plan-contract.txt"])(
  "the exact historical contract %s preserves the retained request prefix",
  (fixture) => {
    const legacy = {
      ...createModeContractMessage("plan", 10),
      content: readFileSync(new URL(`./fixtures/${fixture}`, import.meta.url), "utf8").replace(/\r\n/g, "\n"),
    };
    const messages = [
      createModeContractMessage("normal", 1),
      user("Earlier context"),
      legacy,
      user("Continue planning"),
    ];
    assert.deepEqual(latestModeContract(messages), { index: 2, mode: "plan" });
    assert.equal(reconcileModeContract(messages, "plan"), messages);
    const next = [...messages, user("Another turn")];
    assert.equal(reconcileModeContract(next, "plan"), next);
    assert.deepEqual(next.slice(0, messages.length), messages);
    assert.notEqual(legacy.content, modeContractContent("plan"));
    assert.equal(modeContractFromMessage({ ...legacy, content: `${legacy.content}\nChanged instructions` }), undefined);
  },
);

test("reconciliation appends one deterministic fallback after all retained messages", () => {
  const messages = [
    { role: "system", content: "Current instructions", timestamp: 0 },
    { role: "compactionSummary", summary: "Earlier planning" },
    user("retained tail"),
  ];
  const once = reconcileModeContract(messages, "plan");
  assert.equal(once[0], messages[0]);
  assert.deepEqual(once.slice(0, messages.length), messages);
  assert.equal(latestModeContract(once)?.index, 3);
  assert.equal((once[3] as { timestamp?: number }).timestamp, 0);
  assert.deepEqual(reconcileModeContract(once, "plan"), once);
});

test("reconciliation overrides stale, opposite, and legacy artifacts at a stable boundary", () => {
  const stale = {
    role: "custom",
    customType: MODE_CONTRACT_MESSAGE_TYPE,
    content: "[PI PLAN MODE CONTRACT v0: PLAN] stale",
    display: false,
  };
  const legacy = {
    role: "custom",
    customType: "plan-mode-context",
    content: "legacy repeated context",
    display: false,
  };
  const opposite = createModeContractMessage("plan", 10);
  const tail = user("Implement the plan.");
  const reconciled = reconcileModeContract([legacy, stale, opposite, tail], "normal");

  assert.deepEqual(latestModeContract(reconciled), { index: 4, mode: "normal" });
  assert.equal(reconciled[0], legacy);
  assert.equal(reconciled[1], stale);
  assert.equal(reconciled[2], opposite);
  assert.equal(reconciled[3], tail);
  assert.deepEqual(reconcileModeContract(reconciled, "normal"), reconciled);
});
