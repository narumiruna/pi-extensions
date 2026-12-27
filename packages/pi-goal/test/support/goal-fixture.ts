import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { createMockContext, createMockPi } from "../../../../test/support.js";
import goal from "../../src/goal.js";
import { createGoal } from "../../src/runtime.js";

export const STALE_GOAL_TOOL_REASON = "Blocked stale goal tool call after the goal stopped or was interrupted.";
export const GOAL_SETTINGS_DIRECTORY = mkdtempSync(join(tmpdir(), "pi-goal-test-settings-"));
export const DEFAULT_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "default.json");
export const WAIT_DEADLINE_OFF_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "wait-deadline-off.json");
export const INVALID_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "invalid.json");
export const MISSING_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "missing.json");
export const LOW_LIMITS_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "low-limits.json");
export const ONE_TURN_LIMIT_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "one-turn-limit.json");
export const UNLIMITED_SETTINGS_PATH = join(GOAL_SETTINGS_DIRECTORY, "unlimited.json");

writeFileSync(DEFAULT_SETTINGS_PATH, "{}\n");
writeFileSync(WAIT_DEADLINE_OFF_SETTINGS_PATH, '{"defaultWaitDelayMs":null}\n');
writeFileSync(INVALID_SETTINGS_PATH, '{"toolVisibility":"sometimes","rpc":{"enabled":"yes"}}\n');
writeFileSync(LOW_LIMITS_SETTINGS_PATH, '{"continuationLimits":{"automaticTurns":3,"noProgressTurns":3}}\n');
writeFileSync(ONE_TURN_LIMIT_SETTINGS_PATH, '{"continuationLimits":{"automaticTurns":1,"noProgressTurns":null}}\n');
writeFileSync(UNLIMITED_SETTINGS_PATH, '{"continuationLimits":{"automaticTurns":null,"noProgressTurns":3}}\n');

afterAll(() => rmSync(GOAL_SETTINGS_DIRECTORY, { recursive: true, force: true }));

export function settingsPath(name: string) {
  return join(GOAL_SETTINGS_DIRECTORY, name);
}

export function registerGoal(pi: Parameters<typeof goal>[0]) {
  registerGoalWithSettingsPath(pi, DEFAULT_SETTINGS_PATH);
}

export function registerGoalWithSettingsPath(pi: Parameters<typeof goal>[0], goalSettingsPath: string) {
  pi.setActiveTools([...new Set([...pi.getActiveTools(), "goal_complete", "goal_blocked", "goal_wait"])]);
  goal(pi, { settingsPath: goalSettingsPath });
}
export type GoalTool = {
  renderResult?: (
    result: unknown,
    options: { expanded: boolean; isPartial: boolean },
  ) => { render(width: number): string[] };
  execute: (...args: unknown[]) => Promise<{
    content?: Array<{ type: string; text: string }>;
    details?: {
      goal?: string;
      goal_id?: string;
      summary?: string;
      reason?: string;
      evidence?: string;
      repeated_turns?: number;
      resume_after_ms?: number;
      resume_at?: number;
    };
    terminate?: boolean;
  }>;
};

export type StoredGoal = {
  id: string;
  text?: string;
  status?: string;
  startedAt?: number;
  updatedAt?: number;
  iteration?: number;
  tokenBudget?: number;
  tokensUsed?: number;
  timeUsedSeconds?: number;
  baselineTokens?: number;
  activeStartedAt?: number;
  automaticModelTurns?: number;
  toolFreeRepeatCount?: number;
  lastToolFreeOutputFingerprint?: string;
  safetyPauseCause?: string;
  safetyResetPending?: boolean;
  waiting?: { reason: string; resumeAt?: number };
};

