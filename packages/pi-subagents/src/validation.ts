import { contentText, type TextContent } from "@earendil-works/pi-ai";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasControlCharacter(value: string): boolean {
  return /\p{Cc}/u.test(value);
}

export function textContent(content: string | readonly { type?: string; text?: string }[]): string {
  return contentText(
    typeof content === "string"
      ? content
      : content.filter((part): part is TextContent => part?.type === "text" && typeof part.text === "string"),
  );
}
