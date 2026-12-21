export const FLEET_PROTOCOL_VERSION = 3;
export const INVITE_PREFIX = "pifleet:v1:";
export const MAX_FRAME_BYTES = 32 * 1024;
export const MAX_MESSAGE_BYTES = 16 * 1024;
export const DEFAULT_CLOCK_SKEW_MS = 60_000;
export const DEFAULT_MESSAGE_TTL_MS = 2 * 60_000;
export const MAX_MESSAGE_LIFETIME_MS = 5 * 60_000;

export interface FleetGroup {
  id: string;
  secret: Buffer;
}

export type FleetMessageMode = "notify" | "request" | "reply" | "kickoff";

export interface FleetMessage {
  id: string;
  fromSessionId: string;
  fromName?: string;
  fromCwd?: string;
  toSessionId: string;
  mode: FleetMessageMode;
  text: string;
  issuedAt: number;
  expiresAt: number;
  replyTo?: string;
  launchId?: string;
}

export interface FleetPeerDescription {
  protocolVersion: number;
  sessionId: string;
  endpointId: string;
  name?: string;
  cwd: string;
  pid: number;
  launchId?: string;
  acceptsRequests: boolean;
  idle: boolean;
}

export type FleetLocalPeerDescription = Omit<FleetPeerDescription, "endpointId" | "idle">;

export type FleetAckStatus = "accepted" | "duplicate" | "rejected" | "busy";

export type FleetAckCode =
  "delivery_failed" | "kickoff_consumed" | "launch_mismatch" | "rate_limited" | "requests_disabled" | "target_busy";

export interface FleetAckPayload {
  kind: "ack";
  status: FleetAckStatus;
  code?: FleetAckCode;
  error?: string;
  retryAfterMs?: number;
}

export type FleetPayload =
  | { kind: "describe" }
  | { kind: "shutdown"; launchId: string }
  | { kind: "description"; peer: FleetPeerDescription }
  | { kind: "message"; message: FleetMessage; kickoffCapability?: string }
  | FleetAckPayload;

export interface UnsignedFleetFrame {
  groupId: string;
  requestId: string;
  targetSessionId: string;
  targetEndpointId: string;
  senderSessionId: string;
  senderEndpointId: string;
  issuedAt: number;
  nonce: string;
  payload: FleetPayload;
}

export interface SignedFleetFrame extends UnsignedFleetFrame {
  version: typeof FLEET_PROTOCOL_VERSION;
  mac: string;
}

export interface UnsignedEndpointManifest {
  groupId: string;
  endpointId: string;
  sessionId: string;
  socketName: string;
  pid: number;
  publishedAt: number;
}

export interface SignedEndpointManifest extends UnsignedEndpointManifest {
  version: typeof FLEET_PROTOCOL_VERSION;
  mac: string;
}
