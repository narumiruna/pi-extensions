import { characterEnd } from "@earendil-works/chord/output";

export const TRUNCATION_MARKER = "… [truncated]";
const markerBytes = Buffer.byteLength(TRUNCATION_MARKER) + 1;

export function truncateText(text: string, maxBytes: number, retain: "head" | "tail" = "head") {
  if (Buffer.byteLength(text) <= maxBytes) return { text, truncated: false };
  const bytes = Buffer.from(text);
  const budget = maxBytes - markerBytes;
  if (retain === "tail") {
    let start = bytes.length - budget;
    while ((bytes[start] & 0xc0) === 0x80) start++;
    return { text: `${TRUNCATION_MARKER}\n${bytes.toString("utf8", start)}`, truncated: true };
  }
  return { text: `${bytes.toString("utf8", 0, characterEnd(bytes, budget))}\n${TRUNCATION_MARKER}`, truncated: true };
}
