import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
  type ActionMenuItem,
  type ActionsScreen,
  defineMenu,
  type MenuContext,
  runMenu,
  runTask,
} from "@narumitw/pi-tui-kit";
import { createCodexHistory, HistoryAuthError, historyMessage } from "./codex-history.js";
import { type PlanHistory, periodDetails, periodLabel, planSummary } from "./codex-history-plan.js";
import { groupChoices, type ReportKind, reportChoices } from "./codex-history-routes.js";
import type { DailyKind, DailyReport, DailyRequest, Grouping, HistoryFamily } from "./codex-history-types.js";
import type { OAuthCredentialCandidateReader } from "./oauth-credential-source.js";
import { isAbortError } from "./usage-helpers.js";

type Screen = "reports" | "report" | "periods" | "details";
type Action = "refresh" | "load" | "window" | "change" | "detail" | "back";
type Item = ActionMenuItem<Screen, Action>;
type List = ActionsScreen<Screen, Action>;
type Selection = { kind: "plan" } | { kind: DailyKind; group: Grouping; days: 7 | 30 };
type Daily = { request: DailyRequest; report: DailyReport };

const titles: Record<ReportKind, string> = {
  plan: "Plan history",
  daily: "Daily usage",
  credits: "Credits",
  tokens: "Workspace usage",
  messages: "Messages",
  plugins: "Plugins",
  skills: "Skills",
};
const groups: Record<Grouping, string> = {
  surface: "surface",
  model: "model",
  feature: "feature",
  trigger: "turn start",
  speed: "speed",
  reasoning_effort: "reasoning effort",
  token_type: "token type",
  plugin: "plugin",
  skill: "skill",
};
const back: Item = { id: "back", label: "Back", action: "back" };
const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 15 });

function reportTitle(family: HistoryFamily, kind: ReportKind) {
  return kind === "credits" && family !== "consumer" ? "Workspace credits" : titles[kind];
}

function groupName(kind: DailyKind, group: Grouping) {
  return kind === "messages" && group === "surface" ? "client" : groups[group];
}

function dailyControls(family: HistoryFamily, kind: DailyKind, current: Grouping, days: 7 | 30) {
  const items: Item[] = [{ id: "range", label: `Show ${days === 7 ? 30 : 7} days`, action: "change" }];
  for (const group of groupChoices(family, kind)) {
    if (group !== current) items.push({ id: group, label: `Group by ${groupName(kind, group)}`, action: "change" });
  }
  return items;
}

function dailyList({ request, report }: Daily, days: 7 | 30, revision: number): List {
  const { kind, family } = request;
  const lines = [
    `${request.start} – ${request.end} UTC`,
    `Reported ${report.unit} by ${groupName(kind, report.group)}`,
  ];
  if (report.updatedAt !== undefined) lines.push(`Updated ${new Date(report.updatedAt).toISOString()}`);
  if (report.group !== request.group) lines.push("Incomplete attribution. Showing surface instead.");
  if (kind === "plugins" || kind === "skills") lines.push(`Top ${kind} only, not all activity.`);
  if (kind === "credits" && family === "consumer")
    lines.push("Returned events only, not your balance or a complete ledger.");
  if (!report.days.length) lines.push("No data reported in this range.");
  else if (report.days.length < days) lines.push("Unreported dates are omitted, not counted as zero.");
  const items = dailyControls(family, kind, report.group, days);
  const max = Math.max(...report.days.map((day) => Math.abs(day.total)));
  for (const [index, day] of report.days.entries()) {
    const bar = max ? "▰".repeat(Math.round(10 * (Math.abs(day.total) / max))) : "";
    items.push({
      id: `${revision}:${index}`,
      label: `${day.date}  ${number.format(day.total)}  ${bar}`.trim(),
      action: "detail",
    });
  }
  items.push(back);
  return { kind: "actions", title: `${reportTitle(family, kind)} · ${days} days`, lines, items, hint: "back" };
}

