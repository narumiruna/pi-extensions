import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { MenuContext } from "./types.js";

export function callErrorReporter<Context extends MenuContext>(
  ctx: Context,
  options: { onError?(ctx: Context, error: unknown): void | Promise<void> },
  error: unknown,
): false | { completion: void | Promise<void> } {
  if (!options.onError) return false;
  try {
    return { completion: options.onError(ctx, error) };
  } catch {
    return false;
  }
}

export function notifyInteractionError(
  ctx: MenuContext,
  error: unknown,
  prefix: string,
  sanitize: (message: string) => string,
): void {
  const message = error instanceof Error ? error.message : String(error);
  try {
    (ctx.ui as ExtensionCommandContext["ui"]).notify(`${prefix}${sanitize(message)}`, "error");
  } catch {}
}
