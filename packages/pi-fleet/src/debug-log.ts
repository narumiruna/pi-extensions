import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { join, resolve } from "node:path";
import type { FleetAckCode } from "./protocol.js";
import { type FleetTerminal, isFleetTerminal, type TerminalCheckFailure } from "./terminal.js";

export const FLEET_LOG_FILENAME = "pi-fleet.log";
const MAX_RECORD_BYTES = 1024;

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

export function createFleetDebugLog(root: string, warn: () => void): FleetDebugLog {
  let unavailable = false;
  return (event, fields, durationMs) => {
    if (unavailable) return;
    try {
      const record = {
        version: 1,
        time: new Date().toISOString(),
        pid: process.pid,
        event,
        outcome: fields.outcome ?? "completed",
        durationMs: boundedInteger(durationMs, Number.MAX_SAFE_INTEGER),
        terminal: isFleetTerminal(fields.terminal) ? fields.terminal : undefined,
        phase: fields.phase,
        reason: fields.reason,
        peerCount: boundedInteger(fields.peerCount, 512),
        issueCount: boundedInteger(fields.issueCount, 512),
        saturated: fields.saturated,
      };
      const bytes = Buffer.from(`\n${JSON.stringify(record)}\n`);
      if (root && bytes.length <= MAX_RECORD_BYTES && appendPrivateRecord(resolve(root), bytes)) return;
    } catch {}
    unavailable = true;
    warn();
  };
}

function appendPrivateRecord(profileRoot: string, bytes: Buffer): boolean {
  const uid = process.getuid?.();
  if (uid === undefined || !constants.O_NOFOLLOW || !constants.O_NONBLOCK) return false;
  const owner = BigInt(uid);
  const profile = lstatSync(profileRoot, { bigint: true });
  if (!safeRoot(profile, owner)) return false;
  const root = realpathSync(profileRoot);
  const directory = root === profileRoot ? profile : lstatSync(root, { bigint: true });
  if (!safeRoot(directory, owner) || !sameIdentity(profile, directory)) return false;
  const target = join(root, FLEET_LOG_FILENAME);
  const previous = lstatSync(target, { bigint: true, throwIfNoEntry: false });
  if (previous && !privateFile(previous, owner)) return false;
  const fd = openSync(
    target,
    constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600,
  );
  try {
    const opened = fstatSync(fd, { bigint: true });
    const current = lstatSync(target, { bigint: true });
    const currentRoot = lstatSync(root, { bigint: true });
    const currentProfile = root === profileRoot ? currentRoot : lstatSync(profileRoot, { bigint: true });
    return (
      privateFile(opened, owner) &&
      privateFile(current, owner) &&
      sameIdentity(opened, current) &&
      (!previous || sameIdentity(previous, opened)) &&
      safeRoot(currentRoot, owner) &&
      sameIdentity(directory, currentRoot) &&
      safeRoot(currentProfile, owner) &&
      sameIdentity(currentRoot, currentProfile) &&
      realpathSync(profileRoot) === root &&
      writeSync(fd, bytes) === bytes.length
    );
  } finally {
    closeSync(fd);
  }
}

function safeRoot(stat: BigIntStats, owner: bigint): boolean {
  return stat.isDirectory() && stat.uid === owner && (stat.mode & 0o022n) === 0n;
}

function privateFile(stat: BigIntStats, owner: bigint): boolean {
  return stat.isFile() && stat.nlink === 1n && stat.uid === owner && (stat.mode & 0o077n) === 0n;
}

function sameIdentity(left: BigIntStats, right: BigIntStats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function boundedInteger(value: number | undefined, maximum: number): number | undefined {
  return value !== undefined && Number.isFinite(value) ? Math.max(0, Math.min(Math.round(value), maximum)) : undefined;
}
