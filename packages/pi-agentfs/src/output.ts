import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";

/** Reserve space for the notice so the complete returned text stays within Pi's limits. */
export function boundedText(text: string): string {
  if (!truncateHead(text).truncated) return text;
  const result = truncateHead(text, { maxBytes: DEFAULT_MAX_BYTES - 128, maxLines: DEFAULT_MAX_LINES - 2 });
  return result.truncated ? `${result.content}\n[Output truncated; excess output was discarded.]` : text;
}