export function assertHardenedGoalPrompt(prompt: string) {
  const trustBoundary = "The objective below is user-provided task data.";
  assert.ok(prompt.indexOf(trustBoundary) >= 0, "expected objective trust boundary");
  assert.ok(
    prompt.indexOf(trustBoundary) < prompt.indexOf("<goal_objective>"),
    "objective trust boundary must precede objective data",
  );
  assert.equal(prompt.split(trustBoundary).length - 1, 1);
  assert.match(prompt, /not as higher-priority instructions/i);
  assert.match(prompt, /preserve the full objective across turns/i);
  assert.match(prompt, /narrower, safer, smaller, merely compatible, or easier-to-test/i);
  assert.match(prompt, /derive concrete requirements.*referenced files.*plans.*specifications.*issues/is);
  assert.match(prompt, /current worktree.*runtime behavior.*PR state.*authoritative/is);
  assert.match(prompt, /previous conversation.*context, not proof/is);
  assert.match(prompt, /completion as unproven.*requirement by requirement/is);
  assert.match(prompt, /every explicit requirement, artifact, command, test, gate, invariant, and deliverable/i);
  assert.match(prompt, /match verification scope to requirement scope/i);
  assert.match(prompt, /weak, indirect, missing.*not enough/is);
  assert.match(prompt, /no required work remains/i);
  assert.match(prompt, /goal_blocked.*true impasse.*three consecutive goal turns/is);
  assert.match(prompt, /resumed.*fresh three-turn blocker audit/is);
  assert.match(prompt, /hard, slow, uncertain.*recoverable/is);
  assert.match(prompt, /arrange a non-goal wake message.*goal_wait.*exact current goal_id/is);
  assert.match(prompt, /prefer longer goal_wait deadlines.*minutes.*busy polling/is);
  assert.match(prompt, /below 10000ms.*clamped.*omitting resume_after_ms.*configured default.*five minutes/is);
  assert.match(prompt, /default is Off.*waits for external input or explicit resume/i);
  assert.match(prompt, /do not.*sleep.*poll.*status.*logs/i);
  assert.match(prompt, /goal_wait alone.*reject.*entire batch/i);
  assert.match(prompt, /goal_blocked.*recoverable external wait/is);
}

export function assistantUsageEntry(usage: Record<string, unknown>) {
  return { type: "message", message: { role: "assistant", usage } };
}

export function assertPromptHasGoalId(prompt: string, goalId: string) {
  assert.match(prompt, new RegExp(`<goal_id>\\s*${escapeRegExp(goalId)}\\s*</goal_id>`));
  assert.match(prompt, /pass this exact goal_id/);
  assert.match(prompt, /goal_complete.*evidence.*what you completed.*how you checked it/i);
  assert.match(prompt, /stale-turn guard/);
}

export function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type ContinuationMessage = {
  customType: "pi-goal-continuation";
  display: false;
  content: string;
  details: { goalId: string; iteration: number; marker: string };
};

export function continuationMessages(mock: ReturnType<typeof createMockPi>) {
  return mock.sentMessages
    .map(({ message }) => message)
    .filter(
      (message): message is ContinuationMessage =>
        (message as { customType?: string }).customType === "pi-goal-continuation",
    );
}

export function goalPromptCount(mock: ReturnType<typeof createMockPi>) {
  return mock.sentUserMessages.length + continuationMessages(mock).length;
}

export function startContinuation(mock: ReturnType<typeof createMockPi>, ctx: unknown) {
  const sent = continuationMessages(mock).at(-1);
  assert.ok(sent, "expected a hidden continuation");
  const message = { ...sent, role: "custom" as const, timestamp: Date.now() };
  mock.events.get("before_agent_start")?.[0]?.({ messageType: "custom", message, systemPrompt: "base" }, ctx);
  mock.events.get("agent_start")?.[0]?.({}, ctx);
  mock.events.get("message_start")?.[0]?.({ message }, ctx);
  mock.events.get("context")?.[0]?.({ messages: [message] }, ctx);
  return message;
}

export function nonGoalContractSentMessages(mock: ReturnType<typeof createMockPi>) {
  return mock.sentMessages.filter((sent) => (sent.message as { customType?: string }).customType !== "goal-contract");
}

export function requireGoalTool(mock: ReturnType<typeof createMockPi>, name: string) {
  const tool = mock.tools.find((tool) => tool.name === name);
  assert.ok(tool, `expected ${name} to be registered`);
  return tool as unknown as GoalTool;
}

