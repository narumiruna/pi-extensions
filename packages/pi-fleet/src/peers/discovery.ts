import { constants } from "node:fs";
import { lstat, open, opendir, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isRateLimited, type RequestTarget, type TransportClient } from "./client.js";
import type { FleetDiscoveryIssue, FleetDiscoveryResult, FleetTransportOptions } from "./connection-types.js";
import {
  assertPositiveDuration,
  DEFAULT_DISCOVERY_DEADLINE_MS,
  DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS,
  INITIAL_WAIT_POLL_MS,
  MAX_DISCOVERY_CONCURRENCY,
  MAX_DISCOVERY_ISSUES,
  MAX_DISCOVERY_MANIFESTS,
  SAFE_SESSION_ID,
} from "./limits.js";
import { type FleetGroup, type FleetPeerDescription, verifySignedEndpointManifest } from "./protocol/index.js";
import {
  assertOwnedPath,
  endpointIdFromManifestName,
  MAX_MANIFEST_BYTES,
  MAX_RUNTIME_SCAN_ENTRIES,
} from "./runtime-directory.js";
import {
  abortError,
  combineSignals,
  isDeadEndpointError,
  readBoundedHandleUtf8,
  readBoundedUtf8,
  throwIfAborted,
} from "./transport-io.js";

interface ManifestRecord extends RequestTarget {
  manifestPath: string;
  raw: string;
  socketIdentity?: { dev: bigint; ino: bigint };
}

interface ManifestReadResult {
  records: ManifestRecord[];
  issues: FleetDiscoveryIssue[];
  scannedEntries: number;
  saturated: boolean;
}

export class PeerDiscovery {
  constructor(
    private readonly options: Pick<FleetTransportOptions, "group" | "discoveryDeadlineMs" | "discoveryProbeTimeoutMs">,
    private readonly peer: FleetPeerDescription,
    private readonly client: TransportClient,
    private readonly lifecycle: AbortSignal,
  ) {}

  async discover(
    directory: string,
    signal?: AbortSignal,
    deadlineMs = this.options.discoveryDeadlineMs ?? DEFAULT_DISCOVERY_DEADLINE_MS,
  ): Promise<FleetDiscoveryResult> {
    throwIfAborted(signal, "Pi Fleet peer discovery aborted");
    assertPositiveDuration(deadlineMs, "Pi Fleet discovery deadline");
    const deadline = deadlineSignal(deadlineMs, "Pi Fleet peer discovery deadline exceeded");
    const operationSignal = combineSignals(signal, this.lifecycle, deadline.signal);
    try {
      const { records, issues, scannedEntries, saturated } = await readManifests(
        directory,
        this.options.group,
        operationSignal,
      );
      const bySession = new Map<string, FleetPeerDescription | undefined>();
      let cursor = 0;
      const worker = async () => {
        while (cursor < records.length && !operationSignal.aborted) {
          const index = cursor;
          cursor += 1;
          const record = records[index];
          if (!record || record.manifest.endpointId === this.peer.endpointId) continue;
          try {
            const payload = await this.client.describe(
              record,
              operationSignal,
              this.options.discoveryProbeTimeoutMs ?? DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS,
            );
            if (payload.kind !== "description") {
              throw new Error("Pi Fleet peer returned an invalid description response");
            }
            const { peer } = payload;
            if (peer.sessionId === this.peer.sessionId) {
              addIssue(issues, {
                code: "identity_conflict",
                sessionId: this.peer.sessionId,
                endpointId: peer.endpointId,
              });
              continue;
            }
            bySession.set(peer.sessionId, bySession.has(peer.sessionId) ? undefined : peer);
          } catch (error) {
            if (signal?.aborted || this.lifecycle.aborted) throw error;
            if (deadline.signal.aborted) break;
            if (isDeadEndpointError(error)) {
              addIssue(issues, {
                code: "peer_unreachable",
                sessionId: record.manifest.sessionId,
                endpointId: record.manifest.endpointId,
              });
              await removeStaleRecord(record);
            } else if (!isAbortError(error)) {
              addIssue(issues, {
                code: "protocol_error",
                sessionId: record.manifest.sessionId,
                endpointId: record.manifest.endpointId,
              });
            }
          }
        }
      };
      const concurrency = Math.min(MAX_DISCOVERY_CONCURRENCY, records.length);
      await Promise.all(Array.from({ length: concurrency }, worker));
      if (signal?.aborted || this.lifecycle.aborted) {
        throw abortError("Pi Fleet peer discovery aborted");
      }
      if (deadline.signal.aborted) addIssue(issues, { code: "deadline_exceeded" });
      const peers: FleetPeerDescription[] = [];
      for (const [sessionId, peer] of bySession) {
        if (peer) peers.push(peer);
        else addIssue(issues, { code: "identity_conflict", sessionId });
      }
      return {
        peers: peers.sort((left, right) => left.sessionId.localeCompare(right.sessionId)),
        issues,
        scannedEntries,
        saturated,
      };
    } finally {
      deadline.dispose();
    }
  }

  async resolveTarget(directory: string, targetSessionId: string, signal?: AbortSignal): Promise<ManifestRecord> {
    throwIfAborted(signal, "Pi Fleet request aborted");
    if (!SAFE_SESSION_ID.test(targetSessionId)) throw new Error("Pi Fleet target session id is invalid");
    const { records } = await readManifests(directory, this.options.group, signal);
    throwIfAborted(signal, "Pi Fleet request aborted");
    const candidates = records.filter(({ manifest }) => manifest.sessionId === targetSessionId);
    const record =
      candidates.length <= 1 ? candidates[0] : await this.resolveUniqueTarget(targetSessionId, candidates, signal);
    if (!record) throw new Error(`Pi Fleet session ${targetSessionId} is unavailable`);
    return record;
  }

