import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import type { SessionProjection } from "@earendil-works/pi-coding-agent";
import { decodeImage, MAX_IMAGE_BYTES } from "./artifacts.js";

type RecentImages = { count: number; messages: SessionProjection["messages"] };
const SIZE_ERROR = "Reference images must total at most 32 MiB before Base64 encoding.";

function recentImages({ messages, count }: RecentImages) {
  const images: { data: string }[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== "user" && message?.role !== "toolResult" && message?.role !== "custom") continue;
    if (!Array.isArray(message.content)) continue;
    for (let j = message.content.length - 1; j >= 0; j--) {
      const block = message.content[j];
      if (block?.type !== "image") continue;
      images.push({ data: block.data });
      if (images.length === count) return images.reverse();
    }
  }
  throw new Error(
    `Requested ${count} recent images, but only ${images.length} are available. Attach the missing images again.`,
  );
}

async function readImage(path: string, remaining: number, signal: AbortSignal) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => {
    throw new Error("Cannot open a referenced image. Check its path and read permissions.");
  });
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size) throw new Error("Expected a non-empty regular image file.");
    const { size } = stat;
    if (size > remaining) throw new Error(SIZE_ERROR);
    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(bytes, offset, size - offset);
      if (!bytesRead) throw new Error("Incomplete image file.");
      offset += bytesRead;
    }
    return bytes.toString("base64");
  } finally {
    await file.close();
  }
}

export async function loadInputImages(source: string[] | RecentImages, cwd: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const inputs = Array.isArray(source) ? source.map((path) => ({ path })) : recentImages(source);
  const images = [];
  let remaining = MAX_IMAGE_BYTES;
  for (const input of inputs) {
    signal.throwIfAborted();
    const data = "path" in input ? await readImage(resolve(cwd, input.path), remaining, signal) : input.data;
    signal.throwIfAborted();
    const image = decodeImage(data);
    remaining -= image.bytes.length;
    if (remaining < 0) throw new Error(SIZE_ERROR);
    images.push({ mimeType: image.mimeType, data });
  }
  return images;
}
