import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createSessionPresence, type SessionPresence } from "@narumitw/pi-sync-daemon";

interface Slot {
  root: string;
  registration?: Promise<SessionPresence>;
}

const stateKey = Symbol.for("@narumitw/pi-sync/session-presence/v1");
const processState = globalThis as typeof globalThis & {
  [stateKey]?: { managers: WeakMap<ExtensionContext["sessionManager"], Slot>; handoffs: Map<string, Set<Slot>> };
};

function handoffKey(root: string, previous: string, target: string) {
  return JSON.stringify([root, previous, target]);
}

export function sessionPresence(root: string, manager: ExtensionContext["sessionManager"], previous?: string) {
  processState[stateKey] ??= { managers: new WeakMap(), handoffs: new Map() };
  const state = processState[stateKey];
  const current = manager.getSessionFile?.();
  const directory = current ? (manager.getSessionDir?.() ?? undefined) : undefined;
  const key = previous && current ? handoffKey(root, previous, current) : undefined;
  const candidates = key ? state.handoffs.get(key) : undefined;
  const sameManager = state.managers.get(manager);
  const predecessor = candidates?.size === 1 ? [...candidates][0] : undefined;
  const slot = sameManager?.root === root ? sameManager : (predecessor ?? { root });
  if (key && predecessor === slot) state.handoffs.delete(key);
  state.managers.set(manager, slot);
  async function publish(target: string | undefined, pending: boolean, signal: AbortSignal) {
    if (!current && !target && !slot.registration) return;
    if (pending && current && !target && !directory)
      throw new Error("Cannot determine the pending Pi session directory.");
    signal.throwIfAborted();
    slot.registration ??= createSessionPresence(root).catch((error) => {
      slot.registration = undefined;
      throw error;
    });
    const writer = await slot.registration;
    signal.throwIfAborted();
    const files = [current, target].filter((file): file is string => file !== undefined);
    await writer.publish(files, pending && !target ? directory : undefined, signal);
  }
  return {
    start: (signal: AbortSignal) => publish(undefined, false, signal),
    publish,
    async shutdown(target: string | undefined, signal: AbortSignal) {
      await publish(target, false, signal);
      if (!current || !target || signal.aborted) return;
      const key = handoffKey(root, current, target);
      const candidates = state.handoffs.get(key) ?? new Set<Slot>();
      candidates.add(slot);
      state.handoffs.set(key, candidates);
    },
  };
}
