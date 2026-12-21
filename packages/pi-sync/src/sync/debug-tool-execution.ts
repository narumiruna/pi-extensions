import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { debugCheckFailure, summarizeDebugInspection } from "../engine/debug-check.js";
import { readLatestDebugCheck } from "../engine/debug-log.js";
import {
  loadConfigForCheck,
  syncCheckConfigFingerprint,
  syncConfigReviewFingerprint,
} from "../engine/settings/config.js";
import { snapshotOptionsForContext } from "../engine/snapshot/session-paths.js";
import { inspectSync } from "./sync-inspection.js";

const RECHECK_TIMEOUT_MS = 30_000;

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} };
}

export async function executeDebugTool(
  action: unknown,
  ctx: ExtensionContext,
  root: string,
  signal: AbortSignal,
  validate: () => void,
) {
  async function readSetup() {
    validate();
    try {
      const config = await loadConfigForCheck(undefined, signal);
      validate();
      return config;
    } catch {
      validate();
      throw new Error("The current Pi Sync setup is not available. Review /sync → Settings.");
    }
  }
  const setup = await readSetup();
  if (action === "latest") {
    const last = readLatestDebugCheck(root, syncConfigReviewFingerprint(setup));
    if (last.kind === "unavailable") throw new Error("The private Pi Sync debug log is unavailable.");
    if (last.kind === "no-record") return toolResult({ kind: "no-record" });
    return toolResult({ kind: "historical", ...last.check });
  }
  if (action !== "recheck") throw new Error("Choose latest or recheck.");
  const fingerprint = syncCheckConfigFingerprint(setup);
  const deadline = AbortSignal.timeout(RECHECK_TIMEOUT_MS);
  const combined = AbortSignal.any([signal, deadline]);
  let inspected: Awaited<ReturnType<typeof inspectSync>>;
  try {
    inspected = await inspectSync(
      setup,
      snapshotOptionsForContext(ctx, setup),
      combined,
      undefined,
      undefined,
      async () => validate(),
    );
  } catch (error) {
    validate();
    const { reason } = debugCheckFailure(deadline.aborted ? deadline.reason : error);
    throw new Error(`Pi Sync recheck failed: ${reason}.`);
  }
  validate();
  if (deadline.aborted) throw new Error("Pi Sync recheck failed: timeout.");
  if (fingerprint !== syncCheckConfigFingerprint(await readSetup()))
    throw new Error("Pi Sync setup changed during recheck. Ask to recheck the new setup.");
  const summary = summarizeDebugInspection(inspected);
  if (!summary) throw new Error("Pi Sync did not return a valid check result.");
  return toolResult({ kind: "fresh", time: new Date().toISOString(), origin: "recheck", summary });
}
