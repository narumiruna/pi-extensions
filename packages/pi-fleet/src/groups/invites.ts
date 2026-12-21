import { createHash, randomBytes } from "node:crypto";
import { type FleetGroup, INVITE_PREFIX } from "../peers/protocol/data.js";

const GROUP_DOMAIN = "pi-fleet/group/v1\0";
const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/u;

export function createGroup(secret: Uint8Array = randomBytes(32)): FleetGroup {
  const copied = Buffer.from(secret);
  if (copied.length !== 32) throw new Error("Pi Fleet group secret must be exactly 32 bytes");
  const id = createHash("sha256").update(GROUP_DOMAIN).update(copied).digest("hex").slice(0, 32);
  return { id, secret: copied };
}

export function formatInvite(secret: Uint8Array): string {
  return `${INVITE_PREFIX}${createGroup(secret).secret.toString("base64url")}`;
}

export function parseInvite(value: string): FleetGroup {
  if (value !== value.trim() || !value.startsWith(INVITE_PREFIX)) {
    throw new Error("Pi Fleet invite is invalid");
  }
  const encoded = value.slice(INVITE_PREFIX.length);
  if (!BASE64URL_32_BYTES.test(encoded)) throw new Error("Pi Fleet invite is invalid");
  let secret: Buffer;
  try {
    secret = Buffer.from(encoded, "base64url");
  } catch {
    throw new Error("Pi Fleet invite is invalid");
  }
  if (secret.length !== 32 || secret.toString("base64url") !== encoded) {
    throw new Error("Pi Fleet invite is invalid");
  }
  return createGroup(secret);
}
