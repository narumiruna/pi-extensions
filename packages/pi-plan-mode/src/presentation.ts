import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { type KeyId, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { EditorStatusWidget, type EditorStatusWidgetState } from "@narumitw/pi-tui-kit/editor-status-widget";
import { formatInteractionShortcut } from "./interaction-shortcut.js";
import type { PlanModeState } from "./state.js";

const STATUS_KEY = "plan-mode";
const PLAN_WIDGET_KEY = "plan-mode-plan";
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

interface PlanModeUiOptions {
  toolNames(): readonly string[];
  toolSummary(): string;
  interactionShortcut?: KeyId;
  widgetState?: EditorStatusWidgetState;
  managedDraft?: boolean;
  platform?: NodeJS.Platform;
}

export function updatePlanModeUi(ctx: ExtensionContext, state: PlanModeState, options: PlanModeUiOptions) {
  ctx.ui.setStatus(STATUS_KEY, formatStatus(state));
  if (ctx.mode !== "tui") {
    ctx.ui.setWidget(PLAN_WIDGET_KEY, plainWidgetLines(state, options.toolSummary));
    return;
  }

  const widget = compactWidget(state, options);
  if (!widget) {
    ctx.ui.setWidget(PLAN_WIDGET_KEY, undefined);
    return;
  }
  const { widgetState } = options;
  ctx.ui.setWidget(
    PLAN_WIDGET_KEY,
    (_tui, theme) =>
      new EditorStatusWidget({
        theme,
        name: "Plan mode",
        summary: widget.summary,
        state: widgetState,
        renderBody: (width) => renderCompactBody(widget, theme, width),
      }),
  );
}

function plainWidgetLines(state: PlanModeState, toolSummary: () => string) {
  if (state.enabled) {
    const discussion = state.interactionMode === "discussion";
    const hint = discussion ? "Use /plan to enable questionnaires." : "Use /plan to switch to free discussion.";
    if (state.latestPlan) {
      return [
        "Proposed plan ready",
        ...(discussion ? ["Plan mode: free discussion"] : []),
        "Use /plan to implement, save, revise, or exit Plan mode.",
        hint,
      ];
    }
    return [
      discussion ? "Plan mode: free discussion" : "Plan mode: planning",
      toolSummary(),
      discussion
        ? "Plain-text questions are allowed; questionnaires are paused."
        : "Finish with plan_mode_complete when decision-ready.",
      hint,
    ];
  }
  if (state.savedPlan) return ["Plan saved for later", "Use /plan to show, implement, or clear it."];
  if (state.activeImplementation) return ["Implementation plan active", "Use /plan to show, replace, or clear it."];
  return undefined;
}

interface CompactWidget {
  summary: string;
  status?: { edits: string; tools?: readonly string[]; questionnaires: string };
  actions: [key: string | undefined, label: string][];
}

function compactWidget(state: PlanModeState, options: PlanModeUiOptions): CompactWidget | undefined {
  if (!state.enabled) {
    if (state.savedPlan) return { summary: "Saved", actions: [["/plan", "Show, implement or clear"]] };
    if (state.activeImplementation) {
      return { summary: "Implementation active", actions: [["/plan", "Show, replace or clear"]] };
    }
    return undefined;
  }

  const ready = Boolean(state.latestPlan);
  const discussion = state.interactionMode === "discussion";
  const toggle = discussion ? "Enable questionnaires" : "Free discussion";
  const shortcut = options.interactionShortcut
    ? sanitizePlanModeWidgetLine(formatInteractionShortcut(options.interactionShortcut, options.platform))
    : undefined;
  const actions: CompactWidget["actions"] = [];
  if (ready) actions.push(["/plan", "Implement, save, revise or exit"]);
  if (shortcut || ready) actions.push([shortcut, toggle]);
  if (!ready) actions.push(["/plan", shortcut ? "Menu when idle" : `${toggle} when idle`]);

  return {
    summary: ready ? (discussion ? "Ready · Free discussion" : "Ready") : discussion ? "Free discussion" : "Planning",
    status: {
      edits: !ready && options.managedDraft ? "Managed draft only" : "Files read-only",
      tools: ready ? undefined : options.toolNames().map(sanitizePlanModeWidgetLine),
      questionnaires: discussion ? "Questionnaires paused" : "Questionnaires enabled",
    },
    actions,
  };
}

function renderCompactBody(widget: CompactWidget, theme: Theme, width: number) {
  const contentWidth = width - 2;
  const rows: string[] = [];
  if (widget.status) {
    const { edits, tools, questionnaires } = widget.status;
    const status = [theme.fg("text", edits)];
    if (tools) status.push(theme.fg("muted", allowedTools(tools, contentWidth)));
    status.push(theme.fg("muted", questionnaires));
    rows.push(...wrapGroups(status, theme.fg("muted", " · "), contentWidth));
  }
  const actions = widget.actions.flatMap(([key, label]) => {
    const text = theme.fg("muted", label);
    return key ? wrapGroups([theme.fg("accent", key), text], "  ", contentWidth) : [text];
  });
  rows.push(...wrapGroups(actions, "    ", contentWidth));
  return rows.map((row) => `  ${row}`);
}

function wrapGroups(groups: string[], separator: string, width: number) {
  const rows: string[] = [];
  let line = "";
  for (const group of groups) {
    if (line && visibleWidth(line + separator + group) > width) {
      rows.push(line);
      line = "";
    }
    line += (line ? separator : "") + group;
  }
  if (line) rows.push(line);
  return rows;
}

function allowedTools(names: readonly string[], width: number) {
  if (!names.length) return "Allowed: none";
  const full = `Allowed: ${names.join(", ")}`;
  if (visibleWidth(full) <= width) return full;

  let result = `Allowed: ${names.length} ${names.length === 1 ? "tool" : "tools"}`;
  let prefix = "Allowed: ";
  for (let i = 0; i < names.length - 1; i++) {
    prefix += (i ? ", " : "") + names[i];
    const next = `${prefix} +${names.length - i - 1}`;
    if (visibleWidth(next) > width) break;
    result = next;
  }
  return result;
}

export function sanitizePlanModeWidgetLine(value: string): string {
  let text = "";
  for (const character of stripTerminalSequences(value).replace(BIDI_CONTROLS, "")) {
    const codePoint = character.codePointAt(0) ?? 0;
    const isControl = codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
    text += isControl ? " " : character;
  }
  return text;
}

export function clearPlanModeUi(ctx: ExtensionContext) {
  ctx.ui.setStatus(STATUS_KEY, undefined);
  ctx.ui.setWidget(PLAN_WIDGET_KEY, undefined);
}

export function showStoredPlan(pi: ExtensionAPI, ctx: ExtensionContext, state: PlanModeState) {
  const readyPlan = state.enabled ? state.latestPlan : undefined;
  const savedPlan = state.savedPlan?.plan;
  if (savedPlan && (ctx.mode === "print" || ctx.mode === "json")) {
    throw new Error("Saved plan display is unavailable in print/JSON mode. Use TUI or RPC.");
  }
  const activePlan = state.activeImplementation?.plan;
  const plan = readyPlan ?? savedPlan ?? activePlan;
  if (!plan) {
    ctx.ui.notify("No completed plan is available. Use /plan finalize when planning is complete.", "info");
    return;
  }
  const title = readyPlan ? "Proposed Plan" : savedPlan ? "Saved Plan" : "Active Implementation Plan";
  showPlanModePlan(pi, ctx, title, plan);
}

export function showPlanModePlan(pi: ExtensionAPI, ctx: ExtensionContext, title: string, plan: string) {
  try {
    pi.sendMessage(
      {
        customType: "proposed-plan",
        content: `**${title}**\n\n${plan}`,
        display: true,
      },
      { triggerTurn: false },
    );
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Unable to show completed plan: ${detail}`, "error");
  }
}

export function planModeStatusText(state: PlanModeState, toolSummary: () => string, managedDraft = false) {
  if (state.enabled) {
    const ready = state.latestPlan ? " A proposed plan is ready." : "";
    const interaction =
      state.interactionMode === "discussion"
        ? "Free discussion is active; questionnaires are paused and plain-text questions are allowed."
        : "Explore, ask, and finish with plan_mode_complete when decision-ready.";
    const edits =
      managedDraft && !state.latestPlan
        ? "Only the managed Markdown draft can be edited."
        : "File edits remain blocked.";
    return `Plan mode is active.${ready} ${interaction} ${edits} ${toolSummary()}`;
  }
  if (state.savedPlan) return "A plan is saved for later.";
  if (state.activeImplementation) return "An implementation plan is active.";
  return "Plan mode is off.";
}

function formatStatus(state: PlanModeState) {
  if (state.enabled) {
    if (state.awaitingAction || state.latestPlan) return "plan ready";
    return state.interactionMode === "discussion" ? "plan discussion" : "plan active";
  }
  if (state.savedPlan) return "plan saved";
  if (state.activeImplementation) return "plan implementing";
  return undefined;
}