export async function showCodexHistory(
  ctx: ExtensionCommandContext,
  candidates: OAuthCredentialCandidateReader,
  fingerprint: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
  timeoutMs: number,
): Promise<"stay" | "close"> {
  const history = createCodexHistory(ctx, candidates, fingerprint, isCurrent, timeoutMs);
  const controller = new AbortController();
  const owner = AbortSignal.any([signal, controller.signal]);
  let family: HistoryFamily | undefined;
  let selection: Selection = { kind: "plan" };
  let plan: PlanHistory | undefined;
  let daily: Daily | undefined;
  let window: "fiveHour" | "weekly" = "fiveHour";
  let details: string[] = [];
  let failure: string | undefined;
  let revision = 0;
  let close = false;

  const load = async (next?: Selection) => {
    failure = undefined;
    plan = undefined;
    daily = undefined;
    details = [];
    revision++;
    if (next) selection = next;
    else family = undefined;
    const task = await runTask(ctx, {
      label: next ? "Loading usage history…" : "Checking Codex account…",
      signal: owner,
      isCurrent,
      onError: () => undefined,
      task: async ({ signal }) => {
        if (!next) family = await history.discover(signal);
        else if (next.kind === "plan") plan = await history.plan(signal);
        else daily = await history.daily(next.kind, next.group, next.days, signal);
      },
    });
    if (task.kind === "completed") return;
    if (task.kind === "error" && !isAbortError(task.error)) {
      if (!(task.error instanceof HistoryAuthError)) {
        failure = historyMessage(task.error);
        return;
      }
      if (isCurrent() && !owner.aborted) ctx.ui.notify(historyMessage(task.error), "warning");
      close = true;
    } else if (task.kind !== "cancelled") close = true;
    controller.abort();
  };

  async function returnToQuota(): Promise<"stay" | "close"> {
    if (close || signal.aborted || !isCurrent()) return "close";
    try {
      await history.verify(signal);
      return "stay";
    } catch (error) {
      if (!signal.aborted && isCurrent() && !isAbortError(error)) ctx.ui.notify(historyMessage(error), "warning");
      return "close";
    }
  }

  await load();
  if (owner.aborted) return returnToQuota();
  const menu = defineMenu<undefined, Screen, Action, MenuContext>({
    start: "reports",
    screens: {
      reports: () => {
        const items: Item[] = [];
        if (family) {
          for (const kind of reportChoices(family))
            items.push({ id: kind, label: reportTitle(family, kind), action: "load" });
        }
        items.push({ id: "refresh", label: family ? "Refresh history" : "Try again", action: "refresh" }, back);
        return {
          kind: "actions",
          title: "Usage history",
          lines: !family && failure ? [failure] : ["Current Codex account · Select a report to load it."],
          items,
          hint: "back",
        };
      },
      report: () => {
        if (plan) {
          const items: Item[] = [];
          if (plan.asOf !== undefined) {
            items.push(
              { id: `fiveHour:${revision}`, label: "5-hour limits", action: "window" },
              { id: `weekly:${revision}`, label: "Weekly limits", action: "window" },
            );
          }
          return {
            kind: "actions",
            title: "Plan history · 7 days",
            lines: planSummary(plan),
            items: [...items, back],
            hint: "back",
          };
        }
        if (daily && selection.kind !== "plan") return dailyList(daily, selection.days, revision);
        return {
          kind: "actions",
          title: "Report unavailable",
          lines: [failure ?? "No data available."],
          items: [
            { id: "retry", label: "Try again", action: "change" },
            ...(family && selection.kind !== "plan"
              ? dailyControls(family, selection.kind, selection.group, selection.days)
              : []),
            back,
          ],
          hint: "back",
        };
      },
      periods: () => {
        const snapshot = plan;
        const rows = snapshot?.[window] ?? [];
        const lines = rows.length
          ? ["Percentage of the historical limit used · UTC"]
          : [
              plan?.coverageComplete
                ? "No periods in this range."
                : "Period coverage is incomplete. No periods available yet.",
            ];
        const items: Item[] = snapshot
          ? rows.map((period, index) => ({
              id: `${revision}:${index}`,
              label: periodLabel(snapshot, period),
              action: "detail",
            }))
          : [];
        return {
          kind: "actions",
          title: window === "fiveHour" ? "5-hour limits" : "Weekly limits",
          lines,
          items: [...items, back],
          hint: "back",
        };
      },
      details: () => ({
        kind: "review",
        title: plan ? "Period details" : "Day details",
        content: details.join("\n"),
        hint: "back",
      }),
    },
    actions: {
      refresh: async () => {
        await load();
        return { kind: "stay" };
      },
      load: async ({ itemId }) => {
        if (!family) return { kind: "rejected" };
        const kind = reportChoices(family).find((item) => item === itemId);
        if (!kind) return { kind: "rejected" };
        await load(kind === "plan" ? { kind } : { kind, group: groupChoices(family, kind)[0] ?? "surface", days: 7 });
        return { kind: "to", screen: "report" };
      },
      window: ({ itemId }) => {
        window = itemId.startsWith("weekly:") ? "weekly" : "fiveHour";
        return { kind: "to", screen: "periods" };
      },
      change: async ({ itemId }) => {
        if (itemId === "retry") {
          history.discardReport();
          await load(selection);
        } else if (family && selection.kind !== "plan") {
          if (itemId === "range") await load({ ...selection, days: selection.days === 7 ? 30 : 7 });
          else {
            const group = groupChoices(family, selection.kind).find((item) => item === itemId);
            if (!group) return { kind: "rejected" };
            await load({ ...selection, group });
          }
        }
        return { kind: "stay" };
      },
      detail: ({ itemId }) => {
        const index = Number(itemId.split(":")[1]);
        const period = plan?.[window][index];
        const day = daily?.report.days[index];
        if (plan && period) details = periodDetails(plan, period);
        else if (daily && day)
          details = [
            `${day.date} UTC · ${number.format(day.total)} ${daily.report.unit}`,
            `By ${groupName(daily.request.kind, daily.report.group)}`,
            ...day.values.map((row) => `${row.label}: ${number.format(row.value)}`),
          ];
        else return { kind: "rejected" };
        return { kind: "to", screen: "details" };
      },
      back: () => ({ kind: "back" }),
    },
  });
  const select: ExtensionCommandContext["ui"]["select"] = async (title, options, opts) => {
    if (family) await history.verify(owner);
    return ctx.ui.select(title, options, opts);
  };
  const menuCtx = ctx.mode === "rpc" ? { mode: ctx.mode, hasUI: ctx.hasUI, ui: { select } } : ctx;
  const result = await runMenu(menuCtx, menu, {
    signal: owner,
    isCurrent,
    getState: async ({ signal }) => {
      if (family && ctx.mode !== "rpc") await history.verify(signal);
      return undefined;
    },
    onError: (_, error) => ctx.ui.notify(historyMessage(error), "warning"),
  });
  if (controller.signal.aborted || (result.kind === "closed" && result.reason === "back")) return returnToQuota();
  return "close";
}
