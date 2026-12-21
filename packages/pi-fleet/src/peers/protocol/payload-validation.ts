import {
  DEFAULT_CLOCK_SKEW_MS,
  FLEET_PROTOCOL_VERSION,
  type FleetAckCode,
  type FleetMessage,
  type FleetPayload,
  type FleetPeerDescription,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_LIFETIME_MS,
} from "./data.js";
import {
  assertExactKeys,
  finiteInteger,
  isRecord,
  optionalBoundedString,
  optionalId,
  optionalPositiveInteger,
  requiredEndpointId,
  requiredId,
} from "./fields.js";

const ACK_CODES = new Set<FleetAckCode>([
  "delivery_failed",
  "kickoff_consumed",
  "launch_mismatch",
  "rate_limited",
  "requests_disabled",
  "target_busy",
]);

export function validateMessage(value: unknown): FleetMessage {
  if (!isRecord(value)) throw new Error("Pi Fleet message must be an object");
  assertExactKeys(
    value,
    [
      "expiresAt",
      "fromCwd",
      "fromName",
      "fromSessionId",
      "id",
      "issuedAt",
      "launchId",
      "mode",
      "replyTo",
      "text",
      "toSessionId",
    ],
    "message",
  );
  const id = requiredId(value.id, "message id");
  const fromSessionId = requiredId(value.fromSessionId, "sender session id");
  const fromName = optionalBoundedString(value.fromName, "sender name", 200);
  const fromCwd = optionalBoundedString(value.fromCwd, "sender cwd", 4_096);
  const toSessionId = requiredId(value.toSessionId, "target session id");
  const mode = value.mode;
  if (mode !== "notify" && mode !== "request" && mode !== "reply" && mode !== "kickoff") {
    throw new Error("Pi Fleet message mode is invalid");
  }
  if (typeof value.text !== "string") throw new Error("Pi Fleet message text must be a string");
  if (Buffer.byteLength(value.text, "utf8") > MAX_MESSAGE_BYTES) {
    throw new Error("Pi Fleet message is too large");
  }
  const issuedAt = finiteInteger(value.issuedAt, "message issued time");
  const expiresAt = finiteInteger(value.expiresAt, "message expiry time");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > MAX_MESSAGE_LIFETIME_MS) {
    throw new Error("Pi Fleet message lifetime is invalid");
  }
  const replyTo = optionalId(value.replyTo, "reply message id");
  const launchId = optionalId(value.launchId, "launch id");
  if (mode === "reply" && !replyTo) throw new Error("Pi Fleet reply requires a reply message id");
  if (mode === "kickoff" && !launchId) throw new Error("Pi Fleet kickoff requires a launch id");
  return {
    id,
    fromSessionId,
    ...(fromName ? { fromName } : {}),
    ...(fromCwd ? { fromCwd } : {}),
    toSessionId,
    mode,
    text: value.text,
    issuedAt,
    expiresAt,
    ...(replyTo ? { replyTo } : {}),
    ...(launchId ? { launchId } : {}),
  };
}

export function validateMessageTiming(message: FleetMessage, now: number): void {
  if (message.issuedAt > now + DEFAULT_CLOCK_SKEW_MS) {
    throw new Error("Pi Fleet message was issued too far in the future");
  }
  if (message.expiresAt < now) throw new Error("Pi Fleet message has expired");
}

export function validatePeerDescription(value: unknown): FleetPeerDescription {
  if (!isRecord(value)) throw new Error("Pi Fleet peer description is invalid");
  assertExactKeys(
    value,
    ["acceptsRequests", "cwd", "endpointId", "idle", "launchId", "name", "pid", "protocolVersion", "sessionId"],
    "peer description",
  );
  if (value.protocolVersion !== FLEET_PROTOCOL_VERSION) {
    throw new Error("Pi Fleet peer protocol version is unsupported");
  }
  const sessionId = requiredId(value.sessionId, "peer session id");
  const endpointId = requiredEndpointId(value.endpointId, "peer endpoint id");
  const name = optionalBoundedString(value.name, "peer name", 200);
  const cwd = optionalBoundedString(value.cwd, "peer cwd", 4_096);
  if (cwd === undefined) throw new Error("Pi Fleet peer cwd is invalid");
  const pid = finiteInteger(value.pid, "peer process id");
  if (pid < 1) throw new Error("Pi Fleet peer process id is invalid");
  const launchId = optionalId(value.launchId, "peer launch id");
  if (typeof value.idle !== "boolean") throw new Error("Pi Fleet peer idle state is invalid");
  if (typeof value.acceptsRequests !== "boolean") {
    throw new Error("Pi Fleet peer request policy is invalid");
  }
  return {
    protocolVersion: FLEET_PROTOCOL_VERSION,
    sessionId,
    endpointId,
    ...(name ? { name } : {}),
    cwd,
    pid,
    ...(launchId ? { launchId } : {}),
    acceptsRequests: value.acceptsRequests,
    idle: value.idle,
  };
}

export function validatePayload(value: unknown): FleetPayload {
  if (!isRecord(value) || typeof value.kind !== "string") {
    throw new Error("Pi Fleet frame payload is invalid");
  }
  if (value.kind === "describe") {
    assertExactKeys(value, ["kind"], "describe payload");
    return { kind: "describe" };
  }
  if (value.kind === "shutdown") {
    assertExactKeys(value, ["kind", "launchId"], "shutdown payload");
    return { kind: "shutdown", launchId: requiredId(value.launchId, "launch id") };
  }
  if (value.kind === "description") {
    assertExactKeys(value, ["kind", "peer"], "description payload");
    return { kind: "description", peer: validatePeerDescription(value.peer) };
  }
  if (value.kind === "message") {
    assertExactKeys(value, ["kickoffCapability", "kind", "message"], "message payload");
    const kickoffCapability = optionalId(value.kickoffCapability, "kickoff capability");
    const message = validateMessage(value.message);
    if (kickoffCapability && message.mode !== "kickoff") {
      throw new Error("Pi Fleet kickoff capability is invalid for this message mode");
    }
    return {
      kind: "message",
      message,
      ...(kickoffCapability ? { kickoffCapability } : {}),
    };
  }
  if (value.kind === "ack") {
    assertExactKeys(value, ["code", "error", "kind", "retryAfterMs", "status"], "ack payload");
    const status = value.status;
    if (status !== "accepted" && status !== "duplicate" && status !== "rejected" && status !== "busy") {
      throw new Error("Pi Fleet ack status is invalid");
    }
    const code = optionalAckCode(value.code);
    const error = optionalBoundedString(value.error, "ack error", 1_000);
    const retryAfterMs = optionalPositiveInteger(value.retryAfterMs, "ack retry delay", 86_400_000);
    if (status === "accepted" || status === "duplicate") {
      if (code || error || retryAfterMs !== undefined) {
        throw new Error("Pi Fleet successful ack contains rejection details");
      }
    } else if (!code) {
      throw new Error("Pi Fleet rejected ack requires an error code");
    }
    return {
      kind: "ack",
      status,
      ...(code ? { code } : {}),
      ...(error ? { error } : {}),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }
  throw new Error("Pi Fleet frame payload kind is invalid");
}

function optionalAckCode(value: unknown): FleetAckCode | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !ACK_CODES.has(value as FleetAckCode)) {
    throw new Error("Pi Fleet ack error code is invalid");
  }
  return value as FleetAckCode;
}
