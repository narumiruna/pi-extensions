import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { MAX_IMAGE_BYTES } from "../src/artifacts.js";
import { loadInputImages } from "../src/input-images.js";

const png = {
  type: "image" as const,
  mimeType: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==",
};
const webp = {
  type: "image" as const,
  mimeType: "image/webp",
  data: "UklGRhwAAABXRUJQVlA4TBAAAAAvAAAAEM1VICIC0f9oYAIA",
};
const signal = new AbortController().signal;

it("uses only projected image blocks, in order within and across messages", async () => {
  const session = SessionManager.inMemory();
  const add = (...images: (typeof png)[]) =>
    session.appendMessage({ role: "user", content: images, timestamp: Date.now() });
  add(png);
  const keep = add(webp, png);
  add(png);
  session.branch(keep);
  session.appendCompaction("summary", keep, 100);
  const hidden = add(png);
  session.appendContextEdit(hidden, null);
  session.appendCustomMessageEntry("codex-imagegen:result", [{ type: "text", text: "unrelated" }, webp], true);
  add(webp, png);
  const recent = (count: number) =>
    loadInputImages({ count, messages: session.buildSessionProjection().messages }, ".", signal);
  expect((await recent(5)).map(({ data }) => data)).toEqual([webp.data, png.data, webp.data, webp.data, png.data]);
  expect((await recent(1)).map(({ data }) => data)).toEqual([png.data]);
  session.appendCompaction("new summary", null, 100);
  await expect(recent(1)).rejects.toThrow("only 0 are available");
});

it("never substitutes an older image for an invalid or missing recent image", async () => {
  const session = SessionManager.inMemory();
  session.appendMessage({ role: "user", content: [png, { ...png, data: "not an image" }], timestamp: 1 });
  const { messages } = session.buildSessionProjection();
  await expect(loadInputImages({ count: 1, messages }, ".", signal)).rejects.toThrow(/base64/);
  await expect(loadInputImages({ count: 3, messages }, ".", signal)).rejects.toThrow("only 2 are available");
});

it("bounds local files by the remaining total and stops on abort", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "imagegen-inputs-"));
  try {
    await writeFile(join(cwd, "small"), Buffer.from(png.data, "base64"));
    await writeFile(join(cwd, "large"), "");
    await truncate(join(cwd, "large"), MAX_IMAGE_BYTES);
    await expect(loadInputImages(["small", "large"], cwd, signal)).rejects.toThrow("32 MiB");
    await expect(loadInputImages(["small"], cwd, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
