import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Box, type Component } from "@earendil-works/pi-tui";
import {
  asRecord,
  boundedView,
  completionSummary,
  displayDocument,
  displayExcerpt,
  displayHeading,
  displayLabel,
  displayLine,
  expansionHint,
  jobBody,
  jobPayload,
  parseRecord,
  stateLabel,
  stateRole,
  textContent,
} from "./conversation-view.js";

export const COMPLETION_MESSAGE_TYPE = "pi-subagents-completion";
export const BROKER_MESSAGE_TYPE = "pi-subagents-message";
const COMPLETION_PREFIX = "Subagent job completion:\n";

type BrokerDetails = { kind: "request" | "response"; jobId: string; requestId: string; display?: unknown };

function brokerDetails(value: unknown): BrokerDetails | undefined {
  const details = asRecord(value);
  return details &&
    (details.kind === "request" || details.kind === "response") &&
    typeof details.jobId === "string" &&
    typeof details.requestId === "string"
    ? (details as BrokerDetails)
    : undefined;
}

function legacyBrokerDetails(content: string): BrokerDetails | undefined {
  const [type, protocol, request, job] = content.split("\n", 4);
  if (
    protocol !== "Protocol: pi-subagents:main-message:v1" ||
    !request?.startsWith("Request ID: ") ||
    !job?.startsWith("Job ID: ")
  )
    return undefined;
  const kind =
    type === "Message Type: SUBAGENT_REQUEST"
      ? "request"
      : type === "Message Type: SUBAGENT_RESPONSE"
        ? "response"
        : undefined;
  return brokerDetails({ kind, requestId: request.slice("Request ID: ".length), jobId: job.slice("Job ID: ".length) });
}

function createMessageBox(children: Component[], outputPad: number, background: (text: string) => string): Component {
  return boundedView(
    (width) => {
      const padding = Number.isFinite(outputPad) ? Math.max(0, Math.floor(outputPad)) : 0;
      const box = new Box(Math.min(padding, Math.floor((width - 1) / 2)), 1, background);
      for (const child of children) box.addChild(child);
      return box.render(width);
    },
    () => {
      for (const child of children) child.invalidate();
    },
  );
}

export function registerMessageRenderers(pi: ExtensionAPI): void {
  pi.registerMessageRenderer(COMPLETION_MESSAGE_TYPE, (message, options, theme) => {
    const content = textContent(message.content);
    const payload =
      jobPayload(message.details) ??
      jobPayload(
        parseRecord(content.startsWith(COMPLETION_PREFIX) ? content.slice(COMPLETION_PREFIX.length) : content),
      );
    const label = displayLabel(payload?.display);
    const children = [
      displayHeading(theme, label ? "Subagent" : "Subagent job completion", payload?.display, "customMessageLabel"),
    ];
    if (payload)
      children.push(
        options.expanded
          ? displayDocument(theme, `${payload.jobId} · ${stateLabel(payload.state)}`, stateRole(payload.state))
          : completionSummary(theme, payload, options.outputPad),
      );
    if (options.expanded) {
      children.push(payload ? jobBody(theme, payload) : displayDocument(theme, content, "customMessageText"));
    } else {
      children.push(expansionHint(theme, options));
    }
    return createMessageBox(children, options.outputPad, (text) => theme.bg("customMessageBg", text));
  });

  pi.registerMessageRenderer(BROKER_MESSAGE_TYPE, (message, options, theme) => {
    const content = textContent(message.content);
    const stored = brokerDetails(message.details);
    const envelope = legacyBrokerDetails(content);
    const details = stored ?? envelope;
    const display = asRecord(stored?.display);
    const label = displayLabel(display);
    const title = label ? "Subagent" : details ? `Subagent ${details.kind}` : "Subagent message";
    const children = [displayHeading(theme, title, display, "customMessageLabel")];
    if (options.expanded) {
      if (stored && (stored.jobId !== envelope?.jobId || stored.requestId !== envelope.requestId)) {
        children.push(displayDocument(theme, `Request ID: ${stored.requestId}\nJob ID: ${stored.jobId}`, "muted"));
      }
      children.push(displayDocument(theme, content, "customMessageText"));
    } else {
      if (details) {
        const reply = details.kind === "response";
        children.push(
          displayLine(
            theme,
            `Subagent → Main · ${reply ? "response received" : "needs reply"}`,
            reply ? "accent" : "warning",
          ),
        );
        if (reply) children.push(displayExcerpt(theme, "Q: ", display?.question, options.outputPad, "muted"));
        children.push(
          displayExcerpt(theme, reply ? "A: " : "Q: ", display?.message, options.outputPad, "customMessageText"),
        );
      }
      children.push(expansionHint(theme, options));
    }
    return createMessageBox(children, options.outputPad, (text) => theme.bg("customMessageBg", text));
  });
}
