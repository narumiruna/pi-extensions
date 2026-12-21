import { setTimeout as sleep } from "node:timers/promises";
import type { FleetChildControl } from "../children/envelope.js";
import type { FleetDeliveryAck, FleetSendAuthorization, FleetTransportOptions } from "./connection-types.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  FRAME_REPLAY_CAPACITY,
  FRAME_REPLAY_TTL_MS,
  INITIAL_WAIT_POLL_MS,
  MAX_WAIT_POLL_MS,
  RATE_WINDOW_MS,
} from "./limits.js";
import {
  createSignedFrame,
  type FleetAckPayload,
  type FleetMessage,
  type FleetPayload,
  type FleetPeerDescription,
  ReplayWindow,
  type SignedEndpointManifest,
  verifySignedFrame,
} from "./protocol/index.js";
import { randomId, requestFrame, throwIfAborted } from "./transport-io.js";

export interface RequestTarget {
  manifest: SignedEndpointManifest;
  socketPath: string;
  retryAfterMs?: number;
}

export class TransportClient {
  private readonly responseReplay = new ReplayWindow(FRAME_REPLAY_CAPACITY, FRAME_REPLAY_TTL_MS);

  constructor(
    private readonly options: Pick<FleetTransportOptions, "group" | "requestTimeoutMs">,
    private readonly peer: FleetPeerDescription,
    private readonly now: () => number,
  ) {}

  async send(
    record: RequestTarget,
    message: FleetMessage,
    signal?: AbortSignal,
    authorization?: FleetSendAuthorization,
  ): Promise<FleetDeliveryAck> {
    const payload = await this.request(
      record,
      {
        kind: "message",
        message,
        ...(authorization ? { kickoffCapability: authorization.kickoffCapability } : {}),
      },
      signal,
    );
    if (payload.kind !== "ack") {
      throw new Error("Pi Fleet peer returned an invalid delivery acknowledgement");
    }
    return deliveryAck(payload);
  }

  async requestShutdown(record: RequestTarget, child: FleetChildControl, signal: AbortSignal): Promise<void> {
    const payload = await this.request(
      record,
      { kind: "shutdown", launchId: child.launchId },
      signal,
      undefined,
      child.shutdownKey,
    );
    if (payload.kind !== "ack" || payload.status !== "accepted") {
      throw new Error("Pi Fleet child did not accept shutdown");
    }
  }

  async describe(record: RequestTarget, signal?: AbortSignal, timeoutMs?: number): Promise<FleetPayload> {
    const payload = await this.request(record, { kind: "describe" }, signal, timeoutMs);
    if (payload.kind === "description") assertDescriptionMatchesManifest(payload.peer, record);
    return payload;
  }

  async pollPeer(
    record: RequestTarget,
    purpose: "idle" | "launch",
    signal: AbortSignal,
  ): Promise<FleetPeerDescription> {
    let interval = INITIAL_WAIT_POLL_MS;
    let delay = record.retryAfterMs;
    let retried = false;
    while (true) {
      if (delay) {
        if (purpose === "launch" && (retried || delay > RATE_WINDOW_MS)) {
          throw new Error(`Pi Fleet child lookup is rate-limited. Retry in ${delay}ms.`);
        }
        await sleep(delay, undefined, { signal });
        retried = true;
      }
      const payload = await this.describe(record, signal);
      if (payload.kind === "description") {
        if (purpose === "launch" || payload.peer.idle) return payload.peer;
        delay = interval;
      } else if (isRateLimited(payload)) {
        delay = payload.retryAfterMs ?? interval;
      } else {
        throw new Error("Pi Fleet peer could not report its state");
      }
      interval = Math.min(MAX_WAIT_POLL_MS, interval * 2);
    }
  }

  private async request(
    record: RequestTarget,
    payload: FleetPayload,
    signal?: AbortSignal,
    timeoutMs = this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    secret = this.options.group.secret,
  ): Promise<FleetPayload> {
    throwIfAborted(signal, "Pi Fleet request aborted");
    const requestId = randomId("req");
    const frame = createSignedFrame(
      {
        groupId: this.options.group.id,
        requestId,
        targetSessionId: record.manifest.sessionId,
        targetEndpointId: record.manifest.endpointId,
        senderSessionId: this.peer.sessionId,
        senderEndpointId: this.peer.endpointId,
        issuedAt: this.now(),
        nonce: randomId("nonce"),
        payload,
      },
      secret,
    );
    const value = await requestFrame(record.socketPath, frame, signal, timeoutMs);
    throwIfAborted(signal, "Pi Fleet request aborted");
    const response = verifySignedFrame(value, secret, {
      expectedGroupId: this.options.group.id,
      expectedTargetSessionId: this.peer.sessionId,
      expectedTargetEndpointId: this.peer.endpointId,
      now: this.now(),
      replay: this.responseReplay,
    });
    if (
      response.requestId !== requestId ||
      response.senderSessionId !== record.manifest.sessionId ||
      response.senderEndpointId !== record.manifest.endpointId
    ) {
      throw new Error("Pi Fleet response identity does not match its request");
    }
    return response.payload;
  }
}

function deliveryAck(payload: FleetAckPayload): FleetDeliveryAck {
  return {
    accepted: payload.status === "accepted" || payload.status === "duplicate",
    duplicate: payload.status === "duplicate",
    ...(payload.code ? { code: payload.code } : {}),
    ...(payload.error ? { error: payload.error } : {}),
    ...(payload.retryAfterMs !== undefined ? { retryAfterMs: payload.retryAfterMs } : {}),
  };
}

export function isRateLimited(payload: FleetPayload): payload is FleetAckPayload & { code: "rate_limited" } {
  return payload.kind === "ack" && payload.status === "busy" && payload.code === "rate_limited";
}

function assertDescriptionMatchesManifest(peer: FleetPeerDescription, record: RequestTarget): void {
  if (
    peer.sessionId !== record.manifest.sessionId ||
    peer.endpointId !== record.manifest.endpointId ||
    peer.pid !== record.manifest.pid
  ) {
    throw new Error("Pi Fleet peer identity does not match its endpoint manifest");
  }
}
