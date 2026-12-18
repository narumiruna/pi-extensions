import { relative, resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { runDocumentReview } from "@narumitw/pi-tui-kit/document-review";
import { loadProjectTextFile } from "./file-context.js";
import type { FileContextMenuState } from "./file-context-menu.js";
import { fileReviewUI } from "./file-selection.js";
import { focusShortcutError } from "./viewer-shortcut.js";

export async function showProjectFile(
  ctx: ExtensionContext,
  path: string,
  { shortcut, focusShortcut }: Pick<FileContextMenuState, "shortcut" | "focusShortcut">,
  onReady?: () => void,
): Promise<void> {
  const { cwd, signal } = ctx;
  const file = await loadProjectTextFile(cwd, relative(cwd, resolve(cwd, path)), { signal });
  if (signal?.aborted) return;
  const error = focusShortcut && focusShortcutError(focusShortcut, shortcut);
  if (error) ctx.ui.notify(error, "warning");
  const ui = fileReviewUI(ctx.ui, onReady);
  try {
    await runDocumentReview(
      { mode: ctx.mode, hasUI: ctx.hasUI, ui },
      {
        title: file.path,
        content: file.lines.join("\n"),
        format: /\.(?:md|markdown)$/i.test(file.path) ? { kind: "markdown" } : { kind: "code", filePath: file.path },
        presentation: "floating",
        focusShortcut: error ? undefined : (focusShortcut ?? undefined),
        viewportSize: "adaptive",
        enableSearch: true,
        hint: "close",
        signal,
      },
    );
  } finally {
    ui.dispose();
  }
}
