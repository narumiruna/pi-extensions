import assert from "node:assert/strict";
import { test } from "vitest";
import {
  CONTEXT_BOUNDARY_TYPE,
  createContextBoundary,
  createTranscriptBoundaryLocator,
  planContextEvent,
} from "../src/context-boundary.js";
import { DRAFT_CONTRACT_TYPE, reconcileDraftContract } from "../src/draft-contract.js";
import { createInteractionContractMessage } from "../src/interaction-contract.js";
import { createInteractionCoordinator } from "../src/interaction-coordinator.js";
import { createModeContractMessage } from "../src/mode-contract.js";
import { type PlanModeState, restorePlanModeState } from "../src/state.js";
import { createMockContext, createMockPi } from "./support.js";

const system = (content: string) => ({ role: "system", content });
const user = (content: string) => ({ role: "user", content });
const entry = (customType: string, data: unknown) => ({ type: "custom", customType, data });

const versions = [
  ["0.80.6", "context"],
  ["0.86.99", "context"],
  ["0.87.0-rc.1", "context"],
  ["0.87.0", "context_with_system"],
  ["0.87.0+build.2", "context_with_system"],
  ["0.87.1", "context_with_system"],
  ["0.88.0", "context_with_system"],
  ["1.6.1", "context_with_system"],
  ["unknown", "context"],
] as const;

test.each(versions)("Pi %s selects %s", (version, event) => assert.equal(planContextEvent(version), event));

test("an ambiguous legacy boundary pins once after existing system messages, not after a later update", () => {
  const past = user("A");
  const head = system("Leading instructions");
  const patch = system("Already present when upgraded");
  const nextPatch = system("Only recorded after the first full-context request");
  const legacy = createContextBoundary([past]);
  const branch: unknown[] = [];
  const persist = (data: unknown) => branch.push(entry(CONTEXT_BOUNDARY_TYPE, data));
  assert.equal(createTranscriptBoundaryLocator(branch, persist)([head, past, patch], legacy), 3);
  const reopened = createTranscriptBoundaryLocator(structuredClone(branch), persist);
  assert.equal(reopened([head, past, patch, nextPatch, user("B")], legacy), 3);
  assert.equal(branch.length, 1);
  assert.equal(reopened([head, user("different branch"), patch], legacy), undefined);
  assert.equal(branch.length, 1);
});

test("an upgrade pins even if the first full transcript happens to have no system message", () => {
  const prior = user("A");
  const legacy = createContextBoundary([prior]);
  const branch: unknown[] = [];
  const persist = (data: unknown) => branch.push(entry(CONTEXT_BOUNDARY_TYPE, data));
  assert.equal(createTranscriptBoundaryLocator(branch, persist)([prior], legacy), 1);
  assert.equal(createTranscriptBoundaryLocator(branch, persist)([prior, system("Later update")], legacy), 1);
  assert.equal(branch.length, 1);
});

const variants = ["discussion", "legacy", "questions", "text"] as const;

test.each(variants)("legacy boundaries keep the %s interaction and draft in order on modern Pi", (variant) => {
  const previous = user("Plan the task");
  const initialPlan = createModeContractMessage("plan", 0);
  const before = [initialPlan, previous];
  const interaction = createInteractionContractMessage(variant, 0);
  const anchoredInteraction = {
    ...interaction,
    details: { ...interaction.details, contextBoundary: createContextBoundary(before) },
  };
  const priorDraft = entry(DRAFT_CONTRACT_TYPE, {
    version: 1,
    authorization: { kind: "read-only" },
    boundary: createContextBoundary([...before, anchoredInteraction]),
  });
  const stateType = "plan-mode-state";
  const branch = [
    entry(stateType, {
      enabled: true,
      awaitingAction: false,
      interactionMode: interaction.details.mode,
      interactionRestorations: [{ ...interaction.details, boundary: createContextBoundary(before) }],
    }),
    priorDraft,
  ];
  let state: PlanModeState = restorePlanModeState(branch, stateType);
  const needsText = variant === "legacy" || variant === "questions";
  const mock = createMockPi();
  const coordinator = createInteractionCoordinator(mock.pi, {
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    persistState: () => assert.ok(needsText),
    captureCurrent: () => () => true,
    clearReadyIntent: () => {},
    resetFinalization: () => {},
    updateUi: () => {},
  });
  const { ctx } = createMockContext({ mode: "print", hasUI: false });
  const lead = system("Keep this at the start");
  const patch = system("Keep this in the middle");
  const tail = user("Continue");
  const locate = createTranscriptBoundaryLocator(branch, (data) => branch.push(entry(CONTEXT_BOUNDARY_TYPE, data)));
  const messages = coordinator.transformContext([lead, ...before, patch, tail], ctx, locate, true);
  const output = reconcileDraftContract(
    messages,
    branch,
    { kind: "read-only" },
    () => assert.fail("must not recreate the existing draft contract"),
    locate,
    true,
  );
  assert.deepEqual(output.slice(0, 5), [lead, ...before, patch, anchoredInteraction]);
  assert.equal((output[5] as { customType?: string }).customType, DRAFT_CONTRACT_TYPE);
  assert.equal(output[6], tail);
  const text = createInteractionContractMessage("text", 0);
  const contextBoundary = createContextBoundary([lead, ...before, patch, anchoredInteraction, tail], true);
  const next = { ...text, details: { ...text.details, contextBoundary } };
  assert.deepEqual(output.slice(7), needsText ? [next] : []);
  assert.deepEqual(coordinator.transformContext([lead, ...before, patch, tail], ctx, locate, true), messages);
  assert.equal(mock.sentMessages.length, needsText ? 1 : 0);
  assert.equal(branch.filter((e) => e.customType === CONTEXT_BOUNDARY_TYPE).length, 2);
});
