import type { AgentToolResult, Theme, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import {
  asRecord,
  boundedView,
  type ConversationResult,
  conversationView,
  displayDocument,
  displayExcerpt,
  displayHeading,
  displayJson,
  displayLabel,
  displayLine,
  displayQuote,
  expansionHint,
  jobBody,
  jobPayload,
  jobReceipt,
  parseRecord,
  textContent,
} from "./conversation-view.js";
import { MAX_LABEL_LENGTH, previewText } from "./display-snapshot.js";
import { inspectSummary } from "./inspect-view.js";

export type SubagentToolAction = "spawn" | "inspect" | "cancel" | "wait" | "send";

const LABELS = { spawn: "Spawn", inspect: "Inspect", cancel: "Cancel", wait: "Wait", send: "Send" } as const;
const PENDING = {
  spawn: "Starting subagent…",
  inspect: "Inspecting jobs…",
  cancel: "Cancelling job…",
  wait: "Waiting for job or subagent message…",
  send: "Sending message…",
} as const;

export function subagentToolProgress(
  action: SubagentToolAction,
  display?: object,
): AgentToolResult<{ display: object } | undefined> {
  return { content: [{ type: "text", text: PENDING[action] }], details: display ? { display } : undefined };
}

export function subagentToolRenderers(action: SubagentToolAction): ToolRenderers {
  return {
    renderCall(input, theme, context) {
      const args = asRecord(input) ?? {};
      const inputLabel = action === "spawn" ? (args.label ?? args.task) : undefined;
      const fallback =
        typeof inputLabel === "string" ? { label: previewText(inputLabel, MAX_LABEL_LENGTH) } : undefined;
      const heading = boundedView((width) => {
        const display = context.state?.jobLabel ?? fallback;
        if (context.state) context.state.renderedLabel = displayLabel(display);
        return displayHeading(theme, `Subagent · ${LABELS[action]}`, display).render(width);
      });
      if (context.expanded && context.isPartial) return conversationView([heading, ...argumentDetails(theme, args)]);
      return heading;
    },
    renderResult(result, { expanded, isPartial }, theme, context) {
      const display = asRecord(asRecord(result.details)?.display);
      const raw = textContent(result.content);
      const children: Component[] = expanded ? argumentDetails(theme, context.args) : [];
      if (!context.isError && action !== "inspect") {
        const label = displayLabel(display);
        if (context.state) context.state.jobLabel = label ? { label, labelIndex: display?.labelIndex } : undefined;
        if (!expanded && !isPartial && label) {
          const fallback = displayHeading(theme, "Task", display, "muted");
          children.push(boundedView((width) => (context.state?.renderedLabel === label ? [] : fallback.render(width))));
        }
      }
      if (context.isError) {
        children.push(
          displayLine(theme, `${LABELS[action]} failed`, "error"),
          expanded ? displayDocument(theme, raw, "error") : displayLine(theme, raw, "error"),
        );
      } else if (isPartial) {
        return displayLine(theme, PENDING[action], "muted");
      } else {
        const payload = toolPayload(action, result);
        if (!payload) {
          const fallback = action === "inspect" ? "Inspect details unavailable." : raw || "No result returned.";
          children.push(expanded ? displayDocument(theme, raw || "No result returned.") : displayLine(theme, fallback));
        } else {
          const { display: _display, ...metadata } = payload;
          if (action === "inspect") {
            children.push(...inspectSummary(theme, payload, expanded));
          } else if (action === "send") {
            const accepted = payload.accepted === true;
            const args = asRecord(context.args);
            const reply = typeof args?.requestId === "string";
            const duplicate = payload.duplicate === true;
            const status =
              !accepted && duplicate
                ? "duplicate rejected"
                : `${reply ? "Reply" : "Message"} ${accepted ? "accepted" : "not accepted"}${duplicate ? " · duplicate" : ""}`;
            const role = accepted ? "success" : "warning";
            if (expanded) {
              children.unshift(displayLine(theme, `Main → Subagent · ${status}`, role));
            } else {
              children.push(displayLine(theme, status, role));
              if (reply) children.push(displayQuote(theme, display?.question));
              children.push(displayExcerpt(theme, "", args?.message, context.outputPad));
            }
          } else if (!expanded || action !== "wait") {
            const job = jobPayload(payload);
            if (job)
              children.push(
                jobReceipt(theme, job, context.outputPad, action === "wait" ? context.durationMs : undefined),
              );
          }
          if (expanded) {
            const job = action === "wait" && jobPayload(metadata);
            if (job) {
              const { result: _result, error: _error, limitations: _limitations, ...fields } = job;
              children.push(displayJson(theme, fields), jobBody(theme, job));
            } else {
              children.push(displayJson(theme, metadata));
            }
          }
        }
      }
      if (!expanded) children.push(expansionHint(theme, context));
      return conversationView(children);
    },
  };
}

function argumentDetails(theme: Theme, input: unknown): Component[] {
  const children: Component[] = [];
  for (const [key, value] of Object.entries(asRecord(input) ?? {})) {
    if (typeof value === "string") {
      children.push(displayDocument(theme, `${key}: ${value}`, "muted"));
    } else if (value !== undefined) {
      children.push(displayLine(theme, `${key}:`, "muted"), displayJson(theme, value));
    }
  }
  return children;
}

function toolPayload(action: SubagentToolAction, result: ConversationResult): Record<string, unknown> | undefined {
  for (const value of [result.details, parseRecord(textContent(result.content))]) {
    const record = asRecord(value);
    if (!record) continue;
    if (action === "inspect") {
      if (Array.isArray(record.jobs) && record.jobs.every((job) => jobPayload(job))) return record;
    } else if (action === "send") {
      if (typeof record.requestId === "string" && typeof record.accepted === "boolean") return record;
    } else if (jobPayload(record)) {
      return record;
    }
  }
  return undefined;
}
