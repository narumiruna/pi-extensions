import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { HistoryRequest } from "../engine/host.js";
import { safeTerminalText } from "./terminal-text.js";

export async function showHistory(ctx: ExtensionContext, request: HistoryRequest, signal?: AbortSignal) {
  const { snapshots, lastApplied, previewRollback, currentSnapshot } = request;
  const appliedDetails = lastApplied
    ? `Last applied snapshot ID: ${safeTerminalText(lastApplied)}\nApplication time: unavailable. Snapshot dates are creation times.`
    : "Last applied snapshot ID: unavailable.";
  if (snapshots.length === 0 && !request.repair) {
    ctx.ui.notify(`No remote pi-sync history found.\n${appliedDetails}`, "info");
    return;
  }

  if (!previewRollback) {
    ctx.ui.notify(
      [
        appliedDetails,
        ...snapshots.map(
          (item) =>
            `${safeTerminalText(item.snapshotRef)} ${safeTerminalText(item.createdAt)} ${safeTerminalText(item.machine)}`,
        ),
      ].join("\n"),
      "info",
    );
    if (!request.repair) return;
  }

  const labels = previewRollback
    ? snapshots.map(
        (item, index) =>
          `${index + 1}. ${safeTerminalText(item.createdAt)} · ${safeTerminalText(item.machine)} · ${safeTerminalText(item.snapshotId)}${item.snapshotId === currentSnapshot ? " (current)" : ""}${item.syncSessions ? " · sessions" : ""}`,
      )
    : [];
  const setupName = safeTerminalText(request.setupName);
  const repairChoice = "Repair active snapshot history";
  const selected = await ctx.ui.select(
    [
      `History for sync setup “${setupName}”`,
      appliedDetails,
      ...(labels.length > 0 ? ["Choose a snapshot to preview rollback."] : []),
      ...(request.repair ? ["The active WebDAV snapshot is missing from History."] : []),
    ].join("\n\n"),
    [...labels, ...(request.repair ? [repairChoice] : []), "Back"],
    { signal },
  );
  if (selected === repairChoice && request.repair) return "repair" as const;
  const index = labels.indexOf(selected ?? "");
  return index >= 0 ? index : undefined;
}
