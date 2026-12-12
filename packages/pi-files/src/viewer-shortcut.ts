import { isKittyProtocolActive, type KeybindingsManager, type KeyId } from "@earendil-works/pi-tui";
import { configuredKeysOverlap } from "@narumitw/pi-tui-kit/key-overlap";
import { canonicalizeConfiguredKey } from "@narumitw/pi-tui-kit/key-syntax";

export function shortcutsOverlap(first: KeyId, second: KeyId) {
  return configuredKeysOverlap(first, second, { disambiguatedKeyProtocol: isKittyProtocolActive() });
}

export function focusShortcutError(
  key: KeyId,
  browser: KeyId | null,
  bindings?: KeybindingsManager,
): string | undefined {
  const canonical = canonicalizeConfiguredKey(key);
  if (!canonical || !/^(?:f\d+$|(?:shift\+)?(?:ctrl|alt|super)\+)/u.test(canonical)) {
    return "Use a function key or a combination with Ctrl, Alt, or Super. Text keys stay available for typing.";
  }
  const reserved: (KeyId | null | undefined)[] = [
    "ctrl+c",
    "shift+ctrl+d",
    browser,
    ...Object.values(bindings?.getResolvedBindings?.() ?? {}).flat(),
  ];
  if (reserved.some((other) => other && shortcutsOverlap(canonical, other))) {
    return "This viewer focus shortcut conflicts with Pi or the browser shortcut. Choose another key.";
  }
}
