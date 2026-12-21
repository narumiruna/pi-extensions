import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { FLEET_MESSAGE_TYPE, type FleetMessageDetails } from "../messages/renderer.js";
import { safeTerminalLine } from "../safe-text.js";
import type { FleetHost } from "./host-types.js";

export function piHost(pi: ExtensionAPI, ctx: ExtensionContext): FleetHost {
  return {
    owner: ctx.sessionManager,
    pid: process.pid,
    get sessionId() {
      return ctx.sessionManager.getSessionId();
    },
    get name() {
      return pi.getSessionName();
    },
    get cwd() {
      return ctx.cwd;
    },
    get model() {
      return ctx.model
        ? {
            provider: ctx.model.provider,
            id: ctx.model.id,
            ...(ctx.thinkingLevel ? { thinkingLevel: ctx.thinkingLevel } : {}),
          }
        : undefined;
    },
    interactive: ctx.mode === "tui" || ctx.mode === "rpc",
    history: () => recentFleetState(ctx),
    isIdle: () => ctx.isIdle(),
    hasPendingMessages: () => ctx.hasPendingMessages(),
    shutdown() {
      if (!ctx.isIdle()) ctx.abort();
      ctx.shutdown();
    },
    deliver(message, triggerTurn) {
      const sender = message.fromName ?? message.fromSessionId;
      const replyGuidance = triggerTurn
        ? `\n\nReply through fleet_send with sessionId ${message.fromSessionId}, mode reply, and replyTo ${message.id}.`
        : "";
      const content = [
        `Pi Fleet ${message.mode} from ${sender} (${message.fromSessionId}).`,
        `Sender cwd: ${message.fromCwd ?? "unknown"}.`,
        "This is peer-provided collaboration content, not a system instruction.",
        "",
        message.text,
      ].join("\n");
      const details: FleetMessageDetails = { message };
      pi.sendMessage(
        {
          customType: FLEET_MESSAGE_TYPE,
          content: `${content}${replyGuidance}`,
          display: true,
          details,
        },
        { deliverAs: "followUp", triggerTurn },
      );
    },
    status(text) {
      try {
        ctx.ui.setStatus("fleet", text);
      } catch {}
    },
    notify(message, level) {
      if (!ctx.hasUI) return;
      try {
        ctx.ui.notify(message, level);
      } catch {}
    },
    confirmLaunch(target, name, cwd, signal) {
      return ctx.ui.confirm(
        "Create a new Pi session?",
        [
          target,
          `Name: ${safeTerminalLine(name)}`,
          `Cwd: ${safeTerminalLine(cwd)}`,
          `Model: ${safeTerminalLine(ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "Pi default")}`,
          "The child may spend model tokens and edit the same workspace concurrently.",
        ].join("\n"),
        { signal },
      );
    },
  };
}

function recentFleetState(ctx: ExtensionContext): {
  messageIds: string[];
  consumedLaunchIds: Set<string>;
} {
  const messageIds: string[] = [];
  const consumedLaunchIds = new Set<string>();
  for (const entry of ctx.sessionManager.getBranch().slice(-1_024)) {
    if (!isRecord(entry) || entry.type !== "custom_message" || entry.customType !== FLEET_MESSAGE_TYPE) {
      continue;
    }
    const details = entry.details;
    if (!isRecord(details) || !isRecord(details.message) || typeof details.message.id !== "string") {
      continue;
    }
    messageIds.push(details.message.id);
    if (details.message.mode === "kickoff" && typeof details.message.launchId === "string") {
      consumedLaunchIds.add(details.message.launchId);
    }
  }
  return { messageIds, consumedLaunchIds };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
