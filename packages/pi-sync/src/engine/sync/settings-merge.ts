import { type JsonDocument, jsonEqual, parseSettingsDocument, renderSettingsMembers } from "./json-document.js";
import { mergePackageVersions } from "./package-merge.js";
import { mergeSettingsFields, type SettingsMergeResult } from "./settings-fields.js";

function selectPackages(base: JsonDocument, left: JsonDocument, right: JsonDocument) {
  const packages = mergePackageVersions(
    base.root.members.get("packages")?.node.value,
    left.root.members.get("packages")?.node.value,
    right.root.members.get("packages")?.node.value,
  );
  if (!packages) return undefined;
  const document =
    [left, right].find((source) => jsonEqual(source.root.members.get("packages")?.node.value, packages)) ??
    parseSettingsDocument(Buffer.from(JSON.stringify({ packages })));
  const node = document.root.members.get("packages")?.node;
  return node ? { document, node } : undefined;
}

export function mergeAcceptedSettingsPackages(
  ancestor: Buffer,
  local: Buffer,
  remote: Buffer,
  accepted: Buffer,
): Buffer | undefined {
  try {
    const base = parseSettingsDocument(ancestor);
    const left = parseSettingsDocument(local);
    const right = parseSettingsDocument(remote);
    const document = parseSettingsDocument(accepted);
    const packages = selectPackages(base, left, right);
    if (!packages || jsonEqual(packages.node.value, document.root.members.get("packages")?.node.value))
      return undefined;
    const selected = new Map([...document.root.members].map(([key, member]) => [key, { document, node: member.node }]));
    selected.set("packages", packages);
    return renderSettingsMembers(document, selected);
  } catch {
    return undefined;
  }
}

export function mergeSettingsJson(
  ancestor: Buffer,
  local: Buffer,
  remote: Buffer,
  selections: ReadonlyMap<string, "local" | "remote"> = new Map(),
  preferHigherPackageVersions = false,
): SettingsMergeResult {
  return mergeSettingsFields(
    ancestor,
    local,
    remote,
    selections,
    preferHigherPackageVersions
      ? (key, base, left, right) => (key === "packages" ? selectPackages(base, left, right) : undefined)
      : undefined,
  );
}
