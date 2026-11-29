import type { Theme } from "@earendil-works/pi-coding-agent";
import { type Component, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { hardWrapTerminalDocument, sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";
import type { ActivityRow, ActivitySnapshot } from "./activity.js";
import type { SubagentJobState } from "./types.js";

export type ActivityCardSnapshot = ActivitySnapshot & { jobId: string; state: SubagentJobState };

interface ActivityCardOptions {
  getSnapshot: () => ActivityCardSnapshot | undefined;
  theme: Theme;
  isExpanded: () => boolean;
  toggleCard: () => void;
  isRowExpanded: (id: number) => boolean;
  toggleRow: (id: number) => void;
}

interface Disclosure {
  jobId: string;
  rowId?: number;
  x: number;
  y: number;
}

export function createActivityCard(options: ActivityCardOptions): Component {
  let renderedWidth = 0;
  let hitRows = new Map<number, Disclosure>();
  let pressed: Disclosure | undefined;
  return {
    render(width) {
      const snapshot = options.getSnapshot();
      if (width !== renderedWidth) pressed = undefined;
      renderedWidth = width;
      hitRows = new Map();
      if (!snapshot) return [];
      if (width <= 0) return [""];

      const expanded = options.isExpanded();
      const header = renderHeading(snapshot, expanded, options.theme, width);
      const lines = [header.line];
      hitRows.set(0, { jobId: snapshot.jobId, x: header.x, y: 0 });
      if (!expanded) return lines;
      const rows = recentActivityRows(snapshot);
      for (const row of rows) {
        const rendered = renderActivityRow(row, options.theme, width, options.isRowExpanded(row.id));
        hitRows.set(lines.length, { jobId: snapshot.jobId, rowId: row.id, x: rendered.x, y: lines.length });
        lines.push(rendered.heading, ...rendered.detail);
      }
      if (rows.length === 0) lines.push(options.theme.fg("muted", truncateToWidth("  No activity yet.", width)));
      return lines;
    },
    invalidate() {
      hitRows.clear();
      pressed = undefined;
    },
    handleMouse(event) {
      if (event.type !== "press" && event.type !== "click") return;
      const target = event.width === renderedWidth ? hitRows.get(event.y) : undefined;
      const previous = pressed;
      pressed = undefined;
      if (event.button !== "left" || event.shift || event.alt || event.ctrl || target?.x !== event.x) return;
      const snapshot = options.getSnapshot();
      if (!snapshot || snapshot.jobId !== target.jobId) return;
      if (
        target.rowId !== undefined &&
        (!options.isExpanded() || !recentActivityRows(snapshot).some((row) => row.id === target.rowId))
      ) {
        return;
      }
      if (event.type === "press") {
        pressed = target;
        return { handled: true, render: false };
      }
      if (
        previous?.jobId !== target.jobId ||
        previous.rowId !== target.rowId ||
        previous.x !== target.x ||
        previous.y !== target.y
      ) {
        return;
      }
      if (target.rowId === undefined) options.toggleCard();
      else options.toggleRow(target.rowId);
      return { handled: true, render: true };
    },
  };
}

export function recentActivityRows(snapshot: ActivitySnapshot): readonly ActivityRow[] {
  return snapshot.rows.slice(-10);
}

function renderHeading(snapshot: ActivityCardSnapshot, expanded: boolean, theme: Theme, width: number) {
  const jobId = singleLine(snapshot.jobId);
  const name = jobId ? `Subagent · ${jobId}` : "Subagent";
  const marker = theme.fg("accent", expanded ? "▾" : "▸");
  const framed = visibleWidth(`${name} · ${snapshot.state}`) + 6 <= width;
  const space = width - (framed ? 6 : 2);
  const label = statusLabel(name, snapshot.state, theme, space, "Subagent");
  const tools = expanded ? "" : snapshot.runningTools.map(singleLine).filter(Boolean).join(", ");
  const toolSpace = space - visibleWidth(label) - 3;
  const summary = tools && toolSpace > 0 ? theme.fg("muted", ` · ${truncateToWidth(tools, toolSpace, "…")}`) : "";
  const heading = label ? `${marker} ${label}${summary}` : marker;
  if (!framed) return { line: heading, x: 0 };
  const trailing = Math.max(0, width - visibleWidth(heading) - 3);
  return { line: `${theme.fg("borderMuted", "─")} ${heading} ${theme.fg("borderMuted", "─".repeat(trailing))}`, x: 2 };
}

export function renderActivityRow(row: ActivityRow, theme: Theme, width: number, expanded: boolean, selected = false) {
  if (width <= 0) return { heading: "", detail: [], x: 0 };
  const x = width >= 4 ? 2 : 0;
  const cursor = selected && x > 0 ? theme.fg("accent", "→ ") : " ".repeat(x);
  const marker = theme.fg("accent", expanded ? "▾" : "▸");
  const disclosure = `${cursor}${selected && x === 0 ? theme.bg("selectedBg", marker) : marker}`;
  const headingSpace = Math.max(0, width - x - 2);
  const indent = Math.min(6, Math.max(0, width - 2));
  const bodyPrefix = " ".repeat(indent);
  const wrap = (value: string) => hardWrapTerminalDocument(value, width - indent);
  const detail: string[] = [];
  let label: string;
  if (row.kind === "text") {
    if (expanded) {
      const body = hardWrapTerminalDocument(
        row.text,
        headingSpace > 0 ? Math.min(headingSpace, width - indent) : width - indent,
      );
      label = headingSpace > 0 ? (body.shift() ?? "") : "";
      detail.push(...body.map((line) => `${bodyPrefix}${theme.fg("text", line)}`));
    } else {
      const [first, ...rest] = sanitizeTerminalDocument(row.text).split("\n");
      const preview = first.trim().replace(/\s+/gu, " ");
      const extra = rest.length > 0 || row.truncated;
      label = extra
        ? `${truncateToWidth(preview, headingSpace - 1, "")}…`
        : truncateToWidth(preview || "Assistant text", headingSpace, "…");
    }
  } else {
    const name = singleLine(row.name) || "Tool";
    const truncated = !expanded && row.truncated && headingSpace > visibleWidth(row.state) ? "…" : "";
    label = statusLabel(name, row.state, theme, headingSpace - visibleWidth(truncated)) + truncated;
    if (expanded) {
      const args = row.args ? sanitizeTerminalDocument(row.args) : "";
      const result = row.result ? sanitizeTerminalDocument(row.result) : "";
      if (args.trim()) appendSection("Arguments:", args);
      if (result.trim()) {
        appendSection(row.state === "running" || row.state === "interrupted" ? "Partial result:" : "Result:", result);
      }
    }
  }
  if (expanded && row.truncated)
    detail.push(...wrap("[truncated]").map((line) => `${bodyPrefix}${theme.fg("warning", line)}`));
  return {
    heading: `${disclosure}${headingSpace > 0 && label ? ` ${label}` : ""}`,
    detail,
    x,
  };

  function appendSection(title: string, value: string) {
    detail.push(
      ...wrap(title).map((line) => `${bodyPrefix}${theme.fg("muted", line)}`),
      ...wrap(value).map((line) => `${bodyPrefix}${theme.fg("text", line)}`),
    );
  }
}

function statusLabel(name: string, state: string, theme: Theme, width: number, primary = "") {
  if (width <= 0) return "";
  const stateRole =
    state === "completed"
      ? "success"
      : state === "failed" || state === "timed_out"
        ? "error"
        : state === "partial" || state === "interrupted" || state === "cancelled"
          ? "warning"
          : "muted";
  const status = theme.fg(stateRole, truncateToWidth(state, width, ""));
  const nameWidth = width - visibleWidth(state) - 3;
  if (nameWidth < (primary ? visibleWidth(primary) : 1)) return status;
  const label = primary && nameWidth < visibleWidth(primary) + 5 ? primary : name;
  return `${theme.fg("text", truncateToWidth(label, nameWidth, "…"))}${theme.fg("muted", " · ")}${status}`;
}

function singleLine(value: string): string {
  return sanitizeTerminalDocument(value).replace(/\s+/gu, " ").trim();
}
