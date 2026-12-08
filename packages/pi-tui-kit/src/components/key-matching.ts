import { isKittyProtocolActive, type TUI } from "@earendil-works/pi-tui";

import { canonicalizeConfiguredKey } from "../key-matching.js";

export { configuredKeysOverlap as keysOverlap } from "../key-overlap.js";

/** Internal protocol probes use lowercase lookup keys, not public KeyId spelling. */
export function canonicalKeyId(value: string): string | undefined {
  return canonicalizeConfiguredKey(value)?.toLowerCase();
}

export function usesDisambiguatedKeyProtocol(tui: { terminal: { readonly rows: number } }) {
  const terminal = tui.terminal as Partial<TUI["terminal"]> & { readonly modifyOtherKeysActive?: boolean };
  return isKittyProtocolActive() || terminal.kittyProtocolActive === true || terminal.modifyOtherKeysActive === true;
}
