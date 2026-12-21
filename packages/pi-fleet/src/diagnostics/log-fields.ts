import type { FleetAckCode } from "../peers/protocol/index.js";
import type { FleetTerminal, TerminalCheckFailure } from "../terminals/registry.js";

const ACK_CODES: readonly FleetAckCode[] = [
  "delivery_failed",
  "kickoff_consumed",
  "launch_mismatch",
  "rate_limited",
  "requests_disabled",
  "target_busy",
];

type DebugEvent = "startup" | "shutdown" | "group_connect" | "group_leave" | "peer_list" | "delivery" | "spawn";
type DebugOutcome = "completed" | "failed" | "cancelled" | "partial" | "accepted" | "duplicate" | "rejected";
type SpawnPhase =
  | "terminal_resolution"
  | "cwd_validation"
  | "preflight"
  | "confirmation"
  | "membership"
  | "launcher"
  | "split"
  | "detached"
  | "readiness"
  | "kickoff"
  | "ready";

export interface FleetDebugFields {
  outcome?: DebugOutcome;
  terminal?: FleetTerminal;
  phase?: SpawnPhase;
  reason?:
    | TerminalCheckFailure
    | FleetAckCode
    | "readiness_timeout"
    | "invalid_launch_envelope"
    | "launch_group_failed";
  peerCount?: number;
  issueCount?: number;
  saturated?: boolean;
}

export type FleetDebugLog = (event: DebugEvent, fields: FleetDebugFields, durationMs: number) => void;

export function recordedAckCode(code: FleetAckCode | undefined): FleetAckCode | undefined {
  return ACK_CODES.find((known) => known === code);
}
