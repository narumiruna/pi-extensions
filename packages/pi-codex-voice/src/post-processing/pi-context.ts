import { win32 } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const MAX_CHARACTERS = 2_000;

export function getContext(
  ctx: Pick<ExtensionContext, "cwd" | "sessionManager">,
  mode: "none" | "recent",
): string | undefined {
  if (mode !== "recent") return undefined;

  const directory = win32.basename(ctx.cwd);
  const header = directory ? Array.from(`Directory: ${directory}`).slice(0, MAX_CHARACTERS) : [];
  let remaining = MAX_CHARACTERS - header.length;
  const messages: string[] = [];
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0 && messages.length < 4 && remaining > 0; i--) {
    const entry = branch[i];
    if (entry.type !== "message") continue;
    const { role } = entry.message;
    if (role !== "user" && role !== "assistant") continue;
    const { content } = entry.message;
    const visible =
      typeof content === "string"
        ? content
        : content.flatMap((part) => (part.type === "text" ? part.text : [])).join("\n");
    const text = visible.trim();
    if (!text) continue;

    const prefix = `${role}: `;
    remaining -= prefix.length + (header.length || messages.length ? 1 : 0);
    if (remaining <= 0) break;
    const tail = Array.from(text.slice(-2 * remaining)).slice(-remaining);
    messages.unshift(prefix + tail.join(""));
    remaining -= tail.length;
  }
  return [header.join(""), ...messages].filter(Boolean).join("\n") || undefined;
}
