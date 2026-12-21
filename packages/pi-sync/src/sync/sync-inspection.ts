import {
  loadConfigForCheck,
  syncCheckConfigFingerprint,
  syncConfigReviewFingerprint,
} from "../engine/settings/config.js";
import { withLock } from "../engine/state/lock.js";
import { withStateDirectoryAccess } from "../engine/state/state-directory.js";
import { recordLocalDebug } from "../runtime/local-host.js";

export type { StartupObservation, SyncInspection } from "../engine/sync/sync-inspection.js";

type Inspect = typeof import("../engine/sync/sync-inspection.js").inspectSync;

export const inspectSync: Inspect = async (config, options, signal, backend, timings, revalidate) => {
  const [{ inspectSync }, { debugCheckFailure, summarizeDebugInspection }] = await Promise.all([
    import("../engine/sync/sync-inspection.js"),
    import("../engine/debug-check.js"),
  ]);
  const note = (summary: ReturnType<typeof summarizeDebugInspection>) => {
    if (signal?.aborted || !summary) return;
    recordLocalDebug({
      event: "check",
      origin: revalidate ? "recheck" : "startup",
      setupKey: syncConfigReviewFingerprint(config),
      summary,
    });
  };
  const validate = async () => {
    signal?.throwIfAborted();
    await revalidate?.();
    const current = await loadConfigForCheck(revalidate ? undefined : config.setupName, signal);
    signal?.throwIfAborted();
    if (syncCheckConfigFingerprint(config) !== syncCheckConfigFingerprint(current))
      throw new Error("Settings changed during inspection.");
  };
  try {
    const inspected = await withStateDirectoryAccess(() =>
      withLock("sync-check", async () => {
        await validate();
        const result = await inspectSync(config, options, signal, backend, timings, validate);
        await validate();
        return result;
      }),
    );
    note(summarizeDebugInspection(inspected));
    return inspected;
  } catch (error) {
    note(debugCheckFailure(error));
    throw error;
  }
};
