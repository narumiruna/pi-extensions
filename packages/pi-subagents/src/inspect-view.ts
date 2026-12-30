import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, visibleWidth } from "@earendil-works/pi-tui";
import {
  asRecord,
  boundedView,
  displayLine,
  type JobPayload,
  jobPayload,
  stateLabel,
  stateRole,
} from "./conversation-view.js";
import { isFailureCategory, MAX_LABEL_LENGTH, previewText } from "./display-snapshot.js";
import { fitLabel, formatDuration, labelSuffix } from "./display-text.js";
import type { SubagentJobState } from "./types.js";

const PREVIEW_ROWS = 5;
const PRIORITY = { failed: 0, timed_out: 1, partial: 2, running: 3, queued: 3, completed: 4, cancelled: 5 };

function milliseconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function displayJobs(display: unknown) {
  const entries = asRecord(display)?.jobs;
  const byId = new Map<string, Record<string, unknown> | undefined>();
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const item = asRecord(entry);
      if (typeof item?.jobId === "string") byId.set(item.jobId, byId.has(item.jobId) ? undefined : item);
    }
  }
  return byId;
}

function safeLabel(label: unknown, labelIndex: unknown, job: JobPayload): string | undefined {
  if (
    typeof label !== "string" ||
    !label ||
    previewText(label) !== label ||
    !visibleWidth(label) ||
    Array.from(label).length > MAX_LABEL_LENGTH + labelSuffix(label, labelIndex).length
  ) {
    return undefined;
  }
  const privateFields = [job.jobId, job.task, job.result, job.error, job.resultSummary, job.errorSummary];
  for (const value of privateFields) {
    if (typeof value === "string" && (label === value || (value.length > 3 && label.includes(value)))) return undefined;
  }
  return label;
}

function preview(job: JobPayload, index: number, item: Record<string, unknown> | undefined) {
  const { state } = job;
  const start = milliseconds(job.startedAt) ?? milliseconds(job.createdAt);
  const finish = milliseconds(job.finishedAt);
  const snapshot = milliseconds(item?.elapsedMs);
  const elapsed =
    snapshot ?? (finish !== undefined && start !== undefined && finish >= start ? finish - start : undefined);
  const reason = item?.reason;
  const exception = state === "failed" || state === "timed_out" || state === "partial";
  const detail = exception && isFailureCategory(reason) ? reason : elapsed !== undefined ? formatDuration(elapsed) : "";
  const label = (snapshot !== undefined && safeLabel(item?.label, item?.labelIndex, job)) || `Job #${index + 1}`;
  const active = state === "running" || state === "queued";
  const rank = active ? (snapshot ?? -(start ?? Number.MAX_SAFE_INTEGER)) : (finish ?? start ?? 0);
  return { state, label, labelIndex: item?.labelIndex, detail, rank };
}

function previewRow(theme: Theme, { state, label, labelIndex, detail }: ReturnType<typeof preview>): Component {
  const name = stateLabel(state);
  const prefix = `${name.charAt(0).toUpperCase()}${name.slice(1)}`.padEnd(10);
  const suffix = detail ? ` · ${detail}` : "";
  return boundedView((width) => {
    const available = width - prefix.length - visibleWidth(suffix);
    if (available < 1) return [theme.fg(stateRole(state), prefix + label)];
    const title = fitLabel(label, available, labelIndex);
    const padding = Math.min(width, 54) - visibleWidth(prefix + title + suffix);
    const gap = suffix && padding > 0 ? " ".repeat(padding) : "";
    return [theme.fg(stateRole(state), prefix + title + gap + suffix)];
  });
}

function counts(theme: Theme, jobs: { state: SubagentJobState }[], hidden = false): Component {
  const totals = new Map<SubagentJobState, number>();
  for (const { state } of jobs) totals.set(state, (totals.get(state) ?? 0) + 1);
  const parts = Array.from(totals, ([state, count]) => `${count} ${stateLabel(state)}`);
  if (!hidden) parts.unshift(`${jobs.length} job${jobs.length === 1 ? "" : "s"}`);
  return boundedView((width) => {
    const lines: string[] = [];
    let line = (hidden ? "More: " : "") + parts[0];
    for (const part of parts.slice(1)) {
      const next = `${line} · ${part}`;
      if (visibleWidth(next) <= width) line = next;
      else {
        lines.push(line);
        line = `  ${part}`;
      }
    }
    return [...lines, line].map((text) => theme.fg(hidden ? "muted" : "toolOutput", text));
  });
}

export function inspectSummary(theme: Theme, payload: Record<string, unknown>, expanded: boolean): Component[] {
  const display = displayJobs(payload.display);
  const jobs = (payload.jobs as unknown[])
    .map(jobPayload)
    .filter((job) => job !== undefined)
    .map((job, index) => preview(job, index, display.get(job.jobId)))
    .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.rank - a.rank);
  const children = [jobs.length ? counts(theme, jobs) : displayLine(theme, "No retained jobs.", "muted")];
  if (!expanded) {
    for (const job of jobs.slice(0, PREVIEW_ROWS)) children.push(previewRow(theme, job));
    if (jobs.length > PREVIEW_ROWS) children.push(counts(theme, jobs.slice(PREVIEW_ROWS), true));
  }
  const omitted = asRecord(payload.omitted)?.jobs;
  if (typeof omitted === "number" && Number.isSafeInteger(omitted) && omitted > 0) {
    children.push(displayLine(theme, `${omitted} no longer retained`, "muted"));
  }
  return children;
}
