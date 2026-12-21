import type { DiffReviewStatus } from "./diff-review-types.js";

const TERMINAL_CONTROLS = /[\p{Cc}\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;

export function safeTerminalText(value: string) {
  return value.replace(TERMINAL_CONTROLS, "?");
}

export function snapshotPathLabel(value: string) {
  return value.replace(TERMINAL_CONTROLS, (character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export const diffCounts = (localCount: number, remoteId: string, remoteCount: number) => [
  `local: ${localCount} files`,
  `remote: ${safeTerminalText(remoteId)} (${remoteCount} files)`,
];

export const diffRow = (change: { path: string; status: DiffReviewStatus }) => {
  const label = { "local-only": "Local only", "remote-only": "Remote only", different: "Different" };
  return `${label[change.status]}: ${snapshotPathLabel(change.path)}`;
};
