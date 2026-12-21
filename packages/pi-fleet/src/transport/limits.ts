export const DEFAULT_REQUEST_TIMEOUT_MS = 2_000;
export const DEFAULT_DISCOVERY_DEADLINE_MS = 2_000;
export const DEFAULT_DISCOVERY_PROBE_TIMEOUT_MS = 500;
export const MAX_DISCOVERY_MANIFESTS = 64;
export const MAX_DISCOVERY_CONCURRENCY = 16;
export const MAX_DISCOVERY_ISSUES = 32;
export const MAX_PENDING_CONNECTIONS = 32;
export const MAX_INFLIGHT_DELIVERIES = 8;
export const MESSAGE_DEDUP_CAPACITY = 1_024;
export const MESSAGE_DEDUP_TTL_MS = 10 * 60_000;
export const FRAME_REPLAY_CAPACITY = 2_048;
export const FRAME_REPLAY_TTL_MS = 2 * 60_000;
export const MAX_REQUESTS_PER_MINUTE = 60;
export const MAX_TOTAL_REQUESTS_PER_MINUTE = 240;
export const INITIAL_WAIT_POLL_MS = 100;
export const MAX_WAIT_POLL_MS = 1_500;
export const RATE_WINDOW_MS = 60_000;
export const SAFE_SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/u;

export function assertPositiveDuration(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 1) throw new Error(`${label} is invalid`);
}
