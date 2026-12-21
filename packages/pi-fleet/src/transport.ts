import type { FleetChildControl } from "./launch-envelope.js";
import type {
  FleetDeliveryAck,
  FleetDiscoveryResult,
  FleetSendAuthorization,
  FleetTransportOptions,
  FleetTransportPort,
} from "./ports/transport.js";
import {
  FLEET_PROTOCOL_VERSION,
  type FleetMessage,
  type FleetPeerDescription,
  validateMessage,
  validateMessageTiming,
  validatePeerDescription,
} from "./protocol.js";
import { type EndpointPaths, randomEndpointId } from "./runtime-directory.js";
import { TransportClient } from "./transport/client.js";
import { PeerDiscovery, removeStaleRecord } from "./transport/discovery.js";
import { assertPositiveDuration, SAFE_SESSION_ID } from "./transport/limits.js";
import { TransportServer } from "./transport/server.js";
import { combineSignals, isDeadEndpointError, throwIfAborted } from "./transport-io.js";

export type {
  FleetDeliveryAck,
  FleetDiscoveryIssue,
  FleetDiscoveryIssueCode,
  FleetDiscoveryResult,
  FleetSendAuthorization,
  FleetTransportOptions,
} from "./ports/transport.js";

export class FleetTransport implements FleetTransportPort {
  private startPromise?: Promise<void>;
  private stopPromise?: Promise<void>;
  private readonly lifecycle = new AbortController();
  private readonly peer: FleetPeerDescription;
  private readonly now: () => number;
  private readonly server: TransportServer;
  private readonly client: TransportClient;
  private readonly discovery: PeerDiscovery;

  constructor(options: FleetTransportOptions) {
    if (process.platform === "win32") {
      throw new Error("Pi Fleet local transport requires a POSIX platform");
    }
    if (options.group.secret.length !== 32) throw new Error("Pi Fleet group secret is invalid");
    if (options.requestTimeoutMs !== undefined) {
      assertPositiveDuration(options.requestTimeoutMs, "Pi Fleet request timeout");
    }
    if (options.discoveryDeadlineMs !== undefined) {
      assertPositiveDuration(options.discoveryDeadlineMs, "Pi Fleet discovery deadline");
    }
    if (options.discoveryProbeTimeoutMs !== undefined) {
      assertPositiveDuration(options.discoveryProbeTimeoutMs, "Pi Fleet discovery probe timeout");
    }
    if (!SAFE_SESSION_ID.test(options.peer.sessionId)) {
      throw new Error("Pi Fleet local session id is invalid");
    }
    if (options.peer.protocolVersion !== FLEET_PROTOCOL_VERSION) {
      throw new Error("Pi Fleet local protocol version is invalid");
    }
    const endpointId = options.endpointId ?? randomEndpointId();
    this.peer = validatePeerDescription({ ...options.peer, endpointId, idle: true });
    if (
      (options.kickoffCapability !== undefined && !SAFE_SESSION_ID.test(options.kickoffCapability)) ||
      Boolean(this.peer.launchId) !== Boolean(options.kickoffCapability)
    ) {
      throw new Error("Pi Fleet local kickoff capability is invalid");
    }
    this.now = options.now ?? Date.now;
    this.server = new TransportServer(options, this.peer, this.now, this.lifecycle.signal);
    this.client = new TransportClient(options, this.peer, this.now);
    this.discovery = new PeerDiscovery(options, this.peer, this.client, this.lifecycle.signal);
  }

  setAcceptsRequests(value: boolean): void {
    this.peer.acceptsRequests = value;
  }

  get peerDescription(): FleetPeerDescription {
    return this.server.peerDescription;
  }

  get endpointManifest(): (EndpointPaths & { peer: FleetPeerDescription }) | undefined {
    return this.server.endpointManifest;
  }

  async start(signal?: AbortSignal): Promise<void> {
    if (this.lifecycle.signal.aborted) throw new Error("Pi Fleet transport has already stopped");
    if (this.startPromise) return this.startPromise;
    throwIfAborted(signal, "Pi Fleet transport start aborted");
    const operationSignal = combineSignals(signal, this.lifecycle.signal);
    this.startPromise = this.server.listen(operationSignal).catch(async (error) => {
      await this.server.close();
      this.startPromise = undefined;
      throw error;
    });
    return this.startPromise;
  }

  async stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.lifecycle.abort();
    const start = this.startPromise;
    this.stopPromise = (async () => {
      await start?.catch(() => undefined);
      await this.server.close();
    })();
    return this.stopPromise;
  }

  async discover(signal?: AbortSignal, deadlineMs?: number): Promise<FleetDiscoveryResult> {
    return this.discovery.discover(this.directory, signal, deadlineMs);
  }

  async listPeers(signal?: AbortSignal, deadlineMs?: number): Promise<FleetPeerDescription[]> {
    return (await this.discover(signal, deadlineMs)).peers;
  }

  async waitForIdle(targetSessionId: string, signal?: AbortSignal): Promise<void> {
    await this.pollPeer(targetSessionId, "idle", signal);
  }

  async getLaunchId(targetSessionId: string, signal?: AbortSignal): Promise<string | undefined> {
    return (await this.pollPeer(targetSessionId, "launch", signal)).launchId;
  }

  private async pollPeer(
    targetSessionId: string,
    purpose: "idle" | "launch",
    signal?: AbortSignal,
  ): Promise<FleetPeerDescription> {
    const operation = combineSignals(signal, this.lifecycle.signal);
    const record = await this.discovery.resolveTarget(this.directory, targetSessionId, operation);
    return this.client.pollPeer(record, purpose, operation);
  }

  async requestShutdown(targetSessionId: string, child: FleetChildControl, signal?: AbortSignal): Promise<void> {
    const operation = combineSignals(signal, this.lifecycle.signal);
    const record = await this.discovery.resolveTarget(this.directory, targetSessionId, operation);
    await this.client.requestShutdown(record, child, operation);
  }

  async send(
    targetSessionId: string,
    value: FleetMessage,
    signal?: AbortSignal,
    authorization?: FleetSendAuthorization,
  ): Promise<FleetDeliveryAck> {
    const message = validateMessage(value);
    validateMessageTiming(message, this.now());
    if (message.fromSessionId !== this.peer.sessionId) {
      throw new Error("Pi Fleet message sender does not match the local session");
    }
    if (message.toSessionId !== targetSessionId) {
      throw new Error("Pi Fleet message target does not match the selected session");
    }
    if (authorization && message.mode !== "kickoff") {
      throw new Error("Pi Fleet kickoff authorization is invalid for this message mode");
    }
    if (authorization && !SAFE_SESSION_ID.test(authorization.kickoffCapability)) {
      throw new Error("Pi Fleet kickoff authorization is invalid");
    }
    const record = await this.discovery.resolveTarget(this.directory, targetSessionId, signal);
    try {
      return await this.client.send(record, message, signal, authorization);
    } catch (error) {
      if (isDeadEndpointError(error)) await removeStaleRecord(record);
      throw error;
    }
  }

  private get directory(): string {
    const directory = this.server.directory;
    if (!this.startPromise || !directory || this.lifecycle.signal.aborted) {
      throw new Error("Pi Fleet transport is not started");
    }
    return directory;
  }
}
