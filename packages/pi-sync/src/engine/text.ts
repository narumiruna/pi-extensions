const TERMINAL_CONTROLS = /[\p{Cc}\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

export function safeTerminalText(value: string) {
  return value.replace(TERMINAL_CONTROLS, "?");
}

export function snapshotPathLabel(value: string) {
  return value.replace(TERMINAL_CONTROLS, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
