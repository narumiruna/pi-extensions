import { AsyncLocalStorage } from "node:async_hooks";
import { isKittyProtocolActive, setKittyProtocolActive, type TUI } from "@earendil-works/pi-tui";

const editorAction = new AsyncLocalStorage<symbol>();

async function dispatchEditor(reference: TUI, dispatch: () => void): Promise<void> {
  const parent = reference.valueOf() as TUI;
  const action = Symbol();
  const current = () => editorAction.getStore() === action;
  const { promise, resolve } = Promise.withResolvers<void>();
  const { stop, start, requestRender } = parent;
  const restore: Array<() => void> = [];
  let stopped = false;

  function replace<K extends "stop" | "start" | "requestRender">(key: K, method: TUI[K]): void {
    const own = Object.getOwnPropertyDescriptor(parent, key);
    parent[key] = method;
    restore.push(() => {
      if (parent[key] !== method) return;
      if (own) Object.defineProperty(parent, key, own);
      else Reflect.deleteProperty(parent, key);
    });
  }

  try {
    replace("stop", (options) => {
      if (!current()) return stop.call(parent, options);
      stopped = true;
    });
    replace("start", () => {
      if (!stopped || !current()) return start.call(parent);
      resolve();
    });
    if (parent.mode === "fullscreen") {
      replace("requestRender", (force) => {
        if (!stopped || !current()) requestRender.call(parent, force);
      });
    }
    editorAction.run(action, dispatch);
    if (stopped) await promise;
  } finally {
    for (const undo of restore) undo();
  }
}

export async function editSplitPrompt(
  parent: TUI,
  child: TUI,
  live: () => boolean,
  dispatch: () => void,
  resume = live,
): Promise<void> {
  const kittyAtPress = isKittyProtocolActive();
  await Promise.resolve();
  if (!live()) return;
  await child.terminal.drainInput?.();
  if (!resume()) return;
  try {
    child.stop({ preserveScreen: true });
    if (!live()) return;
    await dispatchEditor(parent, () => {
      const drained = isKittyProtocolActive();
      try {
        setKittyProtocolActive(kittyAtPress);
        dispatch();
      } finally {
        setKittyProtocolActive(drained);
      }
    });
  } finally {
    if (resume()) {
      child.start();
      child.requestRender(true);
    }
  }
}
