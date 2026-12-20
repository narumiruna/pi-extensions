import { array, category, object, timestamp } from "./codex-history-data.js";

export interface PlanHistory {
  asOf?: number;
  coverageStart?: number;
  coverageComplete: boolean;
  approximate: boolean;
  fiveHour: PlanPeriod[];
  weekly: PlanPeriod[];
}

export interface PlanPeriod {
  windowMinutes: 300 | 10_080;
  start: number;
  end: number;
  accountingComplete: boolean;
  usedPercent?: number;
  breakdowns: { title: string; rows: { label: string; percent: number }[] }[];
}

const dimensions = new Map<string, { title: string; group: "model" | "surface" | "feature" | "trigger" }>([
  ["model", { title: "Model", group: "model" }],
  ["surface", { title: "Surface", group: "surface" }],
  ["thread_source", { title: "Thread source", group: "feature" }],
  ["turn_trigger", { title: "Turn trigger (Tasks only)", group: "trigger" }],
]);

function check(condition: boolean): asserts condition {
  if (!condition) throw new Error("Invalid plan history.");
}

function percent(basisPoints: unknown): number {
  check(typeof basisPoints === "number" && Number.isFinite(basisPoints));
  return basisPoints / 100;
}

function decodeBreakdowns(value: unknown): PlanPeriod["breakdowns"] {
  const breakdowns: PlanPeriod["breakdowns"] = [];
  for (const entry of array(value ?? [])) {
    const group = object(entry);
    check(typeof group.dimension === "string");
    const dimension = dimensions.get(group.dimension);
    if (!dimension) continue;
    const rows = array(group.rows).map((item) => {
      const row = object(item);
      return { label: category(row.key, dimension.group), percent: percent(row.basis_points) };
    });
    if (rows.length) breakdowns.push({ title: dimension.title, rows });
  }
  return breakdowns;
}

export function decodePlanHistory(payload: Record<string, unknown>): PlanHistory {
  const { data_as_of, coverage_start, coverage_complete, approximate = true, boundary_tolerance_seconds } = payload;
  const periods = array(payload.periods);
  check(periods.length <= 1_000 && typeof coverage_complete === "boolean" && typeof approximate === "boolean");
  if (boundary_tolerance_seconds != null) {
    check(
      typeof boundary_tolerance_seconds === "number" &&
        Number.isInteger(boundary_tolerance_seconds) &&
        boundary_tolerance_seconds >= 0 &&
        boundary_tolerance_seconds <= 0xffff_ffff,
    );
  }
  const report: PlanHistory = {
    asOf: data_as_of == null ? undefined : timestamp(data_as_of),
    coverageStart: coverage_start == null ? undefined : timestamp(coverage_start),
    coverageComplete: coverage_complete,
    approximate,
    fiveHour: [],
    weekly: [],
  };

  const ids = new Set<string>();
  for (const entry of periods) {
    const period = object(entry);
    const { id, window_minutes, accounting_complete, used_basis_points } = period;
    check(typeof id === "string" && id.trim() !== "" && !ids.has(id));
    ids.add(id);
    check(window_minutes === 300 || window_minutes === 10_080);
    check(typeof period.plan_type === "string" && typeof accounting_complete === "boolean");
    const start = timestamp(period.starts_at);
    const end = timestamp(period.ends_at);
    check(start < end);
    const usedPercent = used_basis_points == null ? undefined : percent(used_basis_points);
    const breakdowns = decodeBreakdowns(period.breakdowns);
    if (report.asOf === undefined) continue;
    const window = window_minutes === 300 ? report.fiveHour : report.weekly;
    window.push({
      windowMinutes: window_minutes,
      start,
      end,
      accountingComplete: accounting_complete,
      usedPercent,
      breakdowns,
    });
  }
  for (const window of [report.fiveHour, report.weekly]) window.sort((a, b) => b.start - a.start);
  return report;
}

function utc(time: number): string {
  return new Date(time)
    .toISOString()
    .replace("T", " ")
    .replace(/(?:\.000)?Z$/u, " UTC");
}

export function planSummary(report: PlanHistory): string[] {
  if (report.asOf === undefined) return ["No snapshot time reported. Plan periods cannot be shown."];
  const lines = [`Usage as of ${utc(report.asOf)}`];
  if (report.coverageStart !== undefined) lines.push(`Available since ${utc(report.coverageStart)}`);
  lines.push(report.coverageComplete ? "Coverage: complete" : "Coverage: incomplete. Some periods may be missing.");
  if (report.approximate) lines.push("Amounts and times are approximate. Recent usage may be delayed.");
  return lines;
}

function current({ asOf }: PlanHistory, { start, end }: PlanPeriod): boolean {
  return asOf !== undefined && start <= asOf && asOf < end;
}

function formatPercent(value: number | undefined): string {
  return value === undefined ? "unknown" : `${Number(value.toPrecision(12))}%`;
}

export function periodLabel(report: PlanHistory, period: PlanPeriod): string {
  const start = new Date(period.start).toISOString();
  const end = new Date(period.end).toISOString();
  const year = new Date(report.asOf ?? period.start).toISOString().slice(0, 5);
  const offset = start.startsWith(year) && end.startsWith(year) ? 5 : 0;
  const sameDay = start.slice(0, 10) === end.slice(0, 10);
  const from = start.slice(offset, 16).replace("T", " ");
  const to = end.slice(sameDay ? 11 : offset, 16).replace("T", " ");
  const active = current(report, period) ? " current" : "";
  const incomplete = period.accountingComplete ? "" : " incomplete";
  return `${from}–${to} UTC  ${formatPercent(period.usedPercent)}${active}${incomplete}`;
}

export function periodDetails(report: PlanHistory, period: PlanPeriod): string[] {
  const window = period.windowMinutes === 300 ? "5-hour" : "Weekly";
  const lines = [
    `${window} usage: ${formatPercent(period.usedPercent)}${current(report, period) ? " (current at last update)" : ""}`,
    `Start: ${utc(period.start)}`,
    `End: ${utc(period.end)}`,
  ];
  if (!period.accountingComplete) lines.push("Accounting incomplete. Some usage may be missing.");
  lines.push(...planSummary(report));
  if (!period.breakdowns.length) lines.push("No breakdown available for this period.");
  else {
    lines.push("Percentages use the full allowance for this period.");
    for (const group of period.breakdowns) {
      lines.push(group.title);
      for (const row of group.rows) lines.push(`  ${row.label}: ${formatPercent(row.percent)}`);
    }
  }
  return lines;
}
