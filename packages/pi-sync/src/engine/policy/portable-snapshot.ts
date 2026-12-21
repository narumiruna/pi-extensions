import type { Snapshot } from "../snapshot/snapshot-types.js";
import { compileSyncPolicyExclude, configuredSnapshotPathMatcher } from "./directory.js";
import { requireCanonicalFieldSettingsPath, validateSnapshotFieldPolicy } from "./local-fields.js";
import { validateSnapshotSelection } from "./selection.js";
import { assertAgentDirectorySnapshotBound } from "./snapshot-bounds.js";

export function assertPortableSnapshot(
  snapshot: Snapshot,
  readSettingsFields: (bytes: Buffer) => ReadonlyMap<string, unknown>,
) {
  validateSnapshotFieldPolicy(snapshot);
  validateSnapshotSelection(snapshot);
  const selection = snapshot.selection;
  if (selection?.scope) {
    const selected = configuredSnapshotPathMatcher(selection);
    if (snapshot.files.some((file) => typeof file?.path !== "string" || !selected(file.path)))
      throw new Error("Portable snapshot retains excluded or unsafe agent-directory paths.");
    assertAgentDirectorySnapshotBound(snapshot.files);
  } else {
    const excludedPath = compileSyncPolicyExclude(selection ?? {});
    if (snapshot.files.some((file) => excludedPath(file.path)))
      throw new Error("Portable snapshot retains excluded paths.");
  }
  if (snapshot.version === 1 || !snapshot.localFields?.length) return;
  requireCanonicalFieldSettingsPath(snapshot);
  try {
    for (const entry of snapshot.files) {
      if (typeof entry?.path !== "string" || entry.path.toLowerCase() !== "settings.json") continue;
      const fields = readSettingsFields(Buffer.from(entry.contentBase64, "base64"));
      if (snapshot.localFields.some((field) => fields.has(field))) throw new Error("Excluded field.");
    }
  } catch {
    throw new Error("Portable snapshot settings.json retains excluded fields or has an unsupported document.");
  }
}
