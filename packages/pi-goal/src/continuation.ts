import type { ContextEvent, ExtensionContext, MessageStartEvent, TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { abortCurrentTurn, CONTINUATION_MESSAGE, type ContinuationTicket, type GoalRuntime } from "./runtime.js";

const REJECTED = "pi-goal-rejected-continuation";
type Message = MessageStartEvent["message"];

function markerOf(message: { details?: unknown }) {
  const marker = (message.details as { marker?: unknown } | undefined)?.marker;
  return typeof marker === "string" ? marker : undefined;
}

function continuationEntryIds(ctx: ExtensionContext) {
  const session = ctx.sessionManager;
  const entries =
    session
      .buildSessionProjection?.()
      .entries.filter(({ messages }) => messages.length > 0)
      .map(({ sourceEntry }) => sourceEntry) ??
    session.buildContextEntries?.() ??
    session.getBranch?.() ??
    session.getEntries?.() ??
    [];
  const ids = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.type !== "custom_message" || entry.customType !== CONTINUATION_MESSAGE) continue;
    const marker = markerOf(entry);
    if (!marker) continue;
    const occurrences = ids.get(marker) ?? [];
    occurrences.push(entry.id);
    ids.set(marker, occurrences);
  }
  return ids;
}

function matches(message: Message, ticket: ContinuationTicket) {
  if (message.role !== "custom" || message.customType !== CONTINUATION_MESSAGE) return false;
  const details = message.details as Partial<ContinuationTicket> | undefined;
  return (
    message.display === false &&
    message.content === ticket.prompt &&
    details?.marker === ticket.marker &&
    details.goalId === ticket.goalId &&
    details.iteration === ticket.iteration
  );
}

export class ContinuationGuard {
  private readonly runtime: GoalRuntime;
  private readonly rejected = new Map<string, number>();
  private readonly legacyRejections = new Set<string>();
  private started?: { marker?: string; ticket?: ContinuationTicket };

  constructor(runtime: GoalRuntime) {
    this.runtime = runtime;
  }

  reset(ctx: ExtensionContext) {
    this.started = undefined;
    this.rejected.clear();
    this.legacyRejections.clear();
    for (const entry of ctx.sessionManager.getBranch?.() ?? ctx.sessionManager.getEntries?.() ?? []) {
      if (entry.type === "custom" && entry.customType === REJECTED && typeof entry.data === "string") {
        this.legacyRejections.add(entry.data);
      }
    }
  }

  delivery(message: Message, ctx: ExtensionContext) {
    const ticket = this.runtime.continuationDelivery;
    if (ticket && matches(message, ticket) && this.runtime.ownsContinuation(ctx, ticket)) return ticket;
    return undefined;
  }

  start(message: Extract<Message, { role: "custom" }>, ctx: ExtensionContext) {
    const ticket = this.delivery(message, ctx);
    this.started = { marker: markerOf(message), ticket };
    if (ticket) this.runtime.beginAgentRun(ticket.goalId, "automatic", ticket.usageLimitRetry);
    else this.runtime.beginAgentRun(null, undefined);
  }

  get awaitingContext() {
    return this.started !== undefined;
  }

  supersede() {
    if (this.started?.marker) this.rejected.set(this.started.marker, 0);
    this.started = undefined;
    this.runtime.cancelContinuationWork();
  }

  admit(event: ContextEvent, ctx: ExtensionContext) {
    if (!this.started) return;
    const { marker, ticket } = this.started;
    this.started = undefined;
    const runtime = this.runtime;
    const current = ticket && runtime.continuationDelivery?.marker === ticket.marker;
    const allowed =
      current &&
      !ctx.signal?.aborted &&
      (!ctx.hasPendingMessages() || runtime.pendingNonGoalInputs.length > 0) &&
      event.messages.some((message) => matches(message, ticket)) &&
      runtime.canContinue(ctx, ticket);
    if (current && runtime.continuationDelivery?.marker === marker) {
      runtime.continuationDelivery = undefined;
      if (allowed) return;
      if (ctx.signal?.aborted && runtime.ownsContinuation(ctx, ticket)) {
        this.rejected.set(ticket.marker, 0);
        return;
      }
    }
    if (marker) this.rejected.set(marker, 0);
    runtime.beginAgentRun(null, undefined);
    abortCurrentTurn(ctx);
  }

  rejectedIndexes(messages: Message[], ctx: ExtensionContext) {
    const excluded = new Set<number>();
    const ids = this.legacyRejections.size ? continuationEntryIds(ctx) : undefined;
    const positions = new Map<string, number[]>();
    for (const [index, message] of messages.entries()) {
      if (message.role !== "custom" || message.customType !== CONTINUATION_MESSAGE) continue;
      const marker = markerOf(message);
      if (!marker) {
        excluded.add(index);
        continue;
      }
      if (!ids && !this.rejected.has(marker)) continue;
      const indexes = positions.get(marker) ?? [];
      indexes.push(index);
      positions.set(marker, indexes);
    }
    for (const [marker, indexes] of positions) {
      const last = indexes.length - 1;
      if (this.rejected.has(marker)) {
        this.rejected.set(marker, last);
        excluded.add(indexes[last]);
      }
      if (!ids) continue;
      const entries = ids.get(marker);
      for (let i = last; i >= 0; i--) {
        const key = entries?.pop() ?? `${marker}:${i}`;
        if (this.legacyRejections.has(key)) excluded.add(indexes[i]);
      }
    }
    return excluded;
  }

  finishTurn(event: TurnEndEvent, ctx: ExtensionContext) {
    if (this.started) {
      const { ticket, marker } = this.started;
      this.started = undefined;
      const current = ticket && this.runtime.continuationDelivery?.marker === ticket.marker;
      if (current) this.runtime.continuationDelivery = undefined;
      if (marker && (!current || !this.runtime.ownsContinuation(ctx, ticket) || ctx.signal?.aborted)) {
        this.rejected.set(marker, 0);
      }
    }
    if (!this.rejected.size) return;
    if (!event.context) {
      const ids = continuationEntryIds(ctx);
      for (const [marker, occurrence] of this.rejected) {
        const key = ids.get(marker)?.at(-1) ?? `${marker}:${occurrence}`;
        if (this.legacyRejections.has(key)) continue;
        this.legacyRejections.add(key);
        this.runtime.pi.appendEntry(REJECTED, key);
      }
      this.rejected.clear();
      return;
    }
    const entries = [...event.entries];
    for (const marker of this.rejected.keys()) {
      const target = event.context.contextEntries.findLast(
        ({ sourceEntry }) =>
          sourceEntry.type === "custom_message" &&
          sourceEntry.customType === CONTINUATION_MESSAGE &&
          markerOf(sourceEntry) === marker,
      );
      if (target) entries.push({ type: "context_edit", targetId: target.sourceEntry.id, replacement: null });
    }
    this.rejected.clear();
    return { entries };
  }
}
