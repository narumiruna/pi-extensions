import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createUsageAuthGuard, type UsageAuthLifecycle } from "./auth-resolution-guard.js";
import { decodeDailyReport } from "./codex-history-daily.js";
import { decodePlanHistory } from "./codex-history-plan.js";
import { accountFamily, dailyPath, dailyRange } from "./codex-history-routes.js";
import type { DailyKind, Grouping, HistoryFamily } from "./codex-history-types.js";
import { matchCodexCredential } from "./codex-resets.js";
import { abortError, fingerprintResolvedAuth } from "./core.js";
import type { OAuthCredentialCandidateReader } from "./oauth-credential-source.js";
import { openAIAuthAccessToken } from "./providers/openai-chatgpt.js";
import { AUTH_FINGERPRINT_SALT, adapterForProvider, fetchProviderJson, resolveUsageAuth } from "./query.js";
import { modelIdentity } from "./usage-helpers.js";

const ROOT = "https://chatgpt.com/backend-api/wham/";
const MAX_REPORT_BYTES = 512 * 1024;

export class HistoryError extends Error {}
export class HistoryAuthError extends HistoryError {
  constructor() {
    super("Codex account changed or could not be verified. Check /login openai-codex and reopen /usage.");
  }
}

function responseError(status: number): undefined {
  if (status === 401) throw new HistoryError("Sign in again with /login openai-codex.");
  if (status === 403) throw new HistoryError("Access denied for this report.");
  if (status === 404) throw new HistoryError("This report is unavailable for this account.");
  if (status === 429) throw new HistoryError("Too many requests. Wait before retrying.");
  if (status < 200 || status >= 300) throw new HistoryError("History request failed. Try again later.");
  return undefined;
}

export function historyMessage(error: unknown): string {
  return error instanceof HistoryError ? error.message : "Could not read this report. Try again later.";
}

export function createCodexHistory(
  ctx: ExtensionContext,
  candidates: OAuthCredentialCandidateReader,
  expectedFingerprint: string,
  isCurrent: () => boolean,
  timeoutMs: number,
) {
  const model = modelIdentity(ctx.model);
  const sessionId = ctx.sessionManager.getSessionId();
  let grant: string | undefined;
  let family: HistoryFamily | undefined;
  let end = "";
  let last: { path: string; payload: Record<string, unknown> } | undefined;
  let snapshot = new AbortController();

  const checkCurrent = () => {
    if (!isCurrent() || sessionId !== ctx.sessionManager.getSessionId() || modelIdentity(ctx.model) !== model)
      throw abortError();
  };

  async function authorize(lifecycle: UsageAuthLifecycle) {
    const guard = createUsageAuthGuard(lifecycle);
    try {
      const selected = ctx.model;
      const adapter = adapterForProvider("openai-codex");
      if (!adapter || selected?.provider !== "openai-codex") throw new HistoryAuthError();
      const auth = await resolveUsageAuth(ctx, adapter, undefined, undefined, candidates, undefined, lifecycle);
      if (auth?.source !== "OAuth" || auth.fingerprint !== expectedFingerprint) throw new HistoryAuthError();
      const access = auth.auth?.apiKey;
      if (
        !access ||
        auth.apiKey !== access ||
        openAIAuthAccessToken(auth.auth) !== access ||
        openAIAuthAccessToken(auth) !== access
      )
        throw new HistoryAuthError();
      const offered = await guard.wait(() => candidates(ctx, selected.provider));
      if (!offered.ok) throw new HistoryAuthError();
      const { accountId, refresh } = matchCodexCredential(offered.candidates, access, offered.offeredCount === 0);
      const effective = await guard.wait(() => ctx.modelRegistry.getApiKeyAndHeaders(selected));
      if (
        !effective.ok ||
        effective.apiKey !== access ||
        openAIAuthAccessToken(effective) !== access ||
        (effective.baseUrl && new URL(effective.baseUrl).origin !== "https://chatgpt.com") ||
        !/^[\x21-\x7e]+$/u.test(accountId)
      )
        throw new HistoryAuthError();
      const headers = { Authorization: `Bearer ${access}`, "ChatGPT-Account-Id": accountId };
      const fingerprint = fingerprintResolvedAuth({ headers, apiKey: refresh }, AUTH_FINGERPRINT_SALT);
      if (grant && grant !== fingerprint) throw new HistoryAuthError();
      grant = fingerprint;
      return { headers, fingerprint, secrets: [access, refresh, accountId], model: selected };
    } catch {
      guard.check();
      throw new HistoryAuthError();
    }
  }

  async function read(signal: AbortSignal, path?: string) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const owner = snapshot.signal;
    const lifecycle = { signal: AbortSignal.any([signal, owner, timeout]), checkCurrent };
    const guard = createUsageAuthGuard(lifecycle);
    const deadline = Date.now() + timeoutMs;
    try {
      const auth = await authorize(lifecycle);
      guard.check();
      if (!path) return;
      if (last?.path === path) return last.payload;
      const discovery = path === "accounts/check";
      const payload = await guard.wait(() =>
        fetchProviderJson(ROOT + path, auth, lifecycle.signal, Math.max(1, deadline - Date.now()), "Codex history", {
          redirect: "error",
          responseError,
          maxSuccessBodyBytes: discovery ? undefined : MAX_REPORT_BYTES,
        }),
      );
      await authorize(lifecycle);
      guard.check();
      if (discovery) {
        family = accountFamily(payload, auth.headers["ChatGPT-Account-Id"]);
        if (!family) throw new HistoryError("No supported plan found for the current Codex account.");
      } else last = { path, payload };
      return payload;
    } catch (error) {
      if (owner.aborted) throw abortError();
      last = undefined;
      if (signal.aborted) throw abortError();
      checkCurrent();
      if (timeout.aborted) throw new HistoryError("History request timed out. Try again.");
      throw error instanceof HistoryError ? error : new HistoryError(historyMessage(error));
    }
  }

  async function decode<T>(signal: AbortSignal, path: string, parse: (payload: Record<string, unknown>) => T) {
    const payload = await read(signal, path);
    if (!payload) throw new HistoryError("Report unavailable.");
    try {
      return parse(payload);
    } catch {
      throw new HistoryError("This report has missing or invalid data.");
    }
  }

  return {
    discardReport() {
      last = undefined;
    },
    verify: async (signal: AbortSignal) => {
      await read(signal);
    },
    async discover(signal: AbortSignal): Promise<HistoryFamily> {
      snapshot.abort();
      snapshot = new AbortController();
      last = undefined;
      family = undefined;
      end = new Date().toISOString().slice(0, 10);
      await read(signal, "accounts/check");
      if (!family) throw new HistoryError("No supported plan found.");
      return family;
    },
    async plan(signal: AbortSignal) {
      if (family !== "consumer") throw new HistoryError("Plan history is unavailable.");
      return decode(signal, "usage/plan_limit_history?days=7", decodePlanHistory);
    },
    async daily(kind: DailyKind, group: Grouping, days: 7 | 30, signal: AbortSignal) {
      if (!family) throw new HistoryError("No supported plan found.");
      const request = { family, kind, group, ...dailyRange(end, days) };
      const report = await decode(signal, dailyPath(request), (payload) => decodeDailyReport(payload, request));
      return { request, report };
    },
  };
}
