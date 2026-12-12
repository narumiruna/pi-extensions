import type { ExtensionCommandContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle, TUI, TuiMainScreen } from "@earendil-works/pi-tui";
import { createFloatingFocus, isMountedComponent } from "@narumitw/pi-tui-kit/floating-focus";
import { BtwFloatingFrame, type FloatingPage } from "./floating-frame.js";
import { type BtwKeybindingOverrides, getBtwShortcuts } from "./keybindings.js";
import { BtwPasteGuard } from "./paste-guard.js";
import type { BtwFloatingPosition } from "./settings.js";

function focusedComponent(tui: TUI): Component | null | undefined {
  return (tui as TUI & Partial<Pick<TuiMainScreen, "getFocusedComponent">>).getFocusedComponent?.();
}

function nativeEditor(tui: TUI): Component | undefined {
  const component = focusedComponent(tui);
  if (
    component &&
    isMountedComponent(tui, component) &&
    "getText" in component &&
    typeof component.getText === "function" &&
    "setText" in component &&
    typeof component.setText === "function" &&
    "onSubmit" in component &&
    typeof component.onSubmit === "function" &&
    typeof component.handleInput === "function"
  )
    return component;
}

type PageFactory<T> = (
  tui: TUI,
  theme: Theme,
  keys: KeybindingsManager,
  done: (value: T) => void,
) => FloatingPage | Promise<FloatingPage>;
type Outcome = { kind: "closed"; position?: BtwFloatingPosition } | { kind: "failed"; error: unknown };

export type RunBtwFloating = (
  ctx: ExtensionCommandContext,
  run: (ctx: ExtensionCommandContext) => Promise<unknown>,
  overrides?: BtwKeybindingOverrides,
  onReady?: () => void,
  initialPosition?: BtwFloatingPosition,
) => Promise<BtwFloatingPosition | undefined>;

export const runBtwFloating: RunBtwFloating = async (ctx, run, overrides, onReady, initialPosition) => {
  if (ctx.mode !== "tui" || ctx.signal?.aborted) return;
  const controller = new AbortController();
  const signal = controller.signal;
  const ended = Promise.withResolvers<Outcome>();
  const abortError = new DOMException("Pi BTW window closed", "AbortError");
  let frame: BtwFloatingFrame | undefined;
  let mount: ((handle: OverlayHandle) => void) | undefined;
  let workspaceTask: Promise<void> | undefined;
  let disposeFocus: (() => void) | undefined;
  let cancelPage: (() => void) | undefined;
  let closeHost: ((outcome: Outcome) => void) | undefined;
  let finished = false;

  function finish(outcome: Outcome, disposed = false): void {
    if (finished) return;
    finished = true;
    disposeFocus?.();
    controller.abort(abortError);
    cancelPage?.();
    try {
      if (!disposed) closeHost?.(outcome);
    } finally {
      ended.resolve(outcome);
    }
  }

  const closeWindow = () => finish({ kind: "closed", position: frame?.movedPosition });
  const onAbort = () => finish({ kind: "closed" });
  let outcome: Outcome | undefined;
  ctx.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const interaction = ctx.ui.custom<Outcome>(
      (parent, theme, keys, done) => {
        if (signal.aborted) {
          done({ kind: "closed" });
          return { render: () => [], invalidate() {} };
        }
        closeHost = done;
        const main = nativeEditor(parent);
        const paste = new BtwPasteGuard();
        const focus =
          main &&
          createFloatingFocus(parent, main, {
            matchesShortcut: (data) => !paste.consume(data) && getBtwShortcuts(window.tui).matches(data, "switchPane"),
          });
        disposeFocus = focus?.dispose;
        let ready = false;
        const window = new BtwFloatingFrame(
          parent,
          theme,
          keys,
          closeWindow,
          overrides,
          focus && {
            isMainFocused: () => focus.owner() === "target",
            canActivate: () => focus.owner() !== undefined,
            blurred: () => queueMicrotask(focus.reconcile),
          },
          initialPosition,
        );
        frame = window;

        const showPage = <T>(factory: PageFactory<T>): Promise<T> => {
          if (signal.aborted) return Promise.reject(abortError);
          if (cancelPage) return Promise.reject(new Error("pi-btw attempted to open overlapping floating pages."));
          const result = Promise.withResolvers<T>();
          let page: FloatingPage | undefined;
          let closed = false;
          function settle(complete: () => void) {
            if (closed) return;
            closed = true;
            cancelPage = undefined;
            try {
              window.setPage(undefined);
              page?.dispose?.();
              complete();
            } catch (error) {
              result.reject(error);
            }
          }
          cancelPage = () => settle(() => result.reject(abortError));
          try {
            const created = factory(window.tui, theme, keys, (value) => settle(() => result.resolve(value)));
            void Promise.resolve(created)
              .then((component) => {
                if (closed) {
                  component.dispose?.();
                  return;
                }
                page = component;
                window.setPage(page);
                if (!ready && focus?.available()) {
                  ready = true;
                  onReady?.();
                }
              })
              .catch((error: unknown) => settle(() => result.reject(error)));
          } catch (error) {
            settle(() => result.reject(error));
          }
          return result.promise;
        };
        const ui = new Proxy(ctx.ui, {
          get(target, property) {
            if (property === "custom") return showPage;
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function"
              ? (...args: unknown[]) => {
                  signal.throwIfAborted();
                  return Reflect.apply(value, target, args);
                }
              : value;
          },
        });
        const workspaceCtx = Object.create(ctx, {
          ui: { value: ui },
          signal: { value: signal },
        }) as ExtensionCommandContext;
        mount = (nativeHandle) => {
          if (finished) return;
          if (window.canTransferFocus && focus?.mount(nativeHandle)) {
            focus.focus("overlay");
          } else {
            window.disableTransfer();
            if (main && focusedComponent(parent) === main && isMountedComponent(parent, main)) parent.setFocus(window);
          }
          workspaceTask = Promise.resolve()
            .then(() => (signal.aborted ? undefined : run(workspaceCtx)))
            .then(closeWindow, (error: unknown) => finish({ kind: "failed", error }));
        };
        return Object.assign(frame, { dispose: () => finish({ kind: "closed" }, true) });
      },
      {
        overlay: true,
        overlayOptions: () => frame?.overlayOptions ?? {},
        onHandle: (handle) => mount?.(handle),
      },
    );
    outcome = await Promise.race([interaction, ended.promise]);
    if (outcome?.kind === "failed") throw outcome.error;
  } finally {
    ctx.signal?.removeEventListener("abort", onAbort);
    finish({ kind: "closed" }, true);
    await workspaceTask;
  }
  return ctx.signal?.aborted ? undefined : outcome?.position;
};
