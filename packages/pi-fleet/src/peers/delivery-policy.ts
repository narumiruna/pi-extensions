import { timingSafeEqual } from "node:crypto";
import type { FleetTransportOptions } from "./connection-types.js";
import { MAX_INFLIGHT_DELIVERIES, MESSAGE_DEDUP_CAPACITY, MESSAGE_DEDUP_TTL_MS, SAFE_SESSION_ID } from "./limits.js";
import {
  type FleetAckPayload,
  type FleetMessage,
  type FleetPeerDescription,
  ReplayWindow,
  type SignedFleetFrame,
  validateMessageTiming,
} from "./protocol/index.js";
import { abortError, combineSignals } from "./transport-io.js";

export class MessageDelivery {
  private readonly messageDedup = new ReplayWindow(MESSAGE_DEDUP_CAPACITY, MESSAGE_DEDUP_TTL_MS);
  private kickoffConsumed = false;
  private kickoffPending = false;
  private inflightDeliveries = 0;
  private readonly pendingMessageIds = new Set<string>();

  constructor(
    private readonly options: Pick<
      FleetTransportOptions,
      "kickoffConsumed" | "kickoffCapability" | "seenMessageIds" | "onMessage"
    >,
    private readonly peer: FleetPeerDescription,
    private readonly now: () => number,
    private readonly lifecycle: AbortSignal,
  ) {
    this.kickoffConsumed = options.kickoffConsumed === true;
    for (const id of options.seenMessageIds ?? []) {
      if (SAFE_SESSION_ID.test(id)) this.messageDedup.accept(id, this.now());
    }
  }

  clearPending(): void {
    this.pendingMessageIds.clear();
    this.kickoffPending = false;
    this.inflightDeliveries = 0;
  }

  async deliver(
    frame: SignedFleetFrame,
    now: number,
    signal: AbortSignal,
    acknowledge: (ack: FleetAckPayload) => Promise<void>,
  ): Promise<void> {
    if (frame.payload.kind !== "message") throw new Error("Unsupported Pi Fleet request payload");
    const message = frame.payload.message;
    validateMessageTiming(message, now);
    if (message.fromSessionId !== frame.senderSessionId || message.toSessionId !== this.peer.sessionId) {
      throw new Error("Pi Fleet message identity does not match its authenticated frame");
    }
    if (this.messageDedup.has(message.id, now)) {
      await acknowledge({ kind: "ack", status: "duplicate" });
      return;
    }
    const policyError = this.messagePolicyError(message, frame.payload.kickoffCapability);
    if (policyError) {
      await acknowledge(policyError);
      return;
    }
    if (this.pendingMessageIds.has(message.id) || this.inflightDeliveries >= MAX_INFLIGHT_DELIVERIES) {
      await acknowledge({
        kind: "ack",
        status: "busy",
        code: "target_busy",
        error: this.pendingMessageIds.has(message.id)
          ? "Target session is still delivering this message"
          : "Target session has too many in-flight deliveries",
      });
      return;
    }
    this.pendingMessageIds.add(message.id);
    this.inflightDeliveries += 1;
    if (message.mode === "kickoff") this.kickoffPending = true;
    try {
      const deliverySignal = combineSignals(signal, this.lifecycle);
      await raceWithSignal(
        Promise.resolve(this.options.onMessage(message, deliverySignal)),
        deliverySignal,
        "Pi Fleet message delivery aborted",
      );
      this.messageDedup.record(message.id, this.now());
      if (message.mode === "kickoff") this.kickoffConsumed = true;
    } catch {
      if (signal.aborted || this.lifecycle.aborted) throw abortError("Delivery aborted");
      await acknowledge({
        kind: "ack",
        status: "rejected",
        code: "delivery_failed",
        error: "Target session rejected the message",
      });
      return;
    } finally {
      this.pendingMessageIds.delete(message.id);
      this.inflightDeliveries -= 1;
      if (message.mode === "kickoff") this.kickoffPending = false;
    }
    await acknowledge({ kind: "ack", status: "accepted" });
  }

  private messagePolicyError(message: FleetMessage, kickoffCapability?: string): FleetAckPayload | undefined {
    if (message.mode === "request" && !this.peer.acceptsRequests) {
      return {
        kind: "ack",
        status: "rejected",
        code: "requests_disabled",
        error: "Target session does not allow agent requests",
      };
    }
    if (message.mode === "kickoff") {
      if (
        !this.peer.launchId ||
        message.launchId !== this.peer.launchId ||
        !secretEqual(kickoffCapability, this.options.kickoffCapability)
      ) {
        return {
          kind: "ack",
          status: "rejected",
          code: "launch_mismatch",
          error: "Launch kickoff does not match the target session",
        };
      }
      if (this.kickoffConsumed || this.kickoffPending) {
        return {
          kind: "ack",
          status: "rejected",
          code: "kickoff_consumed",
          error: "Launch kickoff has already been consumed",
        };
      }
    }
    return undefined;
  }
}

function secretEqual(actual: string | undefined, expected: string | undefined): boolean {
  if (!actual || !expected) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function raceWithSignal<T>(task: Promise<T>, signal: AbortSignal, message: string): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(message));
  return new Promise<T>((resolvePromise, rejectPromise) => {
    let settled = false;
    const settle = (operation: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      operation();
    };
    const onAbort = () => settle(() => rejectPromise(abortError(message)));
    signal.addEventListener("abort", onAbort, { once: true });
    void task.then(
      (value) => settle(() => resolvePromise(value)),
      (error) => settle(() => rejectPromise(error instanceof Error ? error : new Error(String(error)))),
    );
  });
}
