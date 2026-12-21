import { recordedAckCode } from "../diagnostics/log-fields.js";
import type { GroupMembership, Membership } from "../groups/membership.js";
import type { FleetDeliveryAck } from "../peers/connection-types.js";
import {
  DEFAULT_MESSAGE_TTL_MS,
  type FleetMessage,
  type FleetMessageMode,
  MAX_MESSAGE_BYTES,
} from "../peers/protocol/index.js";
import type { FleetHost } from "../pi/host-types.js";
import type { SessionDependencies } from "../sessions/dependencies.js";
import { type SessionScope, staleError } from "../sessions/session-scope.js";
import { DeferredTurns } from "./deferred-turns.js";

export const DEFAULT_WAIT_TIMEOUT_MS = 300_000;
export const MAX_WAIT_TIMEOUT_MS = 3_600_000;

export interface SendOptions {
  targetSessionId: string;
  text: string;
  mode: Exclude<FleetMessageMode, "kickoff">;
  replyTo?: string;
}

type Kickoff = { targetSessionId: string; text: string; mode: "kickoff"; launchId: string; kickoffCapability: string };

export class MessagingService {
  readonly turns = new DeferredTurns(DEFAULT_MESSAGE_TTL_MS);

  constructor(
    private readonly scope: SessionScope,
    private readonly deps: Pick<SessionDependencies, "now" | "randomId">,
  ) {}

  isIdle(host: FleetHost): boolean {
    return this.turns.isIdle(host.isIdle() && !host.hasPendingMessages(), this.deps.now());
  }

  receive(host: FleetHost, message: FleetMessage): void {
    const triggerTurn = message.mode === "request" || message.mode === "kickoff";
    host.deliver(message, triggerTurn);
    if (triggerTurn && host.isIdle()) this.turns.queued(message.id, this.deps.now());
  }

  send(groups: GroupMembership, options: SendOptions, signal?: AbortSignal) {
    return this.scope.observe("delivery", signal, async (trace) => {
      const result = await this.deliver(groups.retain(), options, this.scope.operation(signal));
      const { accepted, duplicate, code } = result.acknowledgement;
      trace.outcome = duplicate ? "duplicate" : accepted ? "accepted" : "rejected";
      const reason = recordedAckCode(code);
      if (reason) trace.reason = reason;
      return result;
    });
  }

  async deliver(
    membership: Membership,
    options: SendOptions | Kickoff,
    signal: AbortSignal,
  ): Promise<{ message: FleetMessage; acknowledgement: FleetDeliveryAck }> {
    if (Buffer.byteLength(options.text) > MAX_MESSAGE_BYTES) throw new Error("Pi Fleet message is too large");
    const self = membership.transport.peerDescription;
    const issuedAt = this.deps.now();
    const message: FleetMessage = {
      id: this.deps.randomId("msg"),
      fromSessionId: self.sessionId,
      ...(self.name ? { fromName: self.name } : {}),
      fromCwd: self.cwd,
      toSessionId: options.targetSessionId,
      mode: options.mode,
      text: options.text,
      issuedAt,
      expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
      ...(options.mode === "kickoff"
        ? { launchId: options.launchId }
        : options.replyTo
          ? { replyTo: options.replyTo }
          : {}),
    };
    const authorization = options.mode === "kickoff" ? { kickoffCapability: options.kickoffCapability } : undefined;
    const acknowledgement = await membership.transport.send(options.targetSessionId, message, signal, authorization);
    if (signal.aborted || !membership.isActive()) throw staleError();
    return { message, acknowledgement };
  }

  async wait(
    membership: Membership | undefined,
    sessionId: string,
    timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<void> {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_TIMEOUT_MS) {
      throw new Error(`fleet_wait timeoutMs must be an integer from 1 to ${MAX_WAIT_TIMEOUT_MS}`);
    }
    if (sessionId === this.scope.host.sessionId) throw new Error("Cannot wait for the current session");
    if (!membership) throw new Error("Pi Fleet is not connected");
    const deadline = AbortSignal.timeout(timeoutMs);
    const operation = AbortSignal.any([this.scope.operation(signal), deadline]);
    try {
      await this.scope.track(membership.transport.waitForIdle(sessionId, operation));
      operation.throwIfAborted();
      if (!membership.isActive()) throw staleError();
    } catch (error) {
      if (deadline.aborted) throw new Error(`fleet_wait timed out after ${timeoutMs}ms`);
      throw error;
    }
  }
}