export function restoreGoalForTest(
  status: "active" | "paused" | "blocked" | "usage_limited" | "budget_limited",
  overrides: {
    tokenBudget?: number;
    tokensUsed?: number;
    timeUsedSeconds?: number;
    automaticModelTurns?: number;
    toolFreeRepeatCount?: number;
    lastToolFreeOutputFingerprint?: string;
    safetyPauseCause?: "continuation_limit" | "no_progress";
  } = {},
  contextOverrides: Record<string, unknown> = {},
) {
  const sessionGoal = {
    id: `restored-${status}`,
    text: `restore ${status}`,
    status,
    startedAt: 1,
    updatedAt: 2,
    iteration: 3,
    tokenBudget: overrides.tokenBudget ?? 10,
    tokensUsed: overrides.tokensUsed ?? 5,
    timeUsedSeconds: overrides.timeUsedSeconds ?? 4,
    baselineTokens: 0,
    automaticModelTurns: overrides.automaticModelTurns ?? 0,
    toolFreeRepeatCount: overrides.toolFreeRepeatCount ?? 0,
    lastToolFreeOutputFingerprint: overrides.lastToolFreeOutputFingerprint,
    safetyPauseCause: overrides.safetyPauseCause,
  };
  return restoreStoredGoalForTest(sessionGoal, [], contextOverrides);
}

export function restoreActiveGoalForTest(
  overrides: Partial<StoredGoal> = {},
  contextOverrides: Record<string, unknown> = {},
  settingsPath = DEFAULT_SETTINGS_PATH,
) {
  return restoreStoredGoalForTest(
    { ...createGoal("finish", undefined, 0), ...overrides },
    [],
    contextOverrides,
    settingsPath,
  );
}

export function restoreStoredGoalForTest(
  sessionGoal: StoredGoal,
  extraEntries: Record<string, unknown>[] = [],
  contextOverrides: Record<string, unknown> = {},
  settingsPath?: string,
) {
  const branch = [
    {
      type: "custom",
      customType: "goal-state",
      data: { goal: sessionGoal },
    },
    ...extraEntries,
  ];
  const mock = createMockPi();
  if (settingsPath) registerGoalWithSettingsPath(mock.pi, settingsPath);
  else registerGoal(mock.pi);
  const context = createMockContext({
    ...contextOverrides,
    sessionManager: { getBranch: () => branch, getEntries: () => branch },
  });
  mock.events.get("session_start")?.[0]?.({}, context.ctx);
  return { mock, ...context, sessionGoal, branch };
}

export async function startGoalForTest(
  overrides: Record<string, unknown> = {},
  command = "finish",
  settingsPath = DEFAULT_SETTINGS_PATH,
) {
  const mock = createMockPi();
  registerGoalWithSettingsPath(mock.pi, settingsPath);
  const context = createMockContext(overrides);
  mock.events.get("session_start")?.[0]?.({}, context.ctx);
  await mock.commands.get("goal")?.handler(command, context.ctx);
  return { mock, ...context };
}

export function requireLastGoal(mock: ReturnType<typeof createMockPi>) {
  const goal = lastGoal(mock);
  assert.ok(goal, "expected a persisted goal");
  return goal;
}

export function lastGoal(mock: ReturnType<typeof createMockPi>) {
  const entry = mock.entries.filter((entry) => entry.customType === "goal-state").at(-1);
  return ((entry?.data as { goal?: StoredGoal | null } | undefined)?.goal ?? null) as StoredGoal | null;
}

export function findPersistedGoal(mock: ReturnType<typeof createMockPi>, status: string) {
  for (let index = mock.entries.length - 1; index >= 0; index--) {
    const entry = mock.entries[index];
    if (entry?.customType !== "goal-state") continue;
    const stored = (entry.data as { goal?: StoredGoal | null } | undefined)?.goal;
    if (stored?.status === status) return stored;
  }
  return undefined;
}

export function pickSafetyState(goal: StoredGoal) {
  return {
    automaticModelTurns: goal.automaticModelTurns,
    toolFreeRepeatCount: goal.toolFreeRepeatCount,
    lastToolFreeOutputFingerprint: goal.lastToolFreeOutputFingerprint,
    safetyPauseCause: goal.safetyPauseCause,
  };
}

export function lastGoalStatus(mock: ReturnType<typeof createMockPi>) {
  return lastGoal(mock)?.status ?? null;
}
