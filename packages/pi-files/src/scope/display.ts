import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";

export function displayPath(path: string): string {
  return JSON.stringify(path).replace(
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/gu,
    escapeCharacter,
  );
}

export function displayFilePath(path: string): string {
  const quoted = displayPath(path);
  return quoted === `"${path}"` && !/^\s|\s$| {2}/u.test(path) ? path : quoted;
}

function escapeCharacter(character: string): string {
  return Array.from(character, (part) => {
    const point = part.codePointAt(0) ?? 0;
    return point > 0xffff ? `\\u{${point.toString(16)}}` : `\\u${point.toString(16).padStart(4, "0")}`;
  }).join("");
}

export function displayError(error: unknown): string {
  return sanitizeTerminalText(error instanceof Error ? error.message : String(error));
}
