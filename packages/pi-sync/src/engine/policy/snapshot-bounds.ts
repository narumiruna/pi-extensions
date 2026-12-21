import type { SnapshotFile } from "../snapshot/snapshot-types.js";
import { assertAgentDirectoryPathLayout } from "./directory.js";

export function snapshotBase64Size(value: string, filePath: string) {
  if (typeof value !== "string" || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}(?![\s\S])/u.test(value))
    throw new Error(`Invalid base64 content in snapshot file: ${filePath}`);
  const padding = value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0;
  return (value.length / 4) * 3 - padding;
}

export const MAX_AGENT_DIRECTORY_BYTES = 64 * 1024 * 1024;
const MAX_AGENT_DIRECTORY_SETTINGS_BYTES = 1024 * 1024;

export function assertAgentDirectorySettingsSize(bytes: number) {
  if (bytes > MAX_AGENT_DIRECTORY_SETTINGS_BYTES)
    throw new Error("Pi settings.json exceeds the 1 MiB session metadata byte bound.");
}

export function assertAgentDirectorySnapshotBound(files: readonly SnapshotFile[]) {
  assertAgentDirectoryPathLayout(files.map((file) => file.path));
  let bytes = 0;
  for (const file of files) {
    const size = snapshotBase64Size(file.contentBase64, file.path);
    if (file.path.toLowerCase() === "settings.json") assertAgentDirectorySettingsSize(size);
    bytes += size;
    if (bytes > MAX_AGENT_DIRECTORY_BYTES)
      throw new Error("Projected agent directory exceeds the 64 MiB scan byte bound.");
  }
}
