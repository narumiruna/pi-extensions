import type { Membership } from "../groups/membership.js";
import type { FleetPeerDescription } from "../peers/protocol/index.js";
import type { SessionDependencies } from "../sessions/dependencies.js";
import { staleError, throwIfAborted } from "../sessions/session-scope.js";

const DEFAULT_POLL_INTERVAL_MS = 100;

export class ReadinessTimeout extends Error {}

export async function waitForChild(
  membership: Membership,
  launchId: string,
  signal: AbortSignal,
  timeoutMs: number,
  deps: Pick<SessionDependencies, "now" | "sleep">,
): Promise<FleetPeerDescription> {
  const deadline = deps.now() + timeoutMs;
  while (deps.now() <= deadline) {
    throwIfAborted(signal, "Pi Fleet child readiness wait aborted");
    if (!membership.isActive()) throw staleError();
    const remainingMs = Math.max(1, deadline - deps.now());
    const peers = await membership.transport.listPeers(signal, remainingMs);
    if (!membership.isActive()) throw staleError();
    throwIfAborted(signal, "Pi Fleet child readiness wait aborted");
    membership.children.remember(peers);
    const child = peers.find((peer) => peer.launchId === launchId);
    if (child) return child;
    await deps.sleep(DEFAULT_POLL_INTERVAL_MS, signal);
  }
  throw new ReadinessTimeout(`Pi Fleet child readiness timed out after ${timeoutMs}ms`);
}
