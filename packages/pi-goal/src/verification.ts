import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatError } from "./errors.js";

const LEASE_MS = 15_000;

export interface VerificationRequest {
  readonly objective: string;
  readonly evidence: string;
  readonly signal: AbortSignal;
  readonly renew: () => boolean;
}

export interface VerificationResult {
  readonly verified: boolean;
  readonly message: string;
}

export type VerificationHook = (request: VerificationRequest) => Promise<VerificationResult>;

export interface VerificationEvent {
  provide(hook: VerificationHook): void;
}

export function verificationFailure(error: unknown) {
  try {
    return `Goal verification failed: ${formatError(error)}`;
  } catch {
    return "Goal verification failed: the verifier threw an unreadable error.";
  }
}

export function discoverVerifier(pi: ExtensionAPI): VerificationHook | undefined {
  let open = true;
  let offers = 0;
  let hook: VerificationHook | undefined;
  try {
    pi.events.emit("pi-goal:verify:v1", {
      provide(candidate) {
        if (!open) return;
        offers++;
        hook = candidate;
      },
    } satisfies VerificationEvent);
  } finally {
    open = false;
  }
  if (offers > 1) throw new Error("Multiple verification hooks were provided. Enable only one verifier.");
  if (offers && typeof hook !== "function") throw new Error("Invalid verification hook.");
  return hook;
}

export function runVerification(
  hook: VerificationHook,
  objective: string,
  evidence: string,
  attempt: { signal: AbortSignal; current: () => boolean },
): Promise<VerificationResult> {
  const controller = new AbortController();
  const { promise, resolve, reject } = Promise.withResolvers<VerificationResult>();
  let deadline = performance.now() + LEASE_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done = false;

  function finish() {
    done = true;
    clearTimeout(timer);
    attempt.signal.removeEventListener("abort", cancel);
  }

  function cancel() {
    finish();
    queueMicrotask(() => controller.abort());
    reject(new Error("Verification cancelled."));
  }

  function live(now = performance.now()) {
    if (done) return false;
    if (!attempt.current()) {
      cancel();
      return false;
    }
    if (now < deadline) return true;
    finish();
    controller.abort();
    reject(new Error("Verification lease expired."));
    return false;
  }

  function checkDeadline() {
    if (live()) timer = setTimeout(checkDeadline, Math.ceil(deadline - performance.now()));
  }

  function renew() {
    const now = performance.now();
    if (!live(now)) return false;
    deadline = now + LEASE_MS;
    return true;
  }

  async function invoke() {
    try {
      const result = await hook({ objective, evidence, signal: controller.signal, renew });
      if (done) return;
      const { verified, message } = result ?? {};
      if (!live()) return;
      if (typeof verified !== "boolean" || typeof message !== "string" || !message.trim()) {
        throw new Error("Invalid verification result. Expected a boolean verified and a nonblank message.");
      }
      finish();
      resolve({ verified, message });
    } catch (error) {
      if (!live()) return;
      finish();
      reject(error);
    }
  }

  attempt.signal.addEventListener("abort", cancel, { once: true });
  timer = setTimeout(checkDeadline, LEASE_MS);
  void invoke();
  return promise;
}
