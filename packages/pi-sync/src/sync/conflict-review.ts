import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { CommandOptions } from "../commands/command-types.js";
import { withTransfer } from "./sync-operations.js";

export async function showConflicts(ctx: ExtensionContext, options: CommandOptions) {
  const { showConflicts } = await import("../engine/sync/conflict-review.js");
  options.signal?.throwIfAborted();
  await withTransfer(ctx, "sync", options, async (owned, input) => showConflicts(owned, input));
}
