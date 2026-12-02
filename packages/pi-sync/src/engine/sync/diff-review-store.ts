import type { DiffReviewInventory, DiffReviewPreview } from "../diff-review-types.js";
import { buildDiffReviewPreview, type DiffReviewInput } from "./diff-review-preview.js";

const REVIEW_LIFETIME_MS = 120_000;
const PREVIEW_TIMEOUT_MS = 5_000;
export const DIFF_REVIEW_RETAINED_BYTES = 8 * 1024 * 1024;
const TOTAL_RETAINED_BYTES = 32 * 1024 * 1024;
const MAX_READS = 4;

export interface PreparedDiffReview {
  inventory: Extract<DiffReviewInventory, { kind: "review" }>;
  rows: Map<string, DiffReviewInput>;
  bytes: number;
  staleSetup(signal: AbortSignal): Promise<boolean>;
}

export function createDiffReviewStore({ lifetime = REVIEW_LIFETIME_MS, totalBytes = TOTAL_RETAINED_BYTES } = {}) {
  let retainedBytes = 0;
  let activeReads = 0;
  return {
    retain({ rows, bytes, staleSetup }: PreparedDiffReview, owner: AbortSignal) {
      owner.throwIfAborted();
      if (bytes > DIFF_REVIEW_RETAINED_BYTES || retainedBytes + bytes > totalBytes) return;
      const controller = new AbortController();
      const expiry = performance.now() + lifetime;
      let reading = false;
      const close = () => {
        if (controller.signal.aborted) return;
        retainedBytes -= bytes;
        rows.clear();
        owner.removeEventListener("abort", close);
        clearTimeout(timer);
        controller.abort();
      };
      const timer = setTimeout(close, lifetime);
      timer.unref();
      owner.addEventListener("abort", close, { once: true });
      retainedBytes += bytes;
      const isCurrent = () => {
        if (performance.now() >= expiry) close();
        return !controller.signal.aborted;
      };
      return {
        async read(fileId: string, signal?: AbortSignal): Promise<DiffReviewPreview> {
          signal?.throwIfAborted();
          if (!isCurrent() || !rows.has(fileId)) return { kind: "stale" };
          if (reading || activeReads >= MAX_READS)
            return { kind: "notice", message: "File previews are busy. Try this file again." };
          const timeout = AbortSignal.timeout(PREVIEW_TIMEOUT_MS);
          const owned = AbortSignal.any([controller.signal, timeout, ...(signal ? [signal] : [])]);
          reading = true;
          activeReads++;
          try {
            const stale = await staleSetup(owned);
            signal?.throwIfAborted();
            if (!isCurrent()) return { kind: "stale" };
            timeout.throwIfAborted();
            if (stale) {
              close();
              return { kind: "stale" };
            }
            const row = rows.get(fileId);
            return row ? buildDiffReviewPreview(row, owned) : { kind: "stale" };
          } finally {
            reading = false;
            activeReads--;
          }
        },
      };
    },
  };
}
