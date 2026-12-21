import { assertPortableSnapshot } from "../policy/portable-snapshot.js";
import { parseSettingsDocument } from "../sync/json-document.js";
import type { Snapshot } from "./snapshot-types.js";

export function validatePortableSnapshot(snapshot: Snapshot) {
  assertPortableSnapshot(snapshot, (bytes) => parseSettingsDocument(bytes).root.members);
}
