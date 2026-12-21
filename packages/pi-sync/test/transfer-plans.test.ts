import assert from "node:assert/strict";
import { test } from "vitest";
import { planInitialComparison, planInitialSync } from "../src/engine/planning/initial-sync-plan.js";
import { mergeReviewReason, planMerge } from "../src/engine/planning/merge-plan.js";
import { planPull, planPullSource } from "../src/engine/planning/pull-plan.js";
import { planPush, requiresPushBaseline } from "../src/engine/planning/push-plan.js";

const remote = Object.freeze({ id: "remote" });

for (const [label, auto, selectionMatches, snapshot, expected] of [
  ["manual empty remote", false, false, undefined, { kind: "review", reason: "remote-empty" }],
  ["automatic empty remote", true, false, undefined, { kind: "blocked", reason: "remote-selection" }],
  ["automatic missing selection", true, false, remote, { kind: "blocked", reason: "remote-selection" }],
  ["automatic matching selection", true, true, remote, { kind: "inspect", remote }],
  ["manual legacy selection", false, false, remote, { kind: "inspect", remote }],
] as const) {
  test(`Pull source: ${label}`, () => {
    const input = Object.freeze({ auto, selectionMatches, remote: snapshot });
    assert.deepEqual(planPullSource(input), expected);
  });
}

const pull = {
  auto: false,
  directional: false,
  force: false,
  hasBaseline: true,
  localChanged: false,
  remoteChanged: false,
};
const bothChanged = { localChanged: true, remoteChanged: true };
for (const [label, facts, expected] of [
  ["manual unchanged still reviews", {}, { kind: "continue" }],
  ["automatic unchanged stops", { auto: true }, { kind: "unchanged" }],
  ["automatic remote change", { auto: true, remoteChanged: true }, { kind: "continue" }],
  ["divergent changes", bothChanged, { kind: "review", reason: "both-changed" }],
  ["no baseline", { ...bothChanged, hasBaseline: false }, { kind: "continue" }],
  ["forced", { ...bothChanged, force: true }, { kind: "continue" }],
  ["directional conflict check follows", { ...bothChanged, directional: true }, { kind: "continue" }],
] as const) {
  test(`Pull: ${label}`, () => assert.deepEqual(planPull(Object.freeze({ ...pull, ...facts })), expected));
}

for (const [label, auto, explicitPush, agentDirectory, previousScope, expected] of [
  ["manual", false, false, true, true, false],
  ["legacy automatic", true, false, false, false, false],
  ["explicit automatic", true, true, false, false, true],
  ["agent directory", true, false, true, false, true],
  ["previously scoped", true, false, false, true, true],
] as const) {
  test(`Push baseline: ${label}`, () => {
    const input = Object.freeze({ auto, explicitPush, agentDirectory, previousScope });
    assert.equal(requiresPushBaseline(input), expected);
  });
}

const push = { directional: false, explicitPush: false, force: false, remoteChanged: false, hasHead: true };
const compare = { kind: "compare", reason: "remote-or-policy-changed" };
for (const [label, facts, expected] of [
  ["unchanged head", {}, { kind: "continue" }],
  ["new destination", { hasHead: false }, { kind: "continue" }],
  ["removed destination", { remoteChanged: true, hasHead: false }, { kind: "compare", reason: "remote-empty" }],
  ["changed head or policy", { remoteChanged: true }, compare],
  ["explicit automatic compares even unchanged head", { explicitPush: true }, compare],
  ["forced", { force: true, remoteChanged: true }, { kind: "continue" }],
  ["directional conflict check follows", { directional: true, remoteChanged: true }, { kind: "continue" }],
] as const) {
  test(`Push: ${label}`, () => assert.deepEqual(planPush(Object.freeze({ ...push, ...facts })), expected));
}

for (const [label, settingsCompatible, hashesMatch, sessionsCompatible, expected] of [
  ["settings differ", false, false, false, { kind: "review", reason: "first-sync-settings-diverged" }],
  ["sessions differ", true, false, false, { kind: "review", reason: "first-sync-sessions-diverged" }],
  ["all hashes match", true, true, false, { kind: "accept" }],
  ["compatible additions", true, false, true, { kind: "pull" }],
] as const) {
  test(`Initial comparison: ${label}`, () => {
    const input = Object.freeze({ settingsCompatible, hashesMatch, sessionsCompatible });
    assert.deepEqual(planInitialComparison(input), expected);
  });
}

const initial = { localChanged: false, remoteChanged: false, remote, matchingSnapshots: false };
for (const [label, facts, expected] of [
  ["no remote", { remote: undefined }, { kind: "push" }],
  ["local source", { localChanged: true }, { kind: "push" }],
  ["remote source", { remoteChanged: true }, { kind: "pull" }],
  ["different snapshots", bothChanged, { kind: "pull" }],
  ["equivalent snapshots", { ...bothChanged, matchingSnapshots: true }, { kind: "accept", remote }],
  ["unchanged snapshot checks baseline", {}, { kind: "check-baseline", remote }],
] as const) {
  test(`Initial sync: ${label}`, () =>
    assert.deepEqual(planInitialSync(Object.freeze({ ...initial, ...facts })), expected));
}

const merge = { planned: true, hasConflicts: true, partialSync: true, auto: false, selectionCompatible: true };
for (const [label, facts, reason] of [
  ["manual partial progress", {}, undefined],
  ["no conflicts", { auto: true, hasConflicts: false }, undefined],
  ["automatic conflict", { auto: true }, "both-changed"],
  ["partial sync disabled", { partialSync: false }, "both-changed"],
  ["unverified plan", { planned: false, hasConflicts: false }, "both-changed"],
  ["incompatible selection", { planned: false, selectionCompatible: false }, "remote-or-policy-changed"],
] as const) {
  test(`Merge review: ${label}`, () => assert.equal(mergeReviewReason(Object.freeze({ ...merge, ...facts })), reason));
}

const transfer = { publicationChanged: false, localChanged: false, partialSync: false, remoteVersion: 2 };
for (const [label, facts, expected] of [
  ["baseline only", {}, { kind: "accept" }],
  ["apply only", { localChanged: true }, { kind: "transfer", publish: false, apply: true }],
  ["publish only", { publicationChanged: true }, { kind: "transfer", publish: true, apply: false }],
  ["both", { publicationChanged: true, localChanged: true }, { kind: "transfer", publish: true, apply: true }],
  ["partial requires upgrade", { partialSync: true }, { kind: "transfer", publish: true, apply: false }],
  ["partial already current", { partialSync: true, remoteVersion: 3 }, { kind: "accept" }],
] as const) {
  test(`Merge transfer: ${label}`, () =>
    assert.deepEqual(planMerge(Object.freeze({ ...transfer, ...facts })), expected));
}
