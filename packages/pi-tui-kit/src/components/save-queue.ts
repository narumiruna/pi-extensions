import type { MenuTransition } from "../types.js";
import type { MenuChangeResponse, MenuScreenComponentOptions, MenuScreenEvent } from "./contracts.js";

export function createSaveQueue<ScreenId extends string, ActionId extends string>(
  options: MenuScreenComponentOptions<ScreenId, ActionId>,
) {
  let pending = Promise.resolve();
  let transition: MenuTransition<ScreenId> | undefined;
  let closing = false;
  let disposed = false;

  function finishAfterSaves(callback: () => void) {
    if (closing || disposed) return;
    closing = true;
    void pending.then(() => {
      if (!disposed) callback();
    });
  }

  return {
    get closed() {
      return closing || disposed;
    },
    enqueue(save: () => Promise<MenuChangeResponse<ScreenId>> | undefined, settle: (accepted: boolean) => void) {
      if (closing || disposed) return;
      const operation = pending.then(async () => {
        if (disposed) return;
        let response: MenuChangeResponse<ScreenId> | undefined;
        try {
          response = await save();
        } catch (error) {
          options.onError?.(error);
        }
        if (disposed) return;
        settle(typeof response === "boolean" ? response : (response?.accepted ?? false));
        options.tui.requestRender();
        if (response && typeof response !== "boolean" && response.accepted) {
          if (!transition || transition.kind === "stay") transition = response.transition;
          finishAfterSaves(() => {
            if (transition) options.onTransition?.(transition);
          });
        }
      });
      pending = operation.catch(() => undefined);
    },
    finish(event: MenuScreenEvent) {
      finishAfterSaves(() => options.onEvent(event));
    },
    waitForPending: () => pending,
    dispose() {
      if (disposed) return;
      disposed = true;
      options.onDispose?.();
    },
  };
}
