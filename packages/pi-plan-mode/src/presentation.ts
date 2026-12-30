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

  const widget = widgetFactory(state, options);
  ctx.ui.setWidget(PLAN_WIDGET_KEY, widget ? (_tui, theme) => widget(theme) : undefined);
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

function widgetFactory(state: PlanModeState, options: PlanModeUiOptions) {
  const widgetState = options.widgetState ?? { collapsed: state.enabled };
  if (!state.enabled) {
    if (!state.savedPlan && !state.activeImplementation) return undefined;
    const saved = Boolean(state.savedPlan);
    const action = saved ? "Show, implement or clear" : "Show, replace or clear";
    return (theme: Theme) =>
      new EditorStatusWidget({
        theme,
        name: "Plan mode",
        summary: saved ? "Saved" : "Implementation active",
        state: widgetState,
        renderBody: (width) => {
          const key = theme.fg("accent", "/plan");
          const label = theme.fg("muted", action);
          const line = `  ${key}  ${label}`;
          return visibleWidth(line) <= width ? [line] : [`  ${key}`, `  ${label}`];
        },
      });
  }

  const ready = Boolean(state.latestPlan) || state.awaitingAction;
  const phase = ready ? "Ready" : "Planning";
  const discussion = state.interactionMode === "discussion";
  const mode = discussion ? "Discussion" : "Questions";
  const permission = !ready && options.managedDraft ? "Draft only" : "Read-only";
  const tools = ready ? undefined : options.toolNames().map(sanitizePlanModeWidgetLine);
  const shortcut = options.interactionShortcut
    ? sanitizePlanModeWidgetLine(formatInteractionShortcut(options.interactionShortcut, options.platform))
    : undefined;

  return (theme: Theme) => {
    function actions(width: number) {
      const command = theme.fg("accent", "/plan");
      const menu = `${command} ${theme.fg("muted", ready ? "actions" : "menu")}`;
      const phrases: string[] = [];
      if (shortcut) {
        const key = theme.fg("accent", shortcut);
        const toggle = `${key} ${theme.fg("muted", discussion ? "questions" : "discuss")}`;
        phrases.push(`  ${menu}   ${toggle}`, `${menu} ${toggle}`, `${command} ${toggle}`);
        phrases.push(`${menu} ${key}`, `${command} ${key}`);
      }
      return [firstFit(width, [...phrases, `  ${menu}`, menu, `  ${command}`, command])];
    }

    return new EditorStatusWidget({
      theme,
      name: "Plan",
      state: widgetState,
      renderLabel: (width) =>
        firstFit(width, [
          `Plan · ${phase} · ${permission} · ${mode}`,
          `Plan · ${phase} · ${permission}`,
          `${phase} · ${permission}`,
          `Plan · ${permission}`,
          permission,
        ]),
      renderCollapsedBody: actions,
      renderBody: (width) => [
        ...(tools ? [`  ${theme.fg("muted", allowedTools(tools, width - 2))}`] : []),
        `  ${theme.fg("muted", discussion ? "Questionnaires paused" : "Questionnaires enabled")}`,
        ...actions(width),
      ],
    });
  };
}

function firstFit(width: number, phrases: string[]) {
  return phrases.find((phrase) => visibleWidth(phrase) <= width) ?? "";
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
