import { join } from "node:path";
import { type ExtensionCommandContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { RunEditorResult } from "@narumitw/pi-tui-kit";
import { notifyTerminal, safeTerminalText } from "./errors.js";
import { captureMenuOwnership, type GoalRuntime } from "./runtime.js";
import {
  DEFAULT_GOAL_SETTINGS,
  GOAL_SETTINGS_FILE,
  type GoalSettings,
  isDefaultWaitDelay,
  saveGoalSettings,
} from "./settings.js";
import { MAX_GOAL_WAIT_DELAY_MS, MIN_GOAL_WAIT_DELAY_MS } from "./wait.js";

interface GoalSettingsUiOptions {
  settingsPath?: string;
  initialScreen?: "settings" | "automatic";
  getExternalEditorCommand?: () => string | undefined;
  save?: (settings: GoalSettings, settingsPath: string) => void;
}

interface GoalSettingsApplyOptions {
  save?: (settings: GoalSettings) => void;
  applyToActiveGoal?: boolean;
}

type LimitField = "automaticTurns" | "noProgressTurns";
type LimitSelection = "unlimited" | "default" | "custom" | "off";
export async function showGoalSettings(
  runtime: GoalRuntime,
  ctx: ExtensionCommandContext,
  options: GoalSettingsUiOptions = {},
) {
  const settingsPath = options.settingsPath ?? join(getAgentDir(), GOAL_SETTINGS_FILE);
  if (ctx.mode !== "tui") {
    notifyTerminal(ctx.ui, `Edit pi-goal settings manually: ${safeTerminalText(settingsPath)}`, "info");
    return;
  }
  const isMenuCurrent = captureMenuOwnership(runtime, ctx);
  const previewGoalIds = new Map<LimitField, string | null>();
  if (options.initialScreen === "automatic") previewGoalIds.set("automaticTurns", runtime.activeGoal?.id ?? null);
  const { defineMenu, runMenu, runEditor } = await import("@narumitw/pi-tui-kit");
  if (!isMenuCurrent()) return;
  const invalid = runtime.settingsLoadIssue?.kind === "invalid";
  const summaryTemplate = () =>
    safeTerminalText(runtime.settings.completionSummary.template ?? "Default").replaceAll("\n", " ");

  let retired = false;
  function retireMenu() {
    retired = true;
    return { kind: "close" as const };
  }

  async function applyLimitChoice(field: LimitField, itemId: string, signal: AbortSignal) {
    const activeGoalId = previewGoalIds.get(field);
    const isCurrent = () => !signal.aborted && isMenuCurrent();
    const sameGoal = () => (runtime.activeGoal?.id ?? null) === activeGoalId;
    if (!isCurrent() || !isLimitSelection(itemId)) return { kind: "rejected" as const };
    if (!sameGoal()) {
      notifyTerminal(
        ctx.ui,
        "The active goal changed while the safety setting was open. No settings were changed.",
        "warning",
      );
      return retireMenu();
    }
    const previous = runtime.settings.continuationLimits[field];
    const ownsDraft = () => isCurrent() && sameGoal();
    const limit = await resolveLimitSelection(field, itemId, previous, ctx, ownsDraft, () =>
      runEditor(ctx, {
        title: `Automatic-work response limit (whole number greater than 0) · Default: ${DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns}`,
        prefill: String(previous ?? DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns),
        externalEditorCommand: options.getExternalEditorCommand?.(),
        handoff: runtime.editorHandoff,
        signal,
        isCurrent: ownsDraft,
      }),
    );
    if (!isCurrent()) return retireMenu();
    if (!sameGoal()) {
      notifyTerminal(
        ctx.ui,
        "The active goal changed while editing the safety setting. No settings were changed.",
        "warning",
      );
      return retireMenu();
    }
    if (limit === "stale") return retireMenu();
    if (limit === undefined || limit === previous) return { kind: "back" as const };
    const confirmed = await confirmLowerActiveLimit(runtime, ctx, field, limit, signal);
    if (!isCurrent()) return retireMenu();
    if (!confirmed) return { kind: "rejected" as const };
    if (!sameGoal()) {
      notifyTerminal(
        ctx.ui,
        "The active goal changed while confirming the limit. No settings were changed.",
        "warning",
      );
      return retireMenu();
    }
    try {
      applyGoalSettings(runtime, withLimit(runtime.settings, field, limit), ctx, {
        save: (settings) => (options.save ?? saveGoalSettings)(settings, settingsPath),
      });
      if (!isCurrent() || !sameGoal()) return retireMenu();
      notifyTerminal(ctx.ui, formatLimitSuccess(field, limit), "info");
      return { kind: "back" as const };
    } catch (error) {
      if (!isCurrent() || !sameGoal()) return retireMenu();
      notifySettingsFailure(ctx, settingsPath, error);
      return { kind: "rejected" as const };
    }
  }

  function saveCompletionSummary(completionSummary: GoalSettings["completionSummary"], message: string) {
    try {
      applyGoalSettings(runtime, { ...runtime.settings, completionSummary }, ctx, {
        save: (settings) => (options.save ?? saveGoalSettings)(settings, settingsPath),
        applyToActiveGoal: false,
      });
      notifyTerminal(ctx.ui, message, "info");
      return true;
    } catch (error) {
      notifySettingsFailure(ctx, settingsPath, error);
      return false;
    }
  }

  type Screen = "settings" | "automatic" | "no-progress" | "wait-deadline" | "summary-template" | "invalid";
  type Action =
    | "open-automatic"
    | "open-no-progress"
    | "open-wait-deadline"
    | "choose-automatic"
    | "choose-no-progress"
    | "choose-wait-deadline"
    | "set-retry-usage-limits"
    | "set-rpc"
    | "set-completion-summary"
    | "open-summary-template"
    | "choose-summary-template";
  const menu = defineMenu<undefined, Screen, Action, ExtensionCommandContext>({
    start: invalid ? "invalid" : (options.initialScreen ?? "settings"),
    screens: {
      settings: () => ({
        kind: "settings",
        title: "Pi Goal Settings",
        lines: [`User settings · ${safeTerminalText(settingsPath)}`],
        items: [
          {
            id: "automaticTurns",
            label: "Automatic-work limit",
            description: "Pause automatic Goal work after a visible number of model responses.",
            currentValue: formatAutomaticSettingValue(runtime.settings.continuationLimits.automaticTurns),
            action: "open-automatic",
          },
          {
            id: "noProgressTurns",
            label: "No-progress guard",
            description: "Pause after repeated or empty tool-free automatic runs.",
            currentValue: formatNoProgressSettingValue(runtime.settings.continuationLimits.noProgressTurns),
            action: "open-no-progress",
          },
          {
            id: "retryUsageLimits",
            label: "Retry usage limits",
            description:
              "Automatically retry usage limits. Repeated provider requests can incur charges. Billing or credit failures can wait indefinitely. Use a 15-minute fallback without a usable reset time.",
            currentValue: runtime.settings.retryUsageLimits ? "On" : "Off",
            values: ["Off", "On"],
            action: "set-retry-usage-limits",
          },
          {
            id: "rpcEnabled",
            label: "Managed run RPC",
            description:
              "Allow trusted installed extensions to start and cancel Goal runs; this is not an extension sandbox.",
            currentValue: runtime.settings.rpc.enabled ? "On" : "Off",
            values: ["Off", "On"],
            action: "set-rpc",
          },
          {
            id: "defaultWaitDelayMs",
            label: "Default wait deadline",
            description:
              "Wake the Goal once if a new goal_wait omits the delay and no wake message arrives. This can incur model charges.",
            currentValue: formatWaitDeadline(runtime.settings.defaultWaitDelayMs),
            action: "open-wait-deadline",
          },
          {
            id: "completionSummary",
            label: "Completion summary",
            description:
              "Summarize a completed Goal in a separate model run. This can incur charges outside the Goal budget.",
            currentValue: runtime.settings.completionSummary.enabled ? "On" : "Off",
            values: ["Off", "On"],
            action: "set-completion-summary",
          },
          {
            id: "summaryTemplate",
            label: "Summary template",
            description: "Use the built-in completion summary template or choose a Markdown file.",
            currentValue: summaryTemplate(),
            action: "open-summary-template",
          },
        ],
      }),
      automatic: () => limitChoiceScreen(runtime, "automaticTurns", "choose-automatic"),
      "no-progress": () => limitChoiceScreen(runtime, "noProgressTurns", "choose-no-progress"),
      "wait-deadline": () => ({
        kind: "actions",
        title: "Default wait deadline",
        lines: [
          `Current: ${formatWaitDeadline(runtime.settings.defaultWaitDelayMs)}`,
          "Changes apply to future waits without an explicit delay. A wake can incur model charges.",
        ],
        items: [
          { id: "custom", label: "Set delay…", action: "choose-wait-deadline" },
          { id: "default", label: "Reset to 5 minutes", action: "choose-wait-deadline" },
          {
            id: "off",
            label: "Off",
            description: "Wait without a timer unless the tool specifies a delay.",
            action: "choose-wait-deadline",
          },
        ],
        hint: "back",
      }),
      "summary-template": () => ({
        kind: "actions",
        title: "Summary template",
        lines: [
          `Current: ${summaryTemplate()}`,
          "Use an absolute path, a path starting with ~/, or a path relative to the settings file.",
        ],
        items: [
          { id: "custom", label: "Set path…", action: "choose-summary-template" },
          { id: "default", label: "Reset to default", action: "choose-summary-template" },
        ],
        hint: "back",
      }),
      invalid: () => ({
        kind: "detail",
        title: "Pi Goal Settings · Read only",
        lines: [
          `Invalid settings file. Pi-goal is using built-in defaults. Fix ${safeTerminalText(settingsPath)} and run /reload. The file will not be overwritten.`,
          `Automatic-work limit: ${formatAutomaticWork(runtime.settings.continuationLimits.automaticTurns)}`,
          `No-progress guard: ${formatNoProgressProtection(runtime.settings.continuationLimits.noProgressTurns)}`,
          `Retry usage limits: ${runtime.settings.retryUsageLimits ? "On" : "Off"}`,
          `Managed run RPC: ${runtime.settings.rpc.enabled ? "On" : "Off"}`,
          `Default wait deadline: ${formatWaitDeadline(runtime.settings.defaultWaitDelayMs)}`,
          `Completion summary: ${runtime.settings.completionSummary.enabled ? "On" : "Off"}`,
          `Summary template: ${summaryTemplate()}`,
        ],
        hint: "back",
      }),
    },
    actions: {
      "open-automatic": async () => {
        previewGoalIds.set("automaticTurns", runtime.activeGoal?.id ?? null);
        return { kind: "to", screen: "automatic" };
      },
      "open-no-progress": async () => {
        previewGoalIds.set("noProgressTurns", runtime.activeGoal?.id ?? null);
        return { kind: "to", screen: "no-progress" };
      },
      "choose-automatic": ({ itemId, signal }) => applyLimitChoice("automaticTurns", itemId, signal),
      "choose-no-progress": ({ itemId, signal }) => applyLimitChoice("noProgressTurns", itemId, signal),
      "open-wait-deadline": async () => ({ kind: "to", screen: "wait-deadline" }),
      "choose-wait-deadline": async ({ itemId }) => {
        if (!isMenuCurrent()) return { kind: "rejected" };
        const previous = runtime.settings.defaultWaitDelayMs;
        let delay: GoalSettings["defaultWaitDelayMs"];
        if (itemId === "off") delay = null;
        else if (itemId === "default") delay = DEFAULT_GOAL_SETTINGS.defaultWaitDelayMs;
        else if (itemId === "custom") {
          const range = `whole number from ${MIN_GOAL_WAIT_DELAY_MS} to ${MAX_GOAL_WAIT_DELAY_MS}`;
          const raw = await ctx.ui.input(
            `Default wait delay in milliseconds (${range})`,
            String(previous ?? DEFAULT_GOAL_SETTINGS.defaultWaitDelayMs),
          );
          if (!isMenuCurrent()) return { kind: "rejected" };
          if (raw === undefined) return { kind: "back" };
          const parsed = parseGoalLimit(raw);
          if (!isDefaultWaitDelay(parsed)) {
            notifyTerminal(ctx.ui, `Enter a ${range}. No settings were changed.`, "warning");
            return { kind: "rejected" };
          }
          delay = parsed;
        } else return { kind: "rejected" };
        if (delay === previous) return { kind: "back" };
        try {
          applyGoalSettings(runtime, { ...runtime.settings, defaultWaitDelayMs: delay }, ctx, {
            save: (settings) => (options.save ?? saveGoalSettings)(settings, settingsPath),
            applyToActiveGoal: false,
          });
          notifyTerminal(ctx.ui, `Default wait deadline: ${formatWaitDeadline(delay)}.`, "info");
          return { kind: "back" };
        } catch (error) {
          notifySettingsFailure(ctx, settingsPath, error);
          return { kind: "rejected" };
        }
      },
      "set-completion-summary": async ({ value }) => {
        const enabled = value === "On";
        if (enabled === runtime.settings.completionSummary.enabled) return { kind: "stay" };
        const saved = saveCompletionSummary(
          { ...runtime.settings.completionSummary, enabled },
          `Completion summary: ${value}.`,
        );
        return { kind: saved ? "stay" : "rejected" };
      },
      "open-summary-template": async () => ({ kind: "to", screen: "summary-template" }),
      "choose-summary-template": async ({ itemId }) => {
        if (!isMenuCurrent()) return { kind: "rejected" };
        let template: string | undefined;
        if (itemId === "custom") {
          const raw = await ctx.ui.input("Summary template path (blank for default)", summaryTemplate());
          if (!isMenuCurrent()) return { kind: "rejected" };
          if (raw === undefined) return { kind: "back" };
          template = raw.trim() || undefined;
        } else if (itemId !== "default") return { kind: "rejected" };
        const { enabled, template: previous } = runtime.settings.completionSummary;
        if (template === previous) return { kind: "back" };
        const saved = saveCompletionSummary(
          template ? { enabled, template } : { enabled },
          `Summary template: ${template ?? "Default"}.`,
        );
        return { kind: saved ? "back" : "rejected" };
      },
      "set-retry-usage-limits": async ({ value }) => {
        const enabled = value === "On";
        if (enabled === runtime.settings.retryUsageLimits) return { kind: "stay" };
        try {
          const next = {
            ...structuredClone(runtime.settings),
            retryUsageLimits: enabled,
          } satisfies GoalSettings;
          applyGoalSettings(runtime, next, ctx, {
            save: (settings) => (options.save ?? saveGoalSettings)(settings, settingsPath),
          });
          notifyTerminal(ctx.ui, `Retry usage limits: ${enabled ? "On" : "Off"}.`, "info");
          return { kind: "stay" };
        } catch (error) {
          notifySettingsFailure(ctx, settingsPath, error);
          return { kind: "rejected" };
        }
      },
      "set-rpc": async ({ value }) => {
        const enabled = value === "On";
        if (enabled === runtime.settings.rpc.enabled) return { kind: "stay" };
        try {
          const next = {
            ...structuredClone(runtime.settings),
            rpc: { enabled },
          } satisfies GoalSettings;
          applyGoalSettings(runtime, next, ctx, {
            save: (settings) => (options.save ?? saveGoalSettings)(settings, settingsPath),
          });
          notifyTerminal(ctx.ui, `Managed run RPC: ${enabled ? "On" : "Off"}.`, "info");
          return { kind: "stay" };
        } catch (error) {
          notifySettingsFailure(ctx, settingsPath, error);
          return { kind: "rejected" };
        }
      },
    },
  });
  const result = await runMenu(ctx, menu, {
    getState: () => undefined,
    signal: runtime.menuController.signal,
    isCurrent: isMenuCurrent,
  });
  if (retired || result.kind === "stale") return "stale" as const;
}

function limitChoiceScreen(runtime: GoalRuntime, field: LimitField, action: "choose-automatic" | "choose-no-progress") {
  const value = runtime.settings.continuationLimits[field];
  const goal = runtime.activeGoal;
  return {
    kind: "actions" as const,
    title: field === "automaticTurns" ? "Automatic-work limit" : "No-progress guard",
    lines: [
      field === "automaticTurns"
        ? `Current: ${formatAutomaticWork(value)}`
        : `Current: ${formatNoProgressProtection(value)}`,
      ...(field === "automaticTurns"
        ? [
            `Set a whole-number response limit for each automatic-work epoch. Default: ${DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns}.`,
          ]
        : []),
      ...(goal
        ? [
            field === "automaticTurns"
              ? `Active goal: ${goal.automaticModelTurns} automatic responses used`
              : `Active goal: ${goal.toolFreeRepeatCount} repeated or empty runs detected`,
          ]
        : []),
    ],
    items: limitChoices(field, value, goal?.automaticModelTurns).map((item) => ({
      id: item.value,
      label: item.label,
      description: item.description,
      action,
    })),
    hint: "back" as const,
  };
}

function limitChoices(
  field: LimitField,
  value: number | null,
  automaticTurnsUsed: number | undefined,
): Array<{ value: LimitSelection; label: string; description: string }> {
  if (field === "automaticTurns") {
    const unlimitedDescription =
      value === null
        ? "No response-count cap. Completion, manual pause, blockers, provider limits, and other configured guards still apply."
        : automaticTurnsUsed === undefined
          ? `Remove the current ${value}-response cap. Goal work will have no response-count cap; other configured stop conditions remain.`
          : `Remove the current ${value}-response cap. The active goal has used ${automaticTurnsUsed} responses; other configured stop conditions remain.`;
    return [
      {
        value: "custom",
        label: "Set response limit…",
        description: `Choose a whole-number response limit for each automatic-work epoch. Default: ${DEFAULT_GOAL_SETTINGS.continuationLimits.automaticTurns}.`,
      },
      { value: "unlimited", label: "Unlimited…", description: unlimitedDescription },
    ];
  }
  const defaultLimit = DEFAULT_GOAL_SETTINGS.continuationLimits.noProgressTurns;
  return [
    {
      value: "default",
      label: `After ${defaultLimit} repeated runs (default)`,
      description: "Pause after the default number of repeated or empty tool-free runs.",
    },
    {
      value: "custom",
      label: "Set threshold…",
      description: "Choose a whole number of repeated or empty runs before pausing.",
    },
    {
      value: "off",
      label: "Off",
      description: "Do not pause based on repeated or empty tool-free runs.",
    },
  ];
}

export function applyGoalSettings(
  runtime: GoalRuntime,
  next: GoalSettings,
  ctx: ExtensionCommandContext,
  options: GoalSettingsApplyOptions = {},
) {
  runtime.withSettingsPublication(() => applyGoalSettingsTransaction(runtime, next, ctx, options));
}

function applyGoalSettingsTransaction(
  runtime: GoalRuntime,
  next: GoalSettings,
  ctx: ExtensionCommandContext,
  options: GoalSettingsApplyOptions,
) {
  const snapshot = runtime.snapshotSettingsApplicationState();
  let fileSaved = false;
  let applyingRuntime = false;
  try {
    runtime.settings = structuredClone(next);
    options.save?.(next);
    fileSaved = options.save !== undefined;
    if (options.applyToActiveGoal === false) return;
    applyingRuntime = true;
    const activeGoalId = runtime.activeGoal?.id;
    const abortOwnedRun = activeGoalId !== undefined && runtime.agentRunGoalId === activeGoalId;
    const pausedByAutomaticLimit = runtime.enforceAutomaticTurnLimit(ctx, abortOwnedRun);
    if (!pausedByAutomaticLimit) runtime.enforceNoProgressLimit(ctx, abortOwnedRun);
    runtime.usageLimitRecovery.stopIfDisabled(ctx);
    if (runtime.activeGoal) {
      runtime.updateStatus(ctx, runtime.activeGoal);
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    try {
      if (applyingRuntime) runtime.restoreSettingsApplicationState(snapshot, ctx);
      else runtime.settings = structuredClone(snapshot.settings);
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    if (fileSaved) {
      try {
        options.save?.(snapshot.settings);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (applyingRuntime) {
      try {
        restorePersistedRuntime(runtime, ctx);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError(
        [error, ...rollbackErrors],
        `pi-goal settings application failed and rollback was incomplete: ${formatError(error)}`,
      );
    }
    throw error;
  }
}

export function parseGoalLimit(value: string): number | undefined {
  const normalized = value.trim();
  if (!/^\d+$/u.test(normalized)) return undefined;
  const parsed = Number(normalized);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

async function resolveLimitSelection(
  field: LimitField,
  selection: LimitSelection,
  previous: number | null,
  ctx: ExtensionCommandContext,
  isCurrent: () => boolean,
  editAutomaticLimit: () => Promise<RunEditorResult>,
): Promise<number | null | undefined | "stale"> {
  if (selection === "off") return null;
  if (selection === "unlimited") {
    if (previous === null) return null;
    const confirmed = await ctx.ui.confirm(
      "Allow Unlimited automatic work?",
      "Tool loops can continue without a response-count limit and may consume substantial tokens and provider cost. Completion, manual pause, blockers, provider limits, and the no-progress guard still apply.",
    );
    return isCurrent() && confirmed ? null : undefined;
  }
  if (selection === "default") {
    return DEFAULT_GOAL_SETTINGS.continuationLimits[field];
  }
  while (isCurrent()) {
    let raw: string | undefined;
    if (field === "automaticTurns") {
      const result = await editAutomaticLimit();
      if (result.kind === "closed") return undefined;
      if (result.kind !== "submitted") return "stale";
      raw = result.value;
    } else {
      raw = await ctx.ui.input(
        "Repeated-run threshold (whole number greater than 0)",
        previous === null ? "Positive whole number" : String(previous),
      );
    }
    if (!isCurrent() || raw === undefined) return undefined;
    const parsed = parseGoalLimit(raw);
    if (parsed !== undefined) return parsed;
    notifyTerminal(
      ctx.ui,
      `Enter a whole number greater than 0. Choose ${field === "automaticTurns" ? "Unlimited" : "Off"} from the previous screen if you do not want a limit.`,
      "warning",
    );
  }
}

function restorePersistedRuntime(runtime: GoalRuntime, ctx: ExtensionCommandContext) {
  if (runtime.activeGoal) {
    runtime.persistGoal(runtime.activeGoal);
    runtime.updateStatus(ctx, runtime.activeGoal);
    runtime.restoreGoalWaitTimer(ctx);
  }
}

async function confirmLowerActiveLimit(
  runtime: GoalRuntime,
  ctx: ExtensionCommandContext,
  field: LimitField,
  limit: number | null,
  signal: AbortSignal,
) {
  const goal = runtime.activeGoal;
  if (goal?.status !== "active" || limit === null) return true;
  const used = field === "automaticTurns" ? goal.automaticModelTurns : goal.toolFreeRepeatCount;
  if (used < limit) return true;
  return ctx.ui.confirm(
    "Apply limit and pause now?",
    `The active goal has already used ${used}. Setting this limit to ${limit} will pause it immediately without deleting progress.`,
    { signal },
  );
}

function withLimit(settings: GoalSettings, field: LimitField, value: number | null): GoalSettings {
  return {
    ...structuredClone(settings),
    continuationLimits: { ...settings.continuationLimits, [field]: value },
  };
}

function formatWaitDeadline(delayMs: number | null) {
  if (delayMs === null) return "Off";
  if (delayMs === DEFAULT_GOAL_SETTINGS.defaultWaitDelayMs) return `5 minutes (${delayMs} ms)`;
  return `${delayMs} ms`;
}

function formatAutomaticSettingValue(value: number | null) {
  return value === null ? "Unlimited" : `${value} responses`;
}

function formatNoProgressSettingValue(value: number | null) {
  if (value === null) return "Off";
  return `${value} ${value === 1 ? "run" : "runs"}`;
}

function formatAutomaticWork(value: number | null) {
  return value === null ? "Unlimited" : `Up to ${value} responses`;
}

function formatNoProgressProtection(value: number | null) {
  if (value === null) return "Off";
  return `After ${value} repeated ${value === 1 ? "run" : "runs"}`;
}

function formatLimitSuccess(field: LimitField, value: number | null) {
  return field === "automaticTurns"
    ? `Automatic-work limit: ${formatAutomaticWork(value)}.`
    : `No-progress guard: ${formatNoProgressProtection(value)}.`;
}

function isLimitSelection(value: string): value is LimitSelection {
  return value === "unlimited" || value === "default" || value === "custom" || value === "off";
}

function notifySettingsFailure(ctx: ExtensionCommandContext, settingsPath: string, error: unknown) {
  const path = safeTerminalText(settingsPath);
  const detail = safeTerminalText(formatError(error));
  notifyTerminal(
    ctx.ui,
    error instanceof AggregateError
      ? `Could not apply Goal settings, and rollback was incomplete. Check ${path}, run /reload, and verify the effective settings before retrying: ${detail}`
      : `Could not save Goal settings; the previous value remains. Check ${path} and retry: ${detail}`,
    "error",
  );
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
