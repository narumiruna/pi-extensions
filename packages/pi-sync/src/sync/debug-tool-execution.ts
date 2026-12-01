import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { debugCheckFailure, summarizeDebugInspection } from "@narumitw/pi-sync-daemon/engine/debug-check";
import { readLatestDebugCheck } from "@narumitw/pi-sync-daemon/engine/debug-log";
import type { PiDaemonClient } from "../daemon/pi-client.js";
import { configFromSettings, syncCheckConfigFingerprint, syncConfigReviewFingerprint } from "../settings/config.js";

const RECHECK_TIMEOUT_MS = 30_000;

function toolResult(value: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value) }], details: {} };
}

export async function executeDebugTool(
  action: unknown,
  ctx: ExtensionContext,
  client: PiDaemonClient,
  signal: AbortSignal,
  validate: () => void,
) {
  async function readSetup() {
    validate();
    try {
      const { settings } = await client.readStartupSettings(signal);
      validate();
      if (settings) return configFromSettings(settings);
    } catch {
      validate();
    }
    throw new Error("The current Pi Sync setup is not available. Review /sync → Settings.");
  }
  const setup = await readSetup();
  validate();
  if (action === "latest") {
    const last = readLatestDebugCheck(client.root, syncConfigReviewFingerprint(setup));
    if (last.kind === "unavailable") throw new Error("The private Pi Sync debug log is unavailable.");
    if (last.kind === "no-record") return toolResult({ kind: "no-record" });
    return toolResult({ kind: "historical", ...last.check });
  }
  if (action !== "recheck") throw new Error("Choose latest or recheck.");
  if (client.ownershipCleanupRequired) throw new Error("Pi Sync needs recovery. Open /sync daemon status.");
  const fingerprint = syncCheckConfigFingerprint(setup);
  const deadline = AbortSignal.timeout(RECHECK_TIMEOUT_MS);
  const recheckSignal = AbortSignal.any([signal, deadline]);
  let result: unknown;
  try {
    result = await client.run(
      "inspect",
      { setup: setup.setupName, fingerprint, origin: "recheck" },
      recheckSignal,
      ctx,
    );
  } catch (error) {
    validate();
    const { reason } = debugCheckFailure(deadline.aborted ? deadline.reason : error);
    throw new Error(`Pi Sync recheck failed: ${reason}.`);
  }
  validate();
  if (deadline.aborted) throw new Error("Pi Sync recheck failed: timeout.");
  const latest = await readSetup();
  validate();
  if (fingerprint !== syncCheckConfigFingerprint(latest))
    throw new Error("Pi Sync setup changed during recheck. Ask to recheck the new setup.");
  const summary = summarizeDebugInspection(result);
  if (!summary) throw new Error("Pi Sync did not return a valid check result.");
  return toolResult({ kind: "fresh", time: new Date().toISOString(), origin: "recheck", summary });
}
