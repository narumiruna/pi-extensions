import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { isNonNegativeFiniteNumber, nonNegativeFiniteNumber, normalizeTokenBudget } from "./accounting.js";
import type { GoalStatus } from "./prompts.js";
import { type GoalWait, normalizeGoalWait } from "./wait.js";

const GOAL_STATE_ENTRY_TYPE = "goal-state";
const LEGACY_GOALS_STATE_ENTRY_TYPE = "goals-state";
const OBJECTIVE_LOOKUP_LIMIT = 64;
const STATE_FILE = join(getAgentDir(), "pi-goal-state.json");

export type SafetyPauseCause = "continuation_limit" | "no_progress";

export interface ActiveGoal {
  id: string;
  text: string;
  status: GoalStatus;
  startedAt: number;
  updatedAt: number;
  iteration: number;
  tokenBudget?: number;
  tokensUsed: number;
  timeUsedSeconds: number;
  baselineTokens: number;
  activeStartedAt?: number;
  automaticModelTurns: number;
  toolFreeRepeatCount: number;
  lastToolFreeOutputFingerprint?: string;
  safetyPauseCause?: SafetyPauseCause;
  safetyResetPending?: boolean;
  waiting?: GoalWait;
}

export interface GoalStateEntryData {
  goal: ActiveGoal | null;
}

interface CompactGoalStateEntryData {
  goal: Omit<ActiveGoal, "text">;
  objectiveEntryId: string;
}

export interface LoadedGoalState {
  goal: ActiveGoal | undefined;
}

interface SessionEntry {
  id?: string;
  parentId?: string | null;
  type?: string;
  customType?: string;
  data?: unknown;
}

interface CheckpointHistory {
  getLeafEntry(): SessionEntry | undefined;
  getEntry(id: string): SessionEntry | undefined;
}

interface SessionContext {
  sessionManager?: {
    getBranch?: () => SessionEntry[];
    getEntries?: () => SessionEntry[];
  };
}

export function serializeGoalState(goal: ActiveGoal | undefined): GoalStateEntryData {
  // Pi retains custom-entry data by reference, so detach the full append-time snapshot.
  return { goal: goal ? structuredClone(goal) : null };
}

export function serializeBoundedGoalState(
  goal: ActiveGoal | undefined,
  history?: Partial<CheckpointHistory>,
): GoalStateEntryData | CompactGoalStateEntryData {
  const full = serializeGoalState(goal);
  if (
    !full.goal ||
    full.goal.status === "complete" ||
    !canWalkHistory(history) ||
    !isStoredGoal(full.goal) ||
    !hasPersistableNumbers(full.goal)
  ) {
    return full;
  }
  const objectiveEntryId = findObjectiveEntryId(full.goal, history);
  if (!objectiveEntryId) return full;
  const { text: _text, ...accounting } = full.goal;
  const compact = { goal: accounting, objectiveEntryId };
  return Buffer.byteLength(JSON.stringify(compact)) < Buffer.byteLength(JSON.stringify(full)) ? compact : full;
}

function canWalkHistory(history: Partial<CheckpointHistory> | undefined): history is CheckpointHistory {
  return typeof history?.getLeafEntry === "function" && typeof history.getEntry === "function";
}

function findObjectiveEntryId(goal: ActiveGoal, history: CheckpointHistory): string | undefined {
  let entry = history.getLeafEntry();
  let sourceId: string | undefined;
  const seen = new Set<string>();
  for (let inspected = 1; entry; inspected += 1) {
    const { id, parentId } = entry;
    if (typeof id !== "string" || !id || seen.has(id)) return undefined;
    seen.add(id);
    if (parentId && seen.has(parentId)) return undefined;
    if (isCanonicalEntry(entry)) {
      const checkpoint = readCheckpoint(entry.data);
      if (!checkpoint || !hasPersistableNumbers(checkpoint.goal)) return undefined;
      if (sourceId === undefined || id === sourceId) {
        const full = fullCheckpointGoal(checkpoint.goal);
        if (full) return full.id === goal.id && full.text === goal.text ? id : undefined;
      }
      const link = compactCheckpoint(checkpoint);
      if (!link || link.goal.id !== goal.id || (sourceId !== undefined && link.objectiveEntryId !== sourceId)) {
        return undefined;
      }
      sourceId = link.objectiveEntryId;
      if (seen.has(sourceId)) return undefined;
    } else if (id === sourceId) {
      return undefined;
    }
    if (inspected === OBJECTIVE_LOOKUP_LIMIT || typeof parentId !== "string" || !parentId) return undefined;
    entry = history.getEntry(parentId);
    if (entry?.id !== parentId) return undefined;
  }
  return undefined;
}

