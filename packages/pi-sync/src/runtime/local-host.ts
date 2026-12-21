import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, realpathSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { type ExtensionContext, getAgentDir, withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import lockfile from "proper-lockfile";
import type { DebugEvent } from "../engine/debug-log.js";
import { configureEngineHost, type EngineContext, getEngineRoot } from "../engine/host.js";
import { SyncPeerError } from "../engine/sync/sync-errors.js";
import { setSyncStatus } from "../ui/sync-status.js";
import { canonicalRootGuard } from "./identity.js";
import { assertLegacyOwnerAllowsWrite, inspectLegacyOwner } from "./legacy-owner.js";
import { withCleanup } from "./lifecycle.js";
import { sessionPathsOverlap, sessionPresenceReader } from "./session-presence.js";

export function createLocalOwner(ctx: ExtensionContext) {
  const configured = path.resolve(getAgentDir());
  let root = configured;
  try {
    root = realpathSync(configured);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let guard = existsSync(root) ? canonicalRootGuard(root) : undefined;
  const assertRoot = () => {
    if (!guard && existsSync(root)) guard = canonicalRootGuard(root);
    guard?.();
  };
  const manager = ctx.sessionManager;
  const presence = sessionPresenceReader(root);
  return { root, assertRoot, manager, presence, writeDebug: undefined as ((event: DebugEvent) => void) | undefined };
}

export type LocalOwner = ReturnType<typeof createLocalOwner>;
const scope = new AsyncLocalStorage<{ owner: LocalOwner; requestReload?: () => Promise<void> }>();
export const SYNC_BINDING_UNAVAILABLE = "Pi Sync session changed. Use /reload before retrying.";

export function installLocalHost() {
  configureEngineHost({
    root: () => {
      const state = scope.getStore();
      state?.owner.assertRoot();
      return state?.owner.root ?? path.resolve(getAgentDir());
    },
    allowConfigMigration: () => inspectLegacyOwner(getEngineRoot()).allowed,
    validateWrite: () => assertLegacyOwnerAllowsWrite(getEngineRoot()),
    hasOtherProcess: () => requireOwner().presence.hasOtherProcess(),
    mutate: async (target, action) => {
      const owner = requireOwner();
      return withFileMutationQueue(target, async () => {
        owner.assertRoot();
        assertLegacyOwnerAllowsWrite(owner.root);
        if (target !== path.join(owner.root, "settings.json")) return action();
        const info = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
        });
        if (!info?.isFile()) throw new Error("Create settings.json through Pi before syncing it.");
        const release = await lockfile.lock(target, { realpath: false });
        return withCleanup(action, release);
      });
    },
    checkSessionWrite: async (targets) => {
      const owner = requireOwner();
      await owner.presence.check(targets);
      validateSessionWrite(owner, targets, "preflight");
    },
    protectSessionWrite: (targets, action) => {
      const owner = requireOwner();
      return owner.presence.protect(targets, action, () => validateSessionWrite(owner, targets, "write"));
    },
    review: async (ctx, request, signal, isCurrent) => {
      const { confirmMergeReview } = await import("../ui/merge-review.js");
      if (!isCurrent() || signal?.aborted) return false;
      return confirmMergeReview(
        ctx as ExtensionContext,
        request.title,
        request.content,
        signal,
        isCurrent,
        request.confirmationLabel,
        request.summaryLines,
      );
    },
    status: (ctx, value, presentation) =>
      setSyncStatus(ctx as ExtensionContext, value, presentation as Parameters<typeof setSyncStatus>[2]),
  });
}

function validateSessionWrite(owner: LocalOwner, targets: readonly string[], stage: "preflight" | "write") {
  owner.assertRoot();
  assertLegacyOwnerAllowsWrite(owner.root);
  const active = owner.manager.getSessionFile?.();
  if (active && targets.some((target) => sessionPathsOverlap(active, target))) throw new SyncPeerError(stage);
}

function requireOwner() {
  const owner = scope.getStore()?.owner;
  if (!owner) throw new Error(SYNC_BINDING_UNAVAILABLE);
  owner.assertRoot();
  return owner;
}

export function recordLocalDebug(event: DebugEvent) {
  scope.getStore()?.owner.writeDebug?.(event);
}

export async function engineContext(ctx: ExtensionContext, allowReload = false): Promise<EngineContext> {
  const local = scope.getStore();
  const reload = allowReload ? local?.requestReload : undefined;
  const protectedSessionFiles = local && existsSync(local.owner.root) ? await local.owner.presence.files() : undefined;
  return new Proxy(ctx, {
    get(target, key) {
      if (key === "protectedSessionFiles") return protectedSessionFiles;
      if (key === "currentSessionFiles" && local) return () => local.owner.presence.files();
      if (key === "reload") return reload;
      return Reflect.get(target, key, target);
    },
  });
}

export function withLocalOwner<C extends ExtensionContext, T>(
  owner: LocalOwner,
  ctx: C,
  action: (ctx: C) => T,
  requestReload?: () => Promise<void>,
): T {
  const state = { owner, requestReload };
  const ui = new Proxy(ctx.ui, {
    get(target, key) {
      if (key !== "custom") return Reflect.get(target, key, target);
      return (
        factory: Parameters<ExtensionContext["ui"]["custom"]>[0],
        options?: Parameters<ExtensionContext["ui"]["custom"]>[1],
      ) => {
        const wrap = (component: Awaited<ReturnType<typeof factory>>) => {
          const methods = new Map<PropertyKey, { original: unknown; bound: unknown }>();
          return new Proxy(component, {
            get(original, method) {
              const value: unknown = Reflect.get(original, method, original);
              if (typeof value !== "function") return value;
              const saved = methods.get(method);
              if (saved?.original === value) return saved.bound;
              const bound = (...args: unknown[]) => scope.run(state, () => Reflect.apply(value, original, args));
              methods.set(method, { original: value, bound });
              return bound;
            },
          });
        };
        const invoke = (...args: Parameters<typeof factory>) => {
          const component = scope.run(state, () => factory(...args));
          return component instanceof Promise ? component.then(wrap) : wrap(component);
        };
        return target.custom(
          factory.constructor.name === "AsyncFunction" ? async (...args) => invoke(...args) : invoke,
          options,
        );
      };
    },
  });
  const scoped = new Proxy(ctx, {
    get(target, key) {
      return key === "ui" ? ui : Reflect.get(target, key, target);
    },
  });
  return scope.run(state, () => action(scoped));
}
