import { AsyncLocalStorage } from "node:async_hooks";
import { isKittyProtocolActive, setKittyProtocolActive, type TUI } from "@earendil-works/pi-tui";

const editorAction = new AsyncLocalStorage<symbol>();

// Pi's Main editor returns void. It stops its TUI synchronously, then calls
// start() and requestRender(true) in finally, even if the editor failed.
async function dispatchEditor(reference: TUI, dispatch: () => void): Promise<void> {
  // Pi's reference wraps every method read. Install and undo the overrides
  // on the renderer itself so method identity and descriptors are stable.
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
    // Keep the borrowed fullscreen viewport. Regular Pi must invalidate its
    // cached rows because the editor launch wrote to the main screen.
    if (parent.mode === "fullscreen") {
      replace("requestRender", (force) => {
        if (!stopped || !current()) requestRender.call(parent, force);
      });
    }
    editorAction.run(action, dispatch);
    // A higher-priority native shortcut can consume the key without opening an editor.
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
): Promise<void> {
  const kittyAtPress = isKittyProtocolActive();
  await Promise.resolve();
  if (!live()) return;
  await child.terminal.drainInput?.();
  if (!live()) return;
  // Draining disables keyboard protocols. Cycle the child even if dispatch is vetoed.
  child.stop({ preserveScreen: true });
  await dispatchEditor(parent, () => {
    // Pi decodes the raw key again. Without its original decoder mode a
    // Kitty Shift+Enter alias can turn into an Alt+Enter submission.
    const drained = isKittyProtocolActive();
    try {
      setKittyProtocolActive(kittyAtPress);
      dispatch();
    } finally {
      setKittyProtocolActive(drained);
    }
  });
  if (!live()) return;
  child.start();
  child.requestRender(true);
}