function hasPersistableNumbers(goal: unknown): boolean {
  return (
    isRecord(goal) &&
    [goal.startedAt, goal.updatedAt, goal.iteration, goal.tokensUsed, goal.timeUsedSeconds, goal.baselineTokens].every(
      Number.isFinite,
    ) &&
    (goal.activeStartedAt === undefined || Number.isFinite(goal.activeStartedAt))
  );
}

export function loadGoalStateFromSession(ctx: SessionContext): LoadedGoalState {
  const manager = ctx.sessionManager;
  const branch = manager?.getBranch?.();
  const entries = branch ?? manager?.getEntries?.() ?? [];
  const canonicalEntry = entries.findLast(isCanonicalEntry);
  if (canonicalEntry) {
    const leaf = branch?.at(-1) ?? canonicalEntry;
    const data = resolveCheckpointObjective(canonicalEntry.data, leaf.id, () =>
      branch ? (manager?.getEntries?.() ?? branch) : entries,
    );
    const goal = fullCheckpointGoal(readCheckpoint(data)?.goal);
    return { goal: goal && normalizeLoadedGoal(goal) };
  }

  const legacyEntry = entries.findLast(
    (entry) => entry.type === "custom" && entry.customType === LEGACY_GOALS_STATE_ENTRY_TYPE,
  );
  return { goal: loadLegacyGoal(legacyEntry?.data) };
}

function isCanonicalEntry(entry: SessionEntry): boolean {
  return entry.type === "custom" && entry.customType === GOAL_STATE_ENTRY_TYPE;
}

function resolveCheckpointObjective(
  data: unknown,
  leafId: string | undefined,
  getRawEntries: () => readonly SessionEntry[],
): unknown {
  if (!isRecord(data) || !Object.hasOwn(data, "objectiveEntryId")) return data;
  if (isRecord(data.goal) && Object.hasOwn(data.goal, "text")) return data;
  const checkpoint = compactCheckpoint(readCheckpoint(data));
  if (!checkpoint || !leafId) return undefined;
  const text = referencedObjective(getRawEntries(), leafId, checkpoint.objectiveEntryId, checkpoint.goal.id);
  return text === undefined ? undefined : { ...data, goal: { ...checkpoint.goal, text } };
}

function isUnqueuedState(data: unknown): data is Record<string, unknown> {
  return (
    isRecord(data) &&
    !Object.hasOwn(data, "queue") &&
    !Object.hasOwn(data, "pendingAction") &&
    !Object.hasOwn(data, "pendingUnshift")
  );
}

function readCheckpoint(data: unknown) {
  if (!isUnqueuedState(data) || Object.hasOwn(data, "goals")) return undefined;
  const goal = data.goal;
  if (!isRecord(goal) || goal.status === "complete") return undefined;
  return { goal, objectiveEntryId: data.objectiveEntryId };
}

function fullCheckpointGoal(goal: Record<string, unknown> | undefined) {
  return goal && Object.hasOwn(goal, "text") && isStoredGoal(goal) ? goal : undefined;
}

function compactCheckpoint(checkpoint: ReturnType<typeof readCheckpoint>) {
  if (!checkpoint) return undefined;
  const { goal, objectiveEntryId } = checkpoint;
  if (typeof objectiveEntryId !== "string" || !objectiveEntryId) return undefined;
  if (Object.hasOwn(goal, "text") || !hasStoredGoalFields(goal)) return undefined;
  return { goal, objectiveEntryId };
}

function referencedObjective(
  entries: readonly SessionEntry[],
  leafId: string,
  sourceId: string,
  goalId: string,
): string | undefined {
  const indexById = new Map<string, number | null>();
  for (const [index, entry] of entries.entries()) {
    if (entry.id) indexById.set(entry.id, indexById.has(entry.id) ? null : index);
  }
  let text: string | undefined;
  for (let index = indexById.get(leafId); typeof index === "number"; ) {
    const entry = entries[index];
    if (!entry) return undefined;
    if (text === undefined) {
      if (entry.id === sourceId) {
        if (!isCanonicalEntry(entry)) return undefined;
        const source = fullCheckpointGoal(readCheckpoint(entry.data)?.goal);
        if (source?.id !== goalId) return undefined;
        text = source.text;
      } else if (isCanonicalEntry(entry)) {
        const checkpoint = compactCheckpoint(readCheckpoint(entry.data));
        if (checkpoint?.objectiveEntryId !== sourceId || checkpoint.goal.id !== goalId) return undefined;
      }
    }
    const parent = entry.parentId ? indexById.get(entry.parentId) : undefined;
    if (typeof parent === "number" && parent >= index) return undefined;
    index = parent;
  }
  return text;
}

