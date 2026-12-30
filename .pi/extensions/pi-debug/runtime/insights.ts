import { isAbsolute } from "node:path";
import type { ExtensionAPI, ExtensionContext, SourceInfo, ToolExposure } from "@earendil-works/pi-coding-agent";
import type { ProviderRequestDiagnostic } from "./provider-request.js";
import { resolveOwningPackage } from "./snapshot.js";

export { createContextMeter } from "./context.js";

const MAX_ITEMS = 25;
const EXPOSURES: readonly ToolExposure[] = ["direct", "model-only", "codemode", "deferred", "hidden"];

// Match on the original names. Never turn a path into a displayable basename.
function displayName(name: string, packageName = false) {
  if (name.length > 128 || /^(?:file|[a-z]):/iu.test(name)) return "[redacted]";
  const safe = packageName ? /^(?:@[\w-][\w.-]*\/)?[\w-][\w.-]*$/u : /^[\p{L}\p{N}_-][\p{L}\p{N}_.:-]*$/u;
  return safe.test(name) ? name : "[redacted]";
}

export function inspectTools(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  latest: ProviderRequestDiagnostic | undefined,
  toolName?: string,
) {
  const registered = new Map<string, ToolExposure | null>();
  for (const { name, exposure } of pi.getAllTools()) {
    const ambiguous = registered.has(name) && registered.get(name) !== exposure;
    registered.set(name, ambiguous || !EXPOSURES.includes(exposure) ? null : exposure);
  }
  const active = new Set(pi.getActiveTools());
  const nested = "tools" in ctx ? ctx.tools : undefined;
  const callable =
    Array.isArray(nested) && nested.every((tool) => typeof tool?.name === "string")
      ? new Set(nested.map(({ name }) => name))
      : undefined;

  const evidence = latest?.toolMetadataVersion === 1 ? latest : undefined;
  const names = toolName === undefined ? [...registered.keys()].sort() : [toolName];
  const items = names.slice(0, MAX_ITEMS).map((name) => ({
    name: displayName(name),
    registered: registered.has(name),
    exposure: registered.get(name) ?? null,
    active: active.has(name),
    callable: callable?.has(name) ?? null,
    lastDeclared: evidence?.topLevelToolNames.includes(name)
      ? true
      : evidence?.topLevelToolNamesComplete
        ? false
        : null,
    // The transcript extraction has no completeness guarantee, even for a complete top-level list.
    lastInTranscript: evidence?.transcriptToolNames.includes(name) ? true : null,
  }));
  return { items, omittedCount: names.length - items.length };
}

type ConflictKind = "tool" | "command" | "packageVersions" | "packageSources";

export function findConflicts(pi: ExtensionAPI) {
  const groups: Record<ConflictKind, Map<string, Set<string>>> = {
    tool: new Map(),
    command: new Map(),
    packageVersions: new Map(),
    packageSources: new Map(),
  };

  function add(kind: ConflictKind, name: string, identity: string) {
    const identities = groups[kind].get(name) ?? new Set<string>();
    identities.add(identity);
    groups[kind].set(name, identities);
  }

  function observe(kind: "tool" | "command", name: string, info: SourceInfo) {
    if (!info?.path) return;
    add(kind, name, info.path);
    if (info.origin !== "package" || !isAbsolute(info.path)) return;
    const owner = resolveOwningPackage(info.path);
    if (!owner?.name) return;
    add("packageSources", owner.name, owner.root);
    if (owner.version) add("packageVersions", owner.name, owner.version);
  }

  for (const tool of pi.getAllTools()) observe("tool", tool.name, tool.sourceInfo);
  for (const command of pi.getCommands()) observe("command", command.name, command.sourceInfo);

  const items: { kind: ConflictKind; name: string; count: number }[] = [];
  let omittedCount = 0;
  for (const kind of Object.keys(groups) as ConflictKind[]) {
    for (const [name, identities] of groups[kind]) {
      if (identities.size < 2) continue;
      if (items.length === MAX_ITEMS) omittedCount++;
      else items.push({ kind, name: displayName(name, kind.startsWith("package")), count: identities.size });
    }
  }
  return {
    scope:
      "Exact public tool and command names across distinct entry points, and manifest versions and roots per package. No inference about shadowed registrations or numeric suffixes.",
    items,
    omittedCount,
  };
}
