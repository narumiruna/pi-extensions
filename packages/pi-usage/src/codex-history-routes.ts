import { array, object } from "./codex-history-data.js";
import type { DailyKind, DailyRequest, Grouping, HistoryFamily } from "./codex-history-types.js";

const families: Record<HistoryFamily, readonly string[]> = {
  consumer: ["free", "go", "plus", "pro", "prolite", "promax"],
  business: ["team", "self_serve_business_prolite", "self_serve_business_usage_based", "sci", "sci_plus"],
  enterprise: [
    "business",
    "ent26",
    "hc_consumption",
    "law",
    "finserv",
    "enterprise_cbp_automation",
    "enterprise_cbp_usage_based",
    "enterprise",
    "hc",
    "edu",
    "education",
    "edu_plus",
    "edu_pro",
  ],
};

export function accountFamily(payload: Record<string, unknown>, id: string): HistoryFamily | undefined {
  let plan: unknown;
  if (Array.isArray(payload.accounts)) {
    const matches = payload.accounts.map(object).filter((account) => account.id === id);
    if (matches.length !== 1) return undefined;
    plan = matches[0]?.plan_type;
  } else {
    const accounts = object(payload.accounts);
    const order = array(payload.account_ordering);
    if (id === "default" || order.filter((key) => key === id).length !== 1 || !Object.hasOwn(accounts, id))
      return undefined;
    for (const [key, value] of Object.entries(accounts)) {
      if (key === "default") continue;
      const account = object(object(value).account);
      if ((key === id) !== (account.account_id === id)) return undefined;
      if (key === id) plan = account.plan_type;
    }
  }
  return (Object.keys(families) as HistoryFamily[]).find(
    (family) => typeof plan === "string" && families[family].includes(plan),
  );
}

export type ReportKind = "plan" | DailyKind;

export function reportChoices(family: HistoryFamily): ReportKind[] {
  return family === "consumer"
    ? ["plan", "daily", "credits", "messages", "plugins", "skills"]
    : ["tokens", "credits", "plugins", "skills"];
}

export function groupChoices(family: HistoryFamily, kind: DailyKind): Grouping[] {
  switch (kind) {
    case "daily":
      return ["surface", "model", "feature", "trigger"];
    case "credits":
      if (family === "consumer") return ["surface"];
      return family === "business" ? ["surface", "model", "speed"] : ["surface", "model", "speed", "reasoning_effort"];
    case "messages":
      return ["surface", "model"];
    case "tokens":
      return ["model", "token_type"];
    case "plugins":
      return ["plugin"];
    case "skills":
      return ["skill"];
  }
}

export function dailyRange(end: string, days: 7 | 30) {
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { start: start.toISOString().slice(0, 10), end };
}

export function dailyPath({ family, kind, start, end, group }: DailyRequest): string {
  if (!reportChoices(family).includes(kind) || !groupChoices(family, kind).includes(group))
    throw new Error("Unsupported report.");
  const params = new URLSearchParams({ start_date: start, end_date: end });
  if (kind === "credits" && family === "consumer") return "usage/credit-usage-events";
  if (kind === "credits" && family === "enterprise") {
    params.set("breakdown", group === "surface" ? "product" : group);
    return `usage/daily-workspace-user-credit-usage?${params}`;
  }
  params.set("group_by", "day");
  if (kind === "daily") return `usage/daily-token-usage-breakdown?${params}`;
  if (kind === "tokens" || kind === "credits") {
    if (family === "enterprise") {
      params.set("breakdown_by", "model");
      params.append("modes", "codex");
      params.append("modes", "work");
    }
    return `usage/daily-workspace-user-token-usage-breakdown?${params}`;
  }
  params.set("workspace_user", "true");
  if (kind === "messages") return `analytics/daily-workspace-usage-counts?${params}`;
  if (kind === "plugins") {
    params.set("top_plugin_limit", family === "enterprise" ? "8" : "10");
    return `analytics/daily-plugin-usage-metrics?${params}`;
  }
  params.set("top_skill_limit", family === "enterprise" ? "6" : "10");
  return `analytics/daily-skill-usage-metrics?${params}`;
}