function loadLegacyGoal(data: unknown): ActiveGoal | undefined {
  if (!isUnqueuedState(data)) return undefined;
  const plural = Object.hasOwn(data, "goals");
  if (plural && Object.hasOwn(data, "goal")) return undefined;
  const goals = plural ? data.goals : [data.goal];
  if (!Array.isArray(goals) || !goals.every(isStoredGoal)) return undefined;
  const unfinished = goals.filter((goal) => goal.status !== "complete");
  return unfinished.length === 1 ? normalizeLoadedGoal(unfinished[0]) : undefined;
}

function validObjective(value: unknown): value is string {
  return typeof value === "string" && Boolean(value.trim()) && value.length <= 4_000;
}

export function normalizeLoadedGoal(goal: ActiveGoal): ActiveGoal {
  const now = Date.now();
  const waiting = goal.status === "active" ? normalizeGoalWait(goal.waiting) : undefined;
  return {
    ...goal,
    startedAt: isNonNegativeFiniteNumber(goal.startedAt) ? goal.startedAt : now,
    updatedAt: isNonNegativeFiniteNumber(goal.updatedAt) ? goal.updatedAt : now,
    iteration: Math.max(0, Math.floor(nonNegativeFiniteNumber(goal.iteration))),
    tokenBudget: normalizeTokenBudget(goal.tokenBudget),
    tokensUsed: nonNegativeFiniteNumber(goal.tokensUsed),
    timeUsedSeconds: nonNegativeFiniteNumber(goal.timeUsedSeconds),
    baselineTokens: nonNegativeFiniteNumber(goal.baselineTokens),
    activeStartedAt: goal.status === "active" && !waiting ? now : undefined,
    automaticModelTurns: normalizeSafetyCounter(goal.automaticModelTurns),
    toolFreeRepeatCount: normalizeSafetyCounter(goal.toolFreeRepeatCount),
    lastToolFreeOutputFingerprint: normalizeOutputFingerprint(goal.lastToolFreeOutputFingerprint),
    safetyPauseCause: normalizeSafetyPauseCause(goal.safetyPauseCause),
    safetyResetPending: goal.safetyResetPending === true ? true : undefined,
    waiting,
  };
}

function normalizeSafetyCounter(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeOutputFingerprint(value: unknown) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value) ? value : undefined;
}

function normalizeSafetyPauseCause(value: unknown): SafetyPauseCause | undefined {
  return value === "continuation_limit" || value === "no_progress" ? value : undefined;
}

export function clearLegacyPersistedGoal(cwd: string) {
  if (!existsSync(STATE_FILE)) return;
  const goals = readState();
  delete goals[cwd];
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, `${JSON.stringify(goals, null, 2)}\n`);
}

function readState(): Record<string, unknown> {
  if (!existsSync(STATE_FILE)) return {};
  try {
    const parsed = JSON.parse(readFileSync(STATE_FILE, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function isStoredGoal(value: unknown): value is ActiveGoal {
  return isRecord(value) && validObjective(value.text) && hasStoredGoalFields(value);
}

function hasStoredGoalFields(value: Record<string, unknown>): value is Record<string, unknown> & { id: string } {
  return (
    typeof value.id === "string" &&
    Boolean(value.id) &&
    value.id === value.id.trim() &&
    typeof value.status === "string" &&
    ["active", "paused", "blocked", "usage_limited", "budget_limited", "complete"].includes(value.status) &&
    typeof value.startedAt === "number" &&
    typeof value.updatedAt === "number" &&
    typeof value.iteration === "number" &&
    typeof value.tokensUsed === "number" &&
    typeof value.timeUsedSeconds === "number" &&
    typeof value.baselineTokens === "number" &&
    (value.activeStartedAt === undefined || typeof value.activeStartedAt === "number") &&
    (value.safetyResetPending === undefined || typeof value.safetyResetPending === "boolean")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
