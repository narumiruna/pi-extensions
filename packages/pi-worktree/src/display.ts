import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export function safeNotify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error"): void {
  const text = message.replace(/\p{Cc}/gu, "");
  try {
    ctx.ui.notify(text, level);
  } catch {
    console.error(text);
  }
}

export function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
