import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { TUI } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
import { createFileLinks, projectLinkPath } from "../src/file-links.js";

const cwd = resolve("workspace");

it("resolves Markdown destinations once, including Pi Inline's local file URLs", () => {
  const local = join("docs", "筆記 #1.md");
  const fileUrl = pathToFileURL(join(cwd, local)).href;
  expect(projectLinkPath(cwd, "./docs/%E7%AD%86%E8%A8%98%20%231.md#L3")).toBe(local);
  expect(projectLinkPath(cwd, fileUrl)).toBe(local);
  expect(projectLinkPath(cwd, `${fileUrl}#section`)).toBe(local);
  expect(projectLinkPath(cwd, "README.md#heading")).toBe("README.md");
  expect(projectLinkPath(cwd, "./a%2520b.txt")).toBe("a%20b.txt");
});

it("leaves unrelated, ambiguous and non-project links with Pi", () => {
  for (const href of [
    "https://example.test/file",
    "mailto:foo@example.test",
    "custom:note",
    "//host/path",
    "file://host/path",
    "#heading",
    "./readme?view=plain",
    "../outside",
    "%2E%2E/outside",
    pathToFileURL(resolve(cwd, "../outside")).href,
    "./%00",
    "./%1B[2J",
    "./%ZZ",
  ])
    expect(projectLinkPath(cwd, href), href).toBeUndefined();
});

it("follows Pi's renderer proxy and releases only the callback it installed", async () => {
  const { createInteractiveTuiReference } = await import(
    new URL("./modes/interactive/tui-renderer.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
  );
  const open = vi.fn();
  const original = vi.fn();
  const fullscreen = { mode: "fullscreen", hasOverlay: () => false, openUrl: original };
  const regular = { mode: "regular", openUrl: original };
  let current = regular;
  const reference: TUI = createInteractiveTuiReference(() => current);
  const widget = createFileLinks(reference, cwd, open);
  expect(regular.openUrl).toBe(original);
  current = fullscreen;
  expect(widget.render()).toEqual([]);
  fullscreen.openUrl("./README.md");
  expect(open).toHaveBeenCalledExactlyOnceWith("README.md");
  current = regular;
  widget.render();
  expect(fullscreen.openUrl).toBe(original);
  current = fullscreen;
  widget.render();
  const wrapped = fullscreen.openUrl;
  const replacement = vi.fn();
  fullscreen.openUrl = replacement;
  widget.dispose();
  widget.dispose();
  widget.render();
  expect(fullscreen.openUrl).toBe(replacement);
  wrapped("./README.md");
  expect(open).toHaveBeenCalledTimes(1);
  expect(original).toHaveBeenCalledExactlyOnceWith("./README.md");
});

it("does not replace a read-only host callback", () => {
  const host = Object.freeze({ mode: "fullscreen", openUrl: vi.fn() });
  const widget = createFileLinks(host as unknown as TUI, cwd, vi.fn());
  expect(widget.render()).toEqual([]);
  widget.dispose();
});
