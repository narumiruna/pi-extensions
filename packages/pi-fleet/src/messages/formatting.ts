import type { FleetDeliveryAck } from "../peers/connection-types.js";
import { safeTerminalLine } from "../safe-text.js";

export const JOIN_CONFIRMATION = [
  "Join local Pi Fleet group?",
  "The bearer invite permits local peer messages. Incoming agent requests start blocked.",
] as const;

export function requestPolicyLabel(acceptsRequests: boolean): string {
  return acceptsRequests ? "allowed" : "blocked";
}

export function acceptedMessageText(messageId: string, ack: FleetDeliveryAck, sessionId?: string): string {
  if (!ack.accepted) {
    const reason = safeTerminalLine(ack.error ?? "unknown reason");
    if (sessionId === undefined) throw new Error(`Target rejected the message: ${reason}`);
    const code = ack.code ? ` [${ack.code}]` : "";
    const retry = ack.retryAfterMs ? ` Retry after about ${ack.retryAfterMs}ms.` : "";
    throw new Error(`Pi Fleet session ${safeTerminalLine(sessionId)} rejected the message${code}: ${reason}.${retry}`);
  }
  const id = safeTerminalLine(messageId);
  if (sessionId === undefined) return `Target accepted ${id}. This does not prove task completion.`;
  const duplicate = ack.duplicate ? " as an already-seen duplicate" : "";
  return `Pi Fleet session ${safeTerminalLine(sessionId)} accepted message ${id}${duplicate}. This does not prove remote task completion.`;
}
