import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { runEditor } from "@narumitw/pi-tui-kit";
import { MAX_PROMPT_CHARS } from "./image-client.js";
import type { ImagegenMenuOwner } from "./menu.js";

export type ImagegenPromptResult = { kind: "submitted"; prompt: string } | { kind: "back" | "close" | "stale" };

export async function showImagegenPrompt(
  ctx: ExtensionCommandContext,
  owner: Pick<ImagegenMenuOwner, "signal" | "isCurrent" | "externalEditorCommand" | "editorHandoff">,
): Promise<ImagegenPromptResult> {
  let prefill: string | undefined;
  while (!owner.signal.aborted && owner.isCurrent()) {
    const result = await runEditor(ctx, {
      title: "Generate Image · Your prompt is sent to ChatGPT. Provider quota applies.",
      prefill,
      externalEditorCommand: owner.externalEditorCommand,
      handoff: owner.editorHandoff,
      signal: owner.signal,
      isCurrent: owner.isCurrent.bind(owner),
    });
    if (owner.signal.aborted || !owner.isCurrent()) break;
    if (result.kind === "closed") return { kind: result.reason };
    if (result.kind !== "submitted") break;
    if (result.value.trim() && result.value.length <= MAX_PROMPT_CHARS) {
      return { kind: "submitted", prompt: result.value };
    }
    ctx.ui.notify(`Enter an image prompt of 1 to ${MAX_PROMPT_CHARS} characters.`, "warning");
    prefill = result.value;
  }
  return { kind: "stale" };
}
