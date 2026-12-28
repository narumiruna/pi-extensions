import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { validateConfigName } from "../../engine/settings/settings-validation.js";
import { throwIfAborted } from "../../engine/sync/signals.js";
import { errorMessage } from "../../engine/sync/sync-errors.js";
import { safeTerminalText } from "../../engine/text.js";

export async function promptInitialSetupName(ctx: ExtensionCommandContext, signal?: AbortSignal) {
  while (!signal?.aborted) {
    const hint = "For example: home or work. Leave blank for default.";
    const guidance = ctx.mode === "tui" ? ctx.ui.theme.fg("muted", hint) : hint;
    const value = await ctx.ui.input(`Sync setup name\n${guidance}`, undefined, { signal });
    throwIfAborted(signal);
    if (value === undefined) return undefined;
    const name = value.trim() || "default";
    try {
      if (name.includes("<") || name.includes(">")) {
        throw new Error("Replace example placeholders with your own name.");
      }
      validateConfigName(name, "sync setup");
      return name;
    } catch (error) {
      ctx.ui.notify(
        `This name cannot be used for the sync setup. ${safeTerminalText(errorMessage(error))} Enter another name (for example, default).`,
        "warning",
      );
    }
  }
  return undefined;
}
