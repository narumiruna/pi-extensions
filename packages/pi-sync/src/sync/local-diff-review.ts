import { realpathSync } from "node:fs";
import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DiffReviewInventory, DiffReviewPreview } from "../engine/diff-review-types.js";
import { type EngineSession, getEngineRoot } from "../engine/host.js";
import { sessionDirFromContext } from "../engine/snapshot/session-paths.js";
import { captureDiffReview, DIFF_REVIEW_RETAINED_LIMIT } from "../engine/sync/diff-review-capture.js";
import { createDiffReviewStore } from "../engine/sync/diff-review-store.js";
import { captureMutationOwner } from "../engine/sync/mutation-owner.js";

export type ActiveDiffReview = Extract<DiffReviewInventory, { kind: "review" }> & {
  read(fileId: string, signal?: AbortSignal): Promise<DiffReviewPreview>;
  close(): Promise<void>;
};
export type OpenDiffReviewResult = ActiveDiffReview | Extract<DiffReviewInventory, { kind: "unavailable" }>;

const openings = new WeakMap<ExtensionContext["sessionManager"], AbortController>();
const reviews = createDiffReviewStore();

function canonicalSessionPath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (!path.isAbsolute(value)) throw new Error("Pi session paths must be absolute.");
  const missing: string[] = [];
  let current = path.resolve(value);
  for (;;) {
    try {
      return path.join(realpathSync(current), ...missing.toReversed());
    } catch (error) {
      const parent = path.dirname(current);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === current) throw error;
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

export async function openDiffReview(
  ctx: ExtensionContext,
  setup: string | undefined,
  fingerprint: string | undefined,
  captureSignal?: AbortSignal,
  ownerSignal?: AbortSignal,
): Promise<OpenDiffReviewResult> {
  if (ctx.mode !== "tui" || !ctx.hasUI) throw new Error("File previews require a live TUI session.");
  captureSignal?.throwIfAborted();
  ownerSignal?.throwIfAborted();
  const manager: ExtensionContext["sessionManager"] & EngineSession = ctx.sessionManager;
  const validateSession = captureMutationOwner(ctx, ownerSignal);
  const root = getEngineRoot();
  const cwd = ctx.cwd;
  const sessionDir = canonicalSessionPath(sessionDirFromContext(ctx));
  const sessionFile = canonicalSessionPath(manager.getSessionFile?.());
  const usesDefaultSessionDir = manager.usesDefaultSessionDir?.();
  const validate = () => {
    validateSession();
    ctx.isIdle();
    if (
      ctx.mode !== "tui" ||
      !ctx.hasUI ||
      ctx.cwd !== cwd ||
      canonicalSessionPath(sessionDirFromContext(ctx)) !== sessionDir ||
      canonicalSessionPath(manager.getSessionFile?.()) !== sessionFile ||
      manager.usesDefaultSessionDir?.() !== usesDefaultSessionDir
    )
      throw new Error("The Sync review owner changed.");
  };
  validate();
  const controller = new AbortController();
  const previous = openings.get(manager);
  openings.set(manager, controller);
  previous?.abort(new DOMException("Sync review replaced", "AbortError"));
  const lifetime = ownerSignal ? AbortSignal.any([controller.signal, ownerSignal]) : controller.signal;
  const signal = captureSignal ? AbortSignal.any([lifetime, captureSignal]) : lifetime;
  const close = () => {
    if (openings.get(manager) === controller) openings.delete(manager);
    controller.abort(new DOMException("Sync review closed", "AbortError"));
  };
  let retained = false;
  try {
    const result = await captureDiffReview(ctx, { root, setup, fingerprint, signal, validate });
    signal.throwIfAborted();
    validate();
    if ("unavailable" in result) return result.unavailable;
    const reading = reviews.retain(result.prepared, lifetime);
    if (!reading) return result.fallback(DIFF_REVIEW_RETAINED_LIMIT);
    retained = true;
    return {
      ...result.prepared.inventory,
      async read(fileId, signal) {
        if (lifetime.aborted) return { kind: "stale" };
        try {
          validate();
        } catch {
          close();
          return { kind: "stale" };
        }
        const preview = await reading.read(fileId, signal);
        if (lifetime.aborted) return { kind: "stale" };
        try {
          validate();
        } catch {
          close();
          return { kind: "stale" };
        }
        signal?.throwIfAborted();
        return preview;
      },
      async close() {
        close();
      },
    };
  } finally {
    if (!retained) close();
  }
}
