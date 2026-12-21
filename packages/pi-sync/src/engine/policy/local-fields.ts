import { isSupportedSnapshotVersion, type Snapshot, type SnapshotObservation } from "../snapshot/snapshot-types.js";
import { requireLegacyTransferPolicy } from "./selection.js";

export function normalizeLocalFields(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 128 ||
    value.some(
      (field) =>
        typeof field !== "string" ||
        !field ||
        field.length > 128 ||
        /[\p{Cc}\p{Cf}\p{Cs}]/u.test(field) ||
        ["__proto__", "constructor", "prototype"].includes(field),
    )
  )
    throw new Error("localFields must be at most 128 safe settings.json root field names.");
  if (new Set(value).size !== value.length) throw new Error("Duplicate localFields rule.");
  for (const [first, second] of [
    ["defaultProvider", "defaultModel"],
    ["skills", "enableSkillCommands"],
    ["queueMode", "steeringMode"],
    ["websockets", "transport"],
    ["enableAnalytics", "trackingId"],
  ]) {
    if (value.includes(first) !== value.includes(second))
      throw new Error("Coupled settings fields must be excluded together.");
  }
  return [...value].sort();
}

export function sameLocalFields(left: unknown, right: unknown) {
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(normalizeLocalFields(left)) === JSON.stringify(normalizeLocalFields(right));
}

export function validateSnapshotFieldPolicy(snapshot: Pick<Snapshot, "version" | "localFields">) {
  requireLegacyTransferPolicy(snapshot);
  if (!isSupportedSnapshotVersion(snapshot.version)) throw new Error("Unsupported snapshot format.");
  if (snapshot.version === 1 && snapshot.localFields !== undefined)
    throw new Error("Portable field policy requires snapshot version 2.");
  if (snapshot.version !== 1) {
    if (snapshot.version === 2 && snapshot.localFields === undefined)
      throw new Error("Snapshot version 2 requires explicit localFields rules.");
    normalizeLocalFields(snapshot.localFields);
  }
}

export function requireCanonicalFieldSettingsPath(snapshot: Snapshot) {
  assertCanonicalFieldSettingsPath(snapshot.files, snapshot.selection?.scope);
}

export function assertCanonicalFieldSettingsPath(
  files: SnapshotObservation["files"],
  scope: SnapshotObservation["scope"],
) {
  if (scope && files.some(({ path }) => path !== "settings.json" && path.toLowerCase() === "settings.json"))
    throw new Error(
      "Directory scope requires the exact settings.json spelling when machine-local fields are configured.",
    );
}