  private async resolveUniqueTarget(
    targetSessionId: string,
    candidates: ManifestRecord[],
    signal?: AbortSignal,
  ): Promise<ManifestRecord | undefined> {
    const live: ManifestRecord[] = [];
    await Promise.all(
      candidates.map(async (record) => {
        try {
          const payload = await this.client.describe(
            record,
            signal,
            this.options.discoveryProbeTimeoutMs ?? DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS,
          );
          if (isRateLimited(payload)) {
            live.push({ ...record, retryAfterMs: payload.retryAfterMs ?? INITIAL_WAIT_POLL_MS });
          } else if (payload.kind === "description") {
            live.push(record);
          }
        } catch (error) {
          if (isAbortError(error)) throw error;
          if (isDeadEndpointError(error)) await removeStaleRecord(record);
        }
      }),
    );
    if (live.length > 1) {
      throw new Error(`Pi Fleet session ${targetSessionId} has conflicting live endpoints`);
    }
    return live[0];
  }
}

export async function removeStaleRecord(record: ManifestRecord): Promise<void> {
  try {
    const current = await readBoundedUtf8(record.manifestPath, MAX_MANIFEST_BYTES);
    if (current !== record.raw) return;
    await rm(record.manifestPath, { force: true });
    if (record.socketIdentity) {
      const info = await lstat(record.socketPath, { bigint: true }).catch(() => undefined);
      if (info?.isSocket() && info.dev === record.socketIdentity.dev && info.ino === record.socketIdentity.ino) {
        await rm(record.socketPath, { force: true });
      }
    }
  } catch {}
}

async function readManifests(root: string, group: FleetGroup, signal?: AbortSignal): Promise<ManifestReadResult> {
  throwIfAborted(signal, "Pi Fleet peer discovery aborted");
  const records: ManifestRecord[] = [];
  const issues: FleetDiscoveryIssue[] = [];
  let scannedEntries = 0;
  let saturated = false;
  const directory = await opendir(root);
  try {
    for await (const entry of directory) {
      throwIfAborted(signal, "Pi Fleet peer discovery aborted");
      if (scannedEntries >= MAX_RUNTIME_SCAN_ENTRIES) {
        saturated = true;
        addIssue(issues, { code: "scan_saturated" });
        break;
      }
      scannedEntries += 1;
      if (!entry.isFile()) continue;
      const endpointId = endpointIdFromManifestName(entry.name);
      if (!endpointId) {
        if (entry.name.endsWith(".json")) addIssue(issues, { code: "invalid_manifest" });
        continue;
      }
      if (records.length >= MAX_DISCOVERY_MANIFESTS) {
        saturated = true;
        addIssue(issues, { code: "scan_saturated" });
        continue;
      }
      try {
        records.push(await readManifest(root, resolve(root, entry.name), endpointId, group));
      } catch {
        addIssue(issues, { code: "invalid_manifest", endpointId });
      }
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
  throwIfAborted(signal, "Pi Fleet peer discovery aborted");
  records.sort((left, right) => left.manifest.endpointId.localeCompare(right.manifest.endpointId));
  return { records, issues, scannedEntries, saturated };
}

async function readManifest(
  directory: string,
  manifestPath: string,
  endpointId: string,
  group: FleetGroup,
): Promise<ManifestRecord> {
  assertOwnedPath(directory, manifestPath, ".json");
  const handle = await open(manifestPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat({ bigint: true });
    if (!info.isFile() || info.size > BigInt(MAX_MANIFEST_BYTES)) {
      throw new Error("Pi Fleet endpoint manifest is invalid");
    }
    if (typeof process.getuid === "function" && Number(info.uid) !== process.getuid()) {
      throw new Error("Pi Fleet endpoint manifest has another owner");
    }
    if ((Number(info.mode) & 0o777) !== 0o600) {
      throw new Error("Pi Fleet endpoint manifest permissions are not private");
    }
    const raw = await readBoundedHandleUtf8(handle, MAX_MANIFEST_BYTES);
    const manifest = verifySignedEndpointManifest(JSON.parse(raw) as unknown, group.secret, {
      expectedGroupId: group.id,
      expectedEndpointId: endpointId,
    });
    const socketPath = join(directory, manifest.socketName);
    if (dirname(resolve(socketPath)) !== resolve(directory)) {
      throw new Error("Pi Fleet endpoint socket path is invalid");
    }
    const socketInfo = await lstat(socketPath, { bigint: true }).catch(() => undefined);
    if (socketInfo) {
      if (!socketInfo.isSocket()) throw new Error("Pi Fleet endpoint path is not a Unix socket");
      if (typeof process.getuid === "function" && Number(socketInfo.uid) !== process.getuid()) {
        throw new Error("Pi Fleet endpoint socket has another owner");
      }
      if ((Number(socketInfo.mode) & 0o777) !== 0o600) {
        throw new Error("Pi Fleet endpoint socket permissions are not private");
      }
    }
    return {
      manifest,
      manifestPath,
      socketPath,
      raw,
      ...(socketInfo ? { socketIdentity: { dev: socketInfo.dev, ino: socketInfo.ino } } : {}),
    };
  } finally {
    await handle.close();
  }
}

function addIssue(issues: FleetDiscoveryIssue[], issue: FleetDiscoveryIssue): void {
  if (issues.length >= MAX_DISCOVERY_ISSUES) return;
  if (
    issues.some(
      (existing) =>
        existing.code === issue.code &&
        existing.sessionId === issue.sessionId &&
        existing.endpointId === issue.endpointId,
    )
  ) {
    return;
  }
  issues.push(issue);
}

function deadlineSignal(milliseconds: number, message: string): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(abortError(message)), milliseconds);
  timer.unref();
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
