import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { safeTerminalText } from "./terminal-text.js";

export async function chooseConflict(
  ctx: ExtensionContext,
  groups: readonly { count: number; paths: readonly string[] }[],
  signal?: AbortSignal,
) {
  const labels = groups.map(
    (group, index) =>
      `${index + 1}: ${group.count} paths · ${group.paths
        .map((value) => truncateToWidth(safeTerminalText(value), 80))
        .join(", ")}${group.count > 3 ? ", …" : ""}`,
  );
  const choice = await ctx.ui.select("Review unresolved dependency group", [...labels, "Keep all unresolved"], {
    signal,
  });
  const index = labels.indexOf(choice ?? "");
  return index >= 0 ? index : undefined;
}

export async function resolveConflict(ctx: ExtensionContext, signal?: AbortSignal) {
  const choice = await ctx.ui.select(
    "Resolve the entire reviewed group",
    ["Keep unresolved", "Use local group", "Use remote group"],
    { signal },
  );
  if (choice === "Use local group") return "local" as const;
  if (choice === "Use remote group") return "remote" as const;
}
