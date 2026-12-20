import { array, category, dateKey, label, object, timestamp } from "./codex-history-data.js";
import type { DailyKind, DailyReport, DailyRequest, Grouping } from "./codex-history-types.js";

type Row = Record<string, unknown>;
type Values = Map<string, number>;

const units: Record<DailyKind, DailyReport["unit"]> = {
  daily: "relative usage",
  credits: "credits",
  messages: "turns",
  plugins: "invocations",
  skills: "invocations",
  tokens: "tokens",
};

const clients = new Map(
  Object.entries({
    CODEX_CLI: "CLI",
    CODEX_IDE_VSCODE: "VS Code",
    CODEX_WEB: "Web",
    CODEX_DESKTOP_APP: "Desktop app",
    CODEX_WORK_DESKTOP: "Desktop app",
    CODEX_WORK_WEB: "Work web",
    CODEX_WORK_MOBILE: "Mobile",
    CODEX_GITHUB: "Code review",
  }),
);

function rows(value: unknown): Row[] {
  return array(value).map(object);
}

function amount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid amount.");
  return value;
}

function count(value: unknown): number {
  const n = amount(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid count.");
  return n;
}

function add(values: Values, name: string, value: number): void {
  values.set(name, amount((values.get(name) ?? 0) + value));
}

function usage(row: Row, group: Grouping, legacy: boolean, values: Values): void {
  function addUsage(name: string, value: unknown): void {
    const n = amount(value);
    if (n < 0) throw new Error("Invalid usage.");
    add(values, name, n);
  }

  if (!legacy) {
    const field = group === "feature" ? "thread_source" : group === "trigger" ? "turn_trigger" : group;
    for (const entry of rows(row.attribution)) {
      addUsage(category(entry[field] ?? "Unknown", group), entry.value);
    }
  } else if (group === "model") {
    for (const model of rows(row.models)) addUsage(category(model.model, group), model.credits);
  } else {
    for (const [surface, value] of Object.entries(object(row.product_surface_usage_values))) {
      addUsage(surface.startsWith("work_") ? "Work" : "Codex", value);
    }
  }
}

function combineSmallModels(days: Map<string, Values>): void {
  const totals: Values = new Map();
  let total = 0;
  for (const values of days.values()) {
    for (const [name, value] of values) {
      add(totals, name, value);
      total = amount(total + value);
    }
  }
  for (const values of days.values()) {
    for (const [name, value] of values) {
      const sum = totals.get(name) ?? 0;
      if (name !== "Other" && sum > 0 && sum < total * 0.01) {
        values.delete(name);
        add(values, "Other", value);
      }
    }
  }
}

function creditSeries(payload: Row, group: Grouping): Map<string, string> {
  if (payload.breakdown !== (group === "surface" ? "product" : group)) throw new Error("Unexpected credit breakdown.");
  const series = new Map<string, string>();
  for (const { key, label: name, total } of rows(payload.series)) {
    if (typeof key !== "string" || !key.trim() || series.has(key)) throw new Error("Invalid credit series.");
    if (total !== undefined) amount(total);
    series.set(key, label(name));
  }
  return series;
}

function credits(
  row: Row,
  { family, group }: DailyRequest,
  series: Map<string, string> | undefined,
  values: Values,
): void {
  if (family === "consumer") {
    add(values, category(row.product_surface, group), amount(row.credit_amount));
  } else if (series) {
    for (const [key, value] of Object.entries(object(row.values))) {
      const name = series.get(key);
      if (!name) throw new Error("Missing credit series.");
      add(values, name, amount(value));
    }
  } else if (group === "surface") {
    const premium = object(row.premium_usage_values);
    for (const [surface, value] of Object.entries(object(premium.credit_usage_credits))) {
      add(values, category(surface, group), amount(value));
    }
  } else {
    for (const model of rows(row.models)) {
      if (model.on_demand_credits == null) continue;
      const key = group === "speed" ? (model.speed ?? "Unknown") : model.model;
      add(values, category(key, group), amount(model.on_demand_credits));
    }
  }
}

function messages(row: Row, group: Grouping, values: Values): void {
  let remaining = count(object(row.totals).turns);
  const breakdown = group === "model" ? row.models : row.clients;
  for (const item of rows(breakdown ?? [])) {
    const turns = count(item.turns);
    remaining -= turns;
    if (remaining < 0) throw new Error("Inconsistent turn counts.");
    const name = group === "model" ? category(item.model, group) : (clients.get(label(item.client_id)) ?? "Other");
    add(values, name.toLowerCase() === "codex-auto-review" ? "Other" : name, turns);
  }
  if (remaining) add(values, "Other", remaining);
}

const tokenTypes = [
  ["uncached_text_input_tokens", "Uncached input"],
  ["cached_text_input_tokens", "Cached input"],
  ["text_output_tokens", "Output"],
] as const;

function tokens(row: Row, group: Grouping, values: Values): void {
  for (const item of rows(row.groups ?? row.models)) {
    const components = tokenTypes.filter(([field]) => item[field] != null);
    const total = row.groups != null || item.text_total_tokens == null ? undefined : count(item.text_total_tokens);
    let sum = 0;
    for (const [field, name] of components) {
      const n = count(item[field]);
      sum = count(sum + n);
      if (group === "token_type") add(values, name, n);
    }
    if (!components.length && (group === "token_type" || total === undefined)) {
      throw new Error("Token counts not reported.");
    }
    if (group === "model") {
      let model = item.model;
      if (row.groups != null) {
        if (item.is_other != null && typeof item.is_other !== "boolean") throw new Error("Invalid token group.");
        model = item.is_other ? "Other" : (object(item.dimensions).model ?? "Unknown");
      }
      add(values, category(model, group), total || sum);
    }
  }
}

export function decodeDailyReport(payload: Record<string, unknown>, request: DailyRequest): DailyReport {
  const { kind, family, start, end } = request;
  if (dateKey(start) !== start || dateKey(end) !== end || start > end) throw new Error("Invalid report range.");
  if (payload.group_by != null && payload.group_by !== "day") throw new Error("Expected daily data.");
  const records = rows(payload.data)
    .map((row) => ({ row, date: dateKey(row.date) }))
    .filter(({ date }) => date >= start && date <= end);
  const legacy = kind === "daily" && records.some(({ row }) => row.attribution == null);
  const group = legacy && (request.group === "feature" || request.group === "trigger") ? "surface" : request.group;
  const unit = legacy && payload.units === "credits" ? "credits" : units[kind];
  const series = kind === "credits" && family === "enterprise" ? creditSeries(payload, group) : undefined;
  const onDemand = kind === "credits" && family === "business" && group !== "surface";
  if (kind === "messages" && group !== "model" && group !== "surface") throw new Error("Unsupported message grouping.");
  if (kind === "tokens" && group !== "model" && group !== "token_type") throw new Error("Unsupported token grouping.");

  const days = new Map<string, Values>();
  for (const { row, date } of records) {
    const values = days.get(date) ?? new Map<string, number>();
    switch (kind) {
      case "daily":
        usage(row, group, legacy, values);
        break;
      case "credits":
        credits(row, request, series, values);
        break;
      case "messages":
        messages(row, group, values);
        break;
      case "tokens":
        tokens(row, group, values);
        break;
      case "plugins":
      case "skills": {
        const tools = kind === "plugins" ? row.plugin_usage_overviews : row.skill_usage_overviews;
        for (const tool of rows(tools)) add(values, label(tool.display_name), count(tool.invocation_counts));
        break;
      }
    }
    if (!onDemand || values.size) days.set(date, values);
  }
  if (onDemand && records.length && !days.size) throw new Error("On-demand credits not reported.");
  if (legacy && group === "model" && unit === "relative usage") combineSmallModels(days);
  const validate = kind === "daily" || kind === "credits" ? amount : count;
  return {
    unit,
    group,
    ...(payload.data_freshness_ts == null ? {} : { updatedAt: timestamp(payload.data_freshness_ts) }),
    days: [...days]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, entries]) => ({
        date,
        total: validate([...entries.values()].reduce((sum, value) => sum + value, 0)),
        values: [...entries].map(([label, value]) => ({ label, value })),
      })),
  };
}
