import { getMarkdownTheme, type KeybindingHints, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Markdown,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { hardWrapTerminalDocument, sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";
import { previewText } from "./display-snapshot.js";
import { fitLabel, formatDuration } from "./display-text.js";
import { JOB_STATES, type SubagentJobState } from "./types.js";

export interface ConversationResult {
  content: readonly { type: string; text?: string }[];
  details?: unknown;
}

export type JobPayload = Record<string, unknown> & { jobId: string; state: SubagentJobState };

export function boundedView(
  render: (width: number) => readonly string[],
  invalidate: () => void = () => {},
): Component {
  return {
    render(width) {
      if (!Number.isFinite(width) || width < 1) return [];
      const columns = Math.floor(width);
      return render(columns).map((line) => truncateToWidth(line, columns, ""));
    },
    invalidate,
  };
}

export function conversationView(children: Component[]): Component {
  return boundedView(
    (width) => children.flatMap((child) => child.render(width)),
    () => {
      for (const child of children) child.invalidate();
    },
  );
}

export function displayQuote(theme: Theme, value: unknown): Component {
  const text = typeof value === "string" ? previewText(value) : "";
  const prefix = "│ ";
  return boundedView((width) => {
    const room = width - visibleWidth(prefix);
    const clipped = visibleWidth(text) > room;
    const body = clipped ? sliceByColumn(text, 0, room - 1, true) : text;
    if (!visibleWidth(body.replace(/\s/gu, ""))) return [];
    return [theme.fg("muted", `${prefix}${body}${clipped ? "…" : ""}`)];
  });
}

export function displayExcerpt(
  theme: Theme,
  prefix: string,
  value: unknown,
  outputPad: number,
  role: ThemeColor = "toolOutput",
): Component {
  const text = typeof value === "string" ? previewText(value) : "";
  return boundedView((width) => {
    if (!text) return [];
    const indent = visibleWidth(prefix);
    const room = Math.max(1, width - indent);
    const maxLines = width + 2 * outputPad < 72 ? 2 : 1;
    const lines = wrapTextWithAnsi(text, room);
    return lines.slice(0, maxLines).map((line, index) => {
      const more = index === maxLines - 1 && lines.length > maxLines;
      const body = more ? `${truncateToWidth(line, room - 1, "")}…` : line;
      return theme.fg(role, (index === 0 ? prefix : " ".repeat(indent)) + body);
    });
  });
}

export function displayLabel(display: unknown): string {
  const label = asRecord(display)?.label;
  return typeof label === "string" ? previewText(label) : "";
}

export function displayLine(theme: Theme, text: string, role: ThemeColor = "toolOutput"): Component {
  const safe = previewText(text);
  return boundedView((width) => [theme.fg(role, truncateToWidth(safe, width, "…"))]);
}

export function displayHeading(
  theme: Theme,
  title: string,
  display: unknown,
  role: ThemeColor = "toolTitle",
): Component {
  const safeTitle = previewText(title);
  const safeDetail = displayLabel(display);
  const labelIndex = asRecord(display)?.labelIndex;
  return boundedView((width) => [
    truncateToWidth(
      theme.fg(role, theme.bold(safeTitle)) +
        (safeDetail
          ? theme.fg("muted", ` · ${fitLabel(safeDetail, width - visibleWidth(safeTitle) - 3, labelIndex)}`)
          : ""),
      width,
      "…",
    ),
  ]);
}

export function displayDocument(theme: Theme, text: string, role: ThemeColor = "toolOutput"): Component {
  const safe = sanitizeTerminalDocument(text);
  return boundedView((width) => hardWrapTerminalDocument(safe, width).map((line) => theme.fg(role, line)));
}

export function displayJson(theme: Theme, value: unknown): Component {
  const text = JSON.stringify(
    value,
    (_key, item) => (typeof item === "string" ? sanitizeTerminalDocument(item) : item),
    2,
  );
  return displayDocument(theme, text ?? "");
}

export function displayMarkdown(theme: Theme, text: string, role: ThemeColor = "toolOutput"): Component {
  const safe = sanitizeTerminalDocument(text);
  const markdown = new Markdown(safe, 0, 0, getMarkdownTheme(), { color: (value) => theme.fg(role, value) });
  return boundedView(
    (width) => markdown.render(width),
    () => markdown.invalidate(),
  );
}

export function expansionHint(theme: Theme, hints: Partial<KeybindingHints>): Component {
  const key = hints.keyText?.("app.tools.expand");
  return conversationView(key ? [displayLine(theme, `(${key} to expand)`, "muted")] : []);
}

export function textContent(content: string | ConversationResult["content"]): string {
  return typeof content === "string"
    ? content
    : content
        .filter((part) => part.type === "text" && typeof part.text === "string")
        .map((part) => part.text)
        .join("\n");
}

export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseRecord(text: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

export function jobPayload(value: unknown): JobPayload | undefined {
  const record = asRecord(value);
  if (!record || typeof record.jobId !== "string" || !JOB_STATES.some((state) => state === record.state))
    return undefined;
  if (["result", "error"].some((key) => record[key] !== undefined && typeof record[key] !== "string")) return undefined;
  if (
    record.limitations !== undefined &&
    (!Array.isArray(record.limitations) || record.limitations.some((value) => typeof value !== "string"))
  )
    return undefined;
  if (["timedOut", "interrupted"].some((key) => record[key] !== undefined && typeof record[key] !== "boolean"))
    return undefined;
  return record as JobPayload;
}

export function stateLabel(state: SubagentJobState): string {
  return state === "timed_out" ? "timed out" : state;
}

export function stateRole(state: SubagentJobState): ThemeColor {
  switch (state) {
    case "completed":
      return "success";
    case "failed":
    case "timed_out":
      return "error";
    case "partial":
    case "cancelled":
      return "warning";
    case "running":
      return "accent";
    case "queued":
      return "muted";
  }
}

function duration(value: unknown): string | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? formatDuration(value) : undefined;
}

function errorPreview(theme: Theme, job: JobPayload, outputPad: number): Component {
  const redundant = job.state === "timed_out" && job.error === "Subagent execution timed out.";
  return displayExcerpt(theme, "! ", redundant ? undefined : job.error, outputPad, "error");
}

export function jobReceipt(theme: Theme, job: JobPayload, outputPad: number, waitDuration?: number): Component {
  const display = asRecord(job.display);
  const waited = duration(display?.waitedMs) ?? duration(waitDuration);
  const elapsed = duration(display?.elapsedMs);
  const active = job.state === "queued" || job.state === "running";
  const endedEarly = job.timedOut || job.interrupted;
  const showClocks = endedEarly || job.state === "timed_out";
  const state = job.state === "timed_out" ? "Job timed out · stopped" : stateLabel(job.state);
  const parts = [active && endedEarly ? `Still ${state}` : state];
  if (job.timedOut) parts.push("wait timed out");
  if (job.interrupted) parts.push("message arrived");
  if (!showClocks && waited) parts.push(`waited ${waited}`);
  if (Array.isArray(job.limitations) && job.limitations.length) {
    parts.push(`${job.limitations.length} limitation${job.limitations.length === 1 ? "" : "s"}`);
  }
  const children = [
    displayExcerpt(theme, "", parts.join(" · "), outputPad, active && endedEarly ? "warning" : stateRole(job.state)),
  ];
  if (showClocks) {
    const clocks = [waited && `Waited ${waited}`, elapsed && `job age ${elapsed}`].filter(Boolean);
    if (clocks.length) children.push(displayLine(theme, clocks.join(" · "), "muted"));
  }
  children.push(errorPreview(theme, job, outputPad));
  return conversationView(children);
}

export function completionSummary(theme: Theme, job: JobPayload, outputPad: number): Component {
  const elapsed = duration(asRecord(job.display)?.elapsedMs);
  const children = [
    displayLine(theme, [stateLabel(job.state), elapsed].filter(Boolean).join(" · "), stateRole(job.state)),
    errorPreview(theme, job, outputPad),
  ];
  if (Array.isArray(job.limitations) && job.limitations.length) {
    const [first, ...more] = job.limitations;
    const reason = first === "Child output was truncated to runtime limits." ? "Output truncated" : first;
    children.push(
      displayExcerpt(theme, "! ", `${more.length ? `(+${more.length} more) ` : ""}${reason}`, outputPad, "warning"),
    );
  }
  if (displayLabel(job.display) && elapsed) children.push(displayExcerpt(theme, "› ", job.result, outputPad));
  return conversationView(children);
}

export function jobBody(theme: Theme, payload: JobPayload): Component {
  const children: Component[] = [];
  if (typeof payload.error === "string" && payload.error) {
    children.push(displayDocument(theme, `Error: ${payload.error}`, "error"));
  }
  if (Array.isArray(payload.limitations)) {
    for (const limitation of payload.limitations) {
      if (typeof limitation === "string") children.push(displayDocument(theme, `Limitation: ${limitation}`, "warning"));
    }
  }
  if (typeof payload.result === "string" && payload.result) children.push(displayMarkdown(theme, payload.result));
  return conversationView(children);
}
