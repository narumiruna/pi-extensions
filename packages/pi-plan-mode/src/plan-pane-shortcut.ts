import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { getKeybindings, isKeyRelease, isKeyRepeat, type KeyId, matchesKey } from "@earendil-works/pi-tui";
import { createPasteGuard } from "@narumitw/pi-tui-kit/input-guard";
import { PLAN_PANE_TOGGLE_KEY as KEY, PLAN_PANE_ADJUST_KEYS } from "./interaction-shortcut.js";

const INPUTS = ["\u001bOS", "\u001b[14~", "\u001b[[D", "\u001b[S", "\u001b[1;1S", "\u001b[14;1~", "\u001b[-24;1u"];

export function paneShortcutAvailable(bindings: Record<string, unknown>, planModeShortcut?: string): boolean {
  const reserved = [
    ...Object.values(bindings).flatMap((value) => (Array.isArray(value) ? value : [value])),
    planModeShortcut,
  ];
  return !reserved.some(
    (key) =>
      typeof key === "string" && INPUTS.some((input) => matchesKey(input, KEY) && matchesKey(input, key as KeyId)),
  );
}

export function floatingAdjustmentKey(
  bindings: Record<string, unknown>,
  mode: "regular" | "fullscreen",
  planModeShortcut?: string,
) {
  const reserved = [
    ...Object.entries(bindings)
      .filter(([name]) => mode === "fullscreen" || !name.startsWith("tui.altScreen."))
      .flatMap(([, value]) => (Array.isArray(value) ? value : [value])),
    planModeShortcut,
  ];
  const nativeSearch = bindings["tui.altScreen.search"];
  if (
    mode === "fullscreen" &&
    (Array.isArray(nativeSearch) ? nativeSearch : [nativeSearch]).some(
      (key) =>
        typeof key === "string" &&
        ["\x03", "\x1b[99;5u", "\x1b[27;5;99~"].some((data) => matchesKey(data, key as KeyId)),
    )
  ) {
    return;
  }
  return PLAN_PANE_ADJUST_KEYS.find(
    ([, code]) => !reserved.some((key) => typeof key === "string" && matchesKey(`\x1b[${code}~`, key as KeyId)),
  )?.[0];
}

export function createPlanPaneShortcut(
  pi: ExtensionAPI,
  toggle: (ctx: ExtensionContext) => void,
  adjust: (ctx: ExtensionContext, data: string, canToggle: boolean) => boolean,
) {
  let registered: boolean | undefined;
  let input:
    | {
        session: ExtensionContext["sessionManager"];
        modeToggleAllowed: boolean;
        paneAllowed: boolean;
        remove(): void;
      }
    | undefined;

  function disposeSession() {
    const previous = input;
    input = undefined;
    previous?.remove();
  }

  return {
    disposeSession,
    allowsModeToggle(ctx: ExtensionContext) {
      return input?.session === ctx.sessionManager && input.modeToggleAllowed;
    },
    startSession(ctx: ExtensionContext, planModeShortcut?: string) {
      disposeSession();
      if (ctx.mode !== "tui" || !ctx.hasUI) return;
      if (registered === undefined) {
        try {
          registered = paneShortcutAvailable(getKeybindings().getResolvedBindings(), planModeShortcut);
        } catch {
          registered = false;
        }
        if (registered) {
          pi.registerShortcut(KEY, {
            description: "Hide or show the Plan pane",
            handler: (shortcutCtx) => {
              if (input?.session === shortcutCtx.sessionManager && input.paneAllowed) toggle(shortcutCtx);
            },
          });
        }
      }
      const classify = createPasteGuard();
      const owner = { session: ctx.sessionManager, modeToggleAllowed: true, paneAllowed: false, remove: () => {} };
      owner.remove = ctx.ui.onTerminalInput((data) => {
        if (input !== owner) return;
        const kind = classify(data);
        owner.modeToggleAllowed = kind === "input" || (kind === "prefix" && data === "\x1b");
        owner.paneAllowed = kind === "input" && !isKeyRelease(data) && !isKeyRepeat(data);
        if (owner.paneAllowed && adjust(ctx, data, registered === true)) return { consume: true };
      });
      input = owner;
    },
  };
}
