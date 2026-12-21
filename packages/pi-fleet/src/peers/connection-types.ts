import type { FleetChildControl } from "../children/envelope.js";
import type {
  FleetAckCode,
  FleetGroup,
  FleetLocalPeerDescription,
  FleetMessage,
  FleetPeerDescription,
} from "./protocol/index.js";

export interface FleetTransportOptions {
  group: FleetGroup;
  peer: FleetLocalPeerDescription;
  baseDirectory?: string;
  endpointId?: string;
  requestTimeoutMs?: number;
  discoveryDeadlineMs?: number;
  discoveryProbeTimeoutMs?: number;
  kickoffCapability?: string;
  isIdle?(): boolean;
  parent?: { sessionId: string; shutdownKey: Buffer; onShutdown(): boolean };
  onMessage(message: FleetMessage, signal: AbortSignal): Promise<void> | void;
  seenMessageIds?: readonly string[];
  kickoffConsumed?: boolean;
  now?: () => number;
}

export interface FleetSendAuthorization {
  kickoffCapability: string;
}

export interface FleetDeliveryAck {
  accepted: boolean;
  duplicate: boolean;
  code?: FleetAckCode;
  error?: string;
  retryAfterMs?: number;
}

export type FleetDiscoveryIssueCode =
  | "deadline_exceeded"
  | "identity_conflict"
  | "invalid_manifest"
  | "peer_unreachable"
  | "protocol_error"
  | "scan_saturated";

export interface FleetDiscoveryIssue {
  code: FleetDiscoveryIssueCode;
  sessionId?: string;
  endpointId?: string;
}

export interface FleetDiscoveryResult {
  peers: FleetPeerDescription[];
  issues: FleetDiscoveryIssue[];
  scannedEntries: number;
  saturated: boolean;
}

export interface FleetTransportPort {
  start(signal?: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  listPeers(signal?: AbortSignal, deadlineMs?: number): Promise<FleetPeerDescription[]>;
  discover?(signal?: AbortSignal, deadlineMs?: number): Promise<FleetDiscoveryResult>;
  send(
    targetSessionId: string,
    message: FleetMessage,
    signal?: AbortSignal,
    authorization?: FleetSendAuthorization,
  ): Promise<FleetDeliveryAck>;
  getLaunchId(targetSessionId: string, signal?: AbortSignal): Promise<string | undefined>;
  waitForIdle(targetSessionId: string, signal?: AbortSignal): Promise<void>;
  requestShutdown(targetSessionId: string, child: FleetChildControl, signal?: AbortSignal): Promise<void>;
  setAcceptsRequests(value: boolean): void;
  readonly peerDescription: FleetPeerDescription;
  readonly endpointManifest:
    | {
        directory: string;
        socketPath: string;
        manifestPath: string;
      }
    | undefined;
}
