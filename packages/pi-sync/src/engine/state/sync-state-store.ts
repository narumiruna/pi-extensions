import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { backendIdentityCoordinates } from "../backends/backend-identity.js";
import { safeName } from "../paths.js";
import { retiredIgnorePolicy } from "../settings/retired-ignore-policy.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import { readJsonIfExists, writeJson } from "./json-file.js";
import { stateDir } from "./state-directory.js";
import type { SyncState } from "./state-types.js";

const STATE_VERSION = 2;

export function syncStateFingerprint(state: SyncState) {
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

export async function readState(profile: string): Promise<SyncState> {
  return (
    (await readJsonIfExists<SyncState>(statePath(profile))) ?? {
      version: STATE_VERSION,
      profile,
      lastFileHashes: {},
    }
  );
}

export async function writeState(profile: string, state: SyncState) {
  await writeJson(statePath(profile), state);
}

export async function readStateForConfig(config: AnySyncConfig): Promise<SyncState> {
  const state = await readJsonIfExists<SyncState>(statePathForConfig(config));
  if (state && Object.hasOwn(state, "ignorePolicyKey")) throw retiredIgnorePolicy("baseline");
  return (
    state ?? {
      version: STATE_VERSION,
      profile: config.snapshotIdentity,
      lastFileHashes: {},
    }
  );
}

export async function writeStateForConfig(
  config: AnySyncConfig,
  state: SyncState,
  snapshot?: import("../snapshot/snapshot-types.js").Snapshot,
  validate: () => void = () => {},
) {
  validate();
  if (snapshot) {
    const { stageMergeBaseline } = await import("./merge-baseline-store.js");
    validate();
    await stageMergeBaseline(config, snapshot, state);
    validate();
  }
  await writeJson(statePathForConfig(config), state);
  validate();
}

export function statePathForConfig(config: AnySyncConfig) {
  const identity = backendIdentityCoordinates(config);
  const hash = createHash("sha256").update(identity).digest("hex").slice(0, 16);
  return path.join(stateDir(), "setups", `${config.backend.type}-${hash}.state.json`);
}

export const PENDING_PUBLICATION =
  "Remote publication not verified. Run /sync sync to check it. Do not republish or delete recovery evidence.";

export function publicationReceiptPath(config: AnySyncConfig) {
  return `${statePathForConfig(config)}.publication.json`;
}

function statePath(profile: string) {
  return path.join(stateDir(), `${safeName(profile)}.state.json`);
}

export function lockPath() {
  return path.join(stateDir(), "lock");
}

export async function ensureStateDir() {
  await fs.mkdir(stateDir(), { recursive: true });
}
