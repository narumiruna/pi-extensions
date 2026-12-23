import { isControl, sanitizeTerminal } from "./terminal-sequences.js";

/**
 * Remove terminal control sequences and display-direction controls from untrusted single-line text.
 *
 * This function is only for presentation. Keep raw identities and payloads separate.
 */
export function sanitizeTerminalText(value: string): string {
  return sanitizeTerminal(value, (codePoint) => {
    if (isLineSeparator(codePoint)) return " ";
    return isControl(codePoint) ? "" : String.fromCodePoint(codePoint);
  });
}

function isLineSeparator(codePoint: number): boolean {
  return (
    codePoint === 0x09 ||
    codePoint === 0x0a ||
    codePoint === 0x0d ||
    codePoint === 0x85 ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}
