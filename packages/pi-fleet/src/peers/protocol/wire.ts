import { createHmac, timingSafeEqual } from "node:crypto";
import {
  DEFAULT_CLOCK_SKEW_MS,
  FLEET_PROTOCOL_VERSION,
  type SignedEndpointManifest,
  type SignedFleetFrame,
  type UnsignedEndpointManifest,
  type UnsignedFleetFrame,
} from "./data.js";
import { assertExactKeys, finiteInteger, isRecord, requiredEndpointId, requiredId } from "./fields.js";
import type { ReplayWindow } from "./limits.js";
import { validatePayload } from "./payload-validation.js";

const FRAME_MAC_DOMAIN = "pi-fleet/frame/v3\0";
const MANIFEST_MAC_DOMAIN = "pi-fleet/manifest/v3\0";
const GROUP_ID = /^[a-f0-9]{32}$/u;
const BASE64URL_MAC = /^[A-Za-z0-9_-]{43}$/u;

export interface VerifyFrameOptions {
  expectedGroupId: string;
  expectedTargetSessionId: string;
  expectedTargetEndpointId: string;
  now?: number;
  maxClockSkewMs?: number;
  replay?: ReplayWindow;
  shutdownKey?: Uint8Array;
}

export function createSignedFrame(input: UnsignedFleetFrame, secret: Uint8Array): SignedFleetFrame {
  const frameWithoutMac = {
    version: FLEET_PROTOCOL_VERSION as typeof FLEET_PROTOCOL_VERSION,
    ...normalizeUnsignedFrame(input),
  };
  return {
    ...frameWithoutMac,
    mac: keyedMac(FRAME_MAC_DOMAIN, frameWithoutMac, secret),
  };
}

export function verifySignedFrame(value: unknown, secret: Uint8Array, options: VerifyFrameOptions): SignedFleetFrame {
  const frame = normalizeSignedFrame(value);
  if (frame.groupId !== options.expectedGroupId) {
    throw new Error("Pi Fleet frame belongs to the wrong group");
  }
  if (frame.targetSessionId !== options.expectedTargetSessionId) {
    throw new Error("Pi Fleet frame targets another session");
  }
  if (frame.targetEndpointId !== options.expectedTargetEndpointId) {
    throw new Error("Pi Fleet frame targets another endpoint instance");
  }
  const now = options.now ?? Date.now();
  const maxClockSkewMs = options.maxClockSkewMs ?? DEFAULT_CLOCK_SKEW_MS;
  if (Math.abs(now - frame.issuedAt) > maxClockSkewMs) {
    throw new Error("Pi Fleet frame expired outside the accepted clock window");
  }
  const { mac, ...unsigned } = frame;
  const key = frame.payload.kind === "shutdown" ? options.shutdownKey : secret;
  if (!key) throw new Error("Pi Fleet shutdown is not authorized");
  const expected = keyedMac(FRAME_MAC_DOMAIN, unsigned, key);
  if (!safeMacEqual(mac, expected)) throw new Error("Pi Fleet frame authentication failed");
  const replayKey = [frame.senderSessionId, frame.senderEndpointId, frame.requestId, frame.nonce].join(":");
  if (options.replay && !options.replay.accept(replayKey, now)) {
    throw new Error("Pi Fleet frame was replayed");
  }
  return frame;
}

export function createSignedEndpointManifest(
  input: UnsignedEndpointManifest,
  secret: Uint8Array,
): SignedEndpointManifest {
  const manifestWithoutMac = {
    version: FLEET_PROTOCOL_VERSION as typeof FLEET_PROTOCOL_VERSION,
    ...normalizeUnsignedEndpointManifest(input),
  };
  return {
    ...manifestWithoutMac,
    mac: keyedMac(MANIFEST_MAC_DOMAIN, manifestWithoutMac, secret),
  };
}

export function verifySignedEndpointManifest(
  value: unknown,
  secret: Uint8Array,
  options: { expectedGroupId: string; expectedEndpointId: string },
): SignedEndpointManifest {
  const manifest = normalizeSignedEndpointManifest(value);
  if (manifest.groupId !== options.expectedGroupId) {
    throw new Error("Pi Fleet endpoint manifest belongs to the wrong group");
  }
  if (manifest.endpointId !== options.expectedEndpointId) {
    throw new Error("Pi Fleet endpoint manifest identity does not match its filename");
  }
  if (manifest.socketName !== `${manifest.endpointId}.sock`) {
    throw new Error("Pi Fleet endpoint manifest socket does not match its identity");
  }
  const { mac, ...unsigned } = manifest;
  const expected = keyedMac(MANIFEST_MAC_DOMAIN, unsigned, secret);
  if (!safeMacEqual(mac, expected)) {
    throw new Error("Pi Fleet endpoint manifest authentication failed");
  }
  return manifest;
}

