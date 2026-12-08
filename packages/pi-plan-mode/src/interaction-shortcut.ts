import type { KeyId } from "@earendil-works/pi-tui";
import { canonicalizeConfiguredKey } from "@narumitw/pi-tui-kit/key-syntax";

export const DEFAULT_INTERACTION_SHORTCUT = "shift+ctrl+s" satisfies KeyId;
export const PLAN_PANE_TOGGLE_KEY = "f4" satisfies KeyId;
export const PLAN_PANE_ADJUST_KEYS = [
  ["f10", "21"],
  ["f11", "23"],
  ["f12", "24"],
] as const;

export function normalizeInteractionShortcut(value: unknown): KeyId | undefined {
  if (typeof value !== "string") return undefined;
  const key = canonicalizeConfiguredKey(value.trim());
  return key && (/^f(?:[1-9]|1[0-2])$/u.test(key) || /(?:^|\+)(?:ctrl|alt|super)\+/u.test(key)) ? key : undefined;
}

export function formatInteractionShortcut(key: KeyId, platform: NodeJS.Platform = process.platform): string {
  const parts = key === "+" ? [] : key.endsWith("++") ? key.slice(0, -2).split("+") : key.split("+");
  const base = key.endsWith("+") ? "+" : (parts.pop() ?? "");
  const option = platform === "darwin" && parts.includes("alt");
  const modifiers = [
    parts.includes("ctrl") && "Ctrl",
    parts.includes("shift") && "Shift",
    parts.includes("alt") && (option ? "Option" : "Alt"),
    parts.includes("super") && "Super",
  ];
  const label = [...modifiers.filter(Boolean), base.charAt(0).toUpperCase() + base.slice(1)].join("+");
  return option ? `${label} (requires Meta)` : label;
}