function normalizeUnsignedFrame(value: UnsignedFleetFrame): UnsignedFleetFrame {
  if (!isRecord(value)) throw new Error("Pi Fleet frame must be an object");
  assertExactKeys(
    value,
    [
      "groupId",
      "issuedAt",
      "nonce",
      "payload",
      "requestId",
      "senderEndpointId",
      "senderSessionId",
      "targetEndpointId",
      "targetSessionId",
    ],
    "frame",
  );
  return normalizeUnsignedFrameFields(value);
}

function normalizeUnsignedFrameFields(value: Record<string, unknown>): UnsignedFleetFrame {
  const groupId = value.groupId;
  if (typeof groupId !== "string" || !GROUP_ID.test(groupId)) {
    throw new Error("Pi Fleet frame group id is invalid");
  }
  return {
    groupId,
    requestId: requiredId(value.requestId, "request id"),
    targetSessionId: requiredId(value.targetSessionId, "target session id"),
    targetEndpointId: requiredEndpointId(value.targetEndpointId, "target endpoint id"),
    senderSessionId: requiredId(value.senderSessionId, "sender session id"),
    senderEndpointId: requiredEndpointId(value.senderEndpointId, "sender endpoint id"),
    issuedAt: finiteInteger(value.issuedAt, "frame issued time"),
    nonce: requiredId(value.nonce, "frame nonce"),
    payload: validatePayload(value.payload),
  };
}

function normalizeSignedFrame(value: unknown): SignedFleetFrame {
  if (!isRecord(value)) throw new Error("Pi Fleet frame must be an object");
  assertExactKeys(
    value,
    [
      "groupId",
      "issuedAt",
      "mac",
      "nonce",
      "payload",
      "requestId",
      "senderEndpointId",
      "senderSessionId",
      "targetEndpointId",
      "targetSessionId",
      "version",
    ],
    "signed frame",
  );
  if (value.version !== FLEET_PROTOCOL_VERSION) {
    throw new Error("Pi Fleet frame protocol version is unsupported");
  }
  const normalized = normalizeUnsignedFrameFields(value);
  if (typeof value.mac !== "string" || !BASE64URL_MAC.test(value.mac)) {
    throw new Error("Pi Fleet frame authentication tag is invalid");
  }
  return { version: FLEET_PROTOCOL_VERSION, ...normalized, mac: value.mac };
}

function normalizeUnsignedEndpointManifest(value: UnsignedEndpointManifest): UnsignedEndpointManifest {
  if (!isRecord(value)) throw new Error("Pi Fleet endpoint manifest must be an object");
  assertExactKeys(
    value,
    ["endpointId", "groupId", "pid", "publishedAt", "sessionId", "socketName"],
    "endpoint manifest",
  );
  return normalizeUnsignedEndpointManifestFields(value);
}

function normalizeUnsignedEndpointManifestFields(value: Record<string, unknown>): UnsignedEndpointManifest {
  const groupId = value.groupId;
  if (typeof groupId !== "string" || !GROUP_ID.test(groupId)) {
    throw new Error("Pi Fleet endpoint manifest group id is invalid");
  }
  const endpointId = requiredEndpointId(value.endpointId, "endpoint manifest id");
  const socketName = value.socketName;
  if (typeof socketName !== "string" || socketName !== `${endpointId}.sock`) {
    throw new Error("Pi Fleet endpoint manifest socket name is invalid");
  }
  const pid = finiteInteger(value.pid, "endpoint manifest process id");
  if (pid < 1) throw new Error("Pi Fleet endpoint manifest process id is invalid");
  return {
    groupId,
    endpointId,
    sessionId: requiredId(value.sessionId, "endpoint manifest session id"),
    socketName,
    pid,
    publishedAt: finiteInteger(value.publishedAt, "endpoint manifest publication time"),
  };
}

function normalizeSignedEndpointManifest(value: unknown): SignedEndpointManifest {
  if (!isRecord(value)) throw new Error("Pi Fleet endpoint manifest must be an object");
  assertExactKeys(
    value,
    ["endpointId", "groupId", "mac", "pid", "publishedAt", "sessionId", "socketName", "version"],
    "signed endpoint manifest",
  );
  if (value.version !== FLEET_PROTOCOL_VERSION) {
    throw new Error("Pi Fleet endpoint manifest protocol version is unsupported");
  }
  const normalized = normalizeUnsignedEndpointManifestFields(value);
  if (typeof value.mac !== "string" || !BASE64URL_MAC.test(value.mac)) {
    throw new Error("Pi Fleet endpoint manifest authentication tag is invalid");
  }
  return { version: FLEET_PROTOCOL_VERSION, ...normalized, mac: value.mac };
}

function keyedMac(domain: string, value: object, secret: Uint8Array): string {
  const key = Buffer.from(secret);
  if (key.length !== 32) throw new Error("Pi Fleet group secret must be exactly 32 bytes");
  return createHmac("sha256", key).update(domain).update(canonicalJson(value)).digest("base64url");
}

function safeMacEqual(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Pi Fleet frame contains a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  throw new Error("Pi Fleet frame contains unsupported data");
}
