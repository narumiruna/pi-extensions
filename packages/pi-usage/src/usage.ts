import { createHash, randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { UnsupportedAnthropicUsageAuthError } from "./anthropic-auth.js";
import { isOfficialCodexModel } from "./codex-fast.js";
import { FAST_USAGE_WARNING, registerCodexFastMode } from "./codex-fast-runtime.js";
import {
  type CodexResetAvailability,
  type CodexResetOption,
  type CodexResetOutcome,
  codexAccountIdFromAccessToken,
  codexResetActionDescription,
  codexResetCount,
  consumeCodexResetCredit,
  formatCodexResetOutcome,
  genericCodexResetOption,
  listCodexResetCredits,
  resetConfirmationLines,
  resetLabel,
  resetOptionExpiration,
  resolveCodexResetAuth,
} from "./codex-resets.js";
import {
  abortError,
  awaitWithDeadline,
  errorMessage,
  runWithConcurrency,
  UsageCache,
  UsageRateLimitError,
} from "./core.js";
import { formatProviderStates, formatUsageStatuslineWithCountdown } from "./format.js";
import { collectOAuthCredentialCandidates, createOAuthCredentialCandidateReader } from "./oauth-credential-source.js";
import { googleGrantIsCurrent } from "./providers/google-ai-ultra.js";
import { openAIAuthAccessToken, UnsupportedOpenAIUsageAuthError } from "./providers/openai-chatgpt.js";
import {
  adapterForProvider,
  isStaleExtensionContextError,
  queryProviderUsage,
  resolveUsageAuth as resolveRuntimeUsageAuth,
  resolveUsageAdapter,
  snapshotAliasRegistration,
  UsageAliasRegistrationChangedError,
} from "./query.js";
import { createUsageSettingsRuntime, type UsageSettingsRuntime } from "./settings.js";
import { codexCacheGeneration, querySharedUsage, resetCodexCache } from "./shared-cache.js";
import type {
  ClaudeUsageSelection,
  PiModel,
  ProviderUsageState,
  ResolvedUsageAuth,
  UsageDisplayState,
  UsageProviderAdapter,
} from "./types.js";
import { copyUsageReportForApi, registerUsageApi } from "./usage-api.js";
import type { UsageQueryResultV1 } from "./usage-api-types.js";
import {
  configuredAdapters,
  isAbortError,
  isTimeoutError,
  modelIdentity,
  providerDisplayName,
  setBoundedMap,
} from "./usage-helpers.js";
import { showUsageSettings } from "./usage-settings-ui.js";
import { createUsageTargetSelectOptions, listUsageTargets, resolveUsageTarget } from "./usage-targets.js";

const CACHE_TTL_MS = 5 * 60 * 1000;
const STATUS_COUNTDOWN_REFRESH_MS = 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15_000;
const COMMAND_CODE_REVALIDATION_RESERVE_MS = 1_000;
const ALL_PROVIDER_CONCURRENCY = 2;
const FAILURE_BACKOFF_MS = 30_000;
const MAX_ACCOUNT_STATES = 32;
const STATUS_KEY = "usage";
const ACCOUNTS_SELECTION_COMMITTED_CHANNEL = "accounts:selection-committed:v1";

const REFRESH_CURRENT = "Refresh current usage";
const VIEW_ANOTHER = "View another configured provider…";
const VIEW_ALL = "View all configured providers…";
const CLOSE = "Close";
const SETTINGS = "Settings";
const REDEEM_CODEX_RESET = "Redeem usage limit reset…";

type UsageExtensionDependencies = {
  credentialReader?: (providerId: string) => unknown;
  createRedemptionId?: () => string;
  settingsRuntime?: UsageSettingsRuntime;
};

type ApiQueryRequest = { checkCurrent: () => void };

function staleUsageQuery(): Error {
  return Object.assign(new Error("Usage query ownership changed."), { name: "UsageStaleContextError" });
}
function usageStateIdentity(state: ProviderUsageState): string {
  return state.identityProviderId ?? state.providerId;
}

type ProviderIdentity = { adapterId: string; identity: string };

type QueryOutcome = {
  state: ProviderUsageState;
  cacheFingerprint?: string;
  cacheExpiresAt?: number;
  queryId?: number;
  fingerprint?: string;
  accountObservation?: { isCurrent: () => boolean; identity: ProviderIdentity | undefined };
  authState?: "unavailable" | "unsupported" | "failed";
  rememberedTargetId?: string;
  usagePolicy?: {
    providerId: "openai" | "anthropic";
    generation: number;
    enabled: boolean;
    claudeUsage?: ClaudeUsageSelection;
  };
};

function changedAccountOutcome(outcome: QueryOutcome): QueryOutcome {
  const { providerId, identityProviderId, providerName, displayState } = outcome.state;
  return {
    usagePolicy: outcome.usagePolicy,
    state: {
      providerId,
      identityProviderId,
      providerName,
      displayState,
      status: "query-failed",
      message: "The account changed while checking usage. Refresh to try again.",
    },
  };
}

function antigravityMenuState(state: ProviderUsageState, now: number): ProviderUsageState {
  if (state.providerId !== "antigravity" || state.status !== "ready") return state;
  const { buckets, capturedAt } = state.report;
  const expired = buckets.some(({ resetsAt }) => {
    if (resetsAt === undefined) return false;
    const reset = resetsAt * 1_000;
    return capturedAt < reset && reset <= now;
  });
  if (!expired) return state;
  const { providerId, providerName, displayState } = state;
  return {
    providerId,
    providerName,
    displayState,
    status: "query-failed",
    message: "A quota window reset. Refresh usage to check again.",
  };
}

function isUnsupportedUsageAuthError(error: unknown): boolean {
  return error instanceof UnsupportedOpenAIUsageAuthError || error instanceof UnsupportedAnthropicUsageAuthError;
}

function accountKey(providerId: string, fingerprint = ""): string {
  return `${JSON.stringify(providerId)}:${fingerprint}`;
}

class UsageTargetSelectionChangedError extends Error {
  override readonly name = "UsageTargetSelectionChangedError";
}

type StableCurrent = {
  outcome: QueryOutcome;
  model: PiModel | undefined;
};

export default function usageExtension(pi: ExtensionAPI, dependencies: UsageExtensionDependencies = {}) {
  const credentialReader = dependencies.credentialReader;
  const credentialCandidates = createOAuthCredentialCandidateReader(pi, credentialReader);
  const createRedemptionId = dependencies.createRedemptionId ?? randomUUID;
  const settingsRuntime = dependencies.settingsRuntime ?? createUsageSettingsRuntime();
  const usageGenerations = { openai: 0, anthropic: 0 };
  const usagePolicy = (providerId: string): QueryOutcome["usagePolicy"] => {
    if (providerId !== "openai" && providerId !== "anthropic") return undefined;
    const settings = settingsRuntime.get().settings;
    const generation = usageGenerations[providerId];
    if (providerId === "openai") return { providerId, generation, enabled: settings.openaiUseCodexUsage };
    const claudeUsage = { planLimits: settings.claudePlanLimits, extraUsage: settings.anthropicExtraUsage };
    return { providerId, generation, enabled: claudeUsage.planLimits || claudeUsage.extraUsage, claudeUsage };
  };
  const usagePolicyIsCurrent = (policy: QueryOutcome["usagePolicy"]) => {
    if (!policy) return true;
    const current = usagePolicy(policy.providerId);
    return (
      policy.generation === current?.generation &&
      policy.enabled === current.enabled &&
      policy.claudeUsage?.planLimits === current.claudeUsage?.planLimits &&
      policy.claudeUsage?.extraUsage === current.claudeUsage?.extraUsage
    );
  };
  const resolveUsageAuth: typeof resolveRuntimeUsageAuth = async (
    ctx,
    adapter,
    salt,
    reader,
    candidates,
    _obsolete,
    options,
  ) => {
    const policy = usagePolicy(adapter.id);
    if (policy?.providerId === "anthropic" && !policy.enabled) return undefined;
    const ownerSession = sessionGeneration;
    const ownerModel = modelIdentity(ctx.model);
    const ownerSessionId = ctx.sessionManager.getSessionId();
    const controller = policy ? new AbortController() : undefined;
    if (controller && policy) policyQueryControllers.set(controller, policy.providerId);
    const signal = controller
      ? options?.signal
        ? AbortSignal.any([options.signal, controller.signal])
        : controller.signal
      : options?.signal;
    const checkCurrent = () => {
      options?.checkCurrent?.();
      if (
        policy &&
        (!usagePolicyIsCurrent(policy) ||
          ownerSession !== sessionGeneration ||
          modelIdentity(ctx.model) !== ownerModel ||
          ctx.sessionManager.getSessionId() !== ownerSessionId)
      )
        throw abortError();
    };
    try {
      const auth = await resolveRuntimeUsageAuth(ctx, adapter, salt, reader, candidates, undefined, {
        openaiUseCodexUsage: policy?.providerId === "openai" ? policy.enabled : undefined,
        signal,
        ...(options?.providerId ? { providerId: options.providerId } : {}),
        ...(policy || options?.checkCurrent ? { checkCurrent } : {}),
      });
      if (policy || options?.checkCurrent) checkCurrent();
      if (auth && policy?.claudeUsage) auth.claudeUsage = policy.claudeUsage;
      return auth;
    } catch (error) {
      if (policy || options?.checkCurrent) checkCurrent();
      throw error;
    } finally {
      if (controller) policyQueryControllers.delete(controller);
    }
  };
  let usageApi: ReturnType<typeof registerUsageApi> | undefined;
  const cache = new UsageCache(CACHE_TTL_MS, MAX_ACCOUNT_STATES, (providerId, reason) =>
    usageApi?.changed(providerId, reason),
  );
  const failureBackoff = new Map<string, { until: number; message: string }>();
  const latestQueries = new Map<string, number>();
  const providerQueries = new Map<string, number>();
  const presentationQueries = new Map<string, Set<Promise<QueryOutcome>>>();
  const providerIdentities = new Map<string, ProviderIdentity>();
  const activeControllers = new Set<AbortController>();
  const policyQueryControllers = new Map<AbortController, "openai" | "anthropic">();
  const cancelPolicyQueries = (providerId?: "openai" | "anthropic") => {
    for (const [controller, owner] of policyQueryControllers) {
      if (providerId === undefined || owner === providerId) controller.abort();
    }
  };
  let querySequence = 0;
  const unsharedCodexAccounts = new Set<string>();
  let activeCurrentIdentity: { providerId: string; identity: string; queryId: number | undefined } | undefined;
  let activeContext: ExtensionContext | undefined;
  let sessionActive = false;
  let statusGeneration = 0;
  let sessionGeneration = 0;
  let statusRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let statusCountdownTimer: ReturnType<typeof setTimeout> | undefined;
  let statusController: AbortController | undefined;
  let historyController: AbortController | undefined;
  let publishedAccount: QueryOutcome | undefined;
  let antigravityMenu: { generation: number; update: (next: StableCurrent) => void } | undefined;
  let fastRuntime: ReturnType<typeof registerCodexFastMode>;

  const clearStatusRefreshTimer = () => {
    if (statusRefreshTimer) clearTimeout(statusRefreshTimer);
    statusRefreshTimer = undefined;
  };

  const clearStatusCountdownTimer = () => {
    if (statusCountdownTimer) clearTimeout(statusCountdownTimer);
    statusCountdownTimer = undefined;
  };

  const clearStatusTimers = () => {
    clearStatusRefreshTimer();
    clearStatusCountdownTimer();
  };

  const safeSetStatus = (ctx: ExtensionContext, value: string | undefined, outcome?: QueryOutcome): boolean => {
    try {
      const generation = statusGeneration;
      ctx.ui.setStatus(STATUS_KEY, value);
      if (generation === statusGeneration) {
        publishedAccount = value !== undefined && outcome?.accountObservation ? outcome : undefined;
      }
      return true;
    } catch (error) {
      if (isStaleExtensionContextError(error)) return false;
      throw error;
    }
  };

  const clearStatusValue = (ctx: ExtensionContext, retryProviderId?: string) => {
    const generation = statusGeneration;
    clearStatusTimers();
    if (!safeSetStatus(ctx, undefined)) return;
    if (
      retryProviderId === "antigravity" &&
      sessionActive &&
      generation === statusGeneration &&
      ctx.model?.provider === retryProviderId
    ) {
      scheduleStatusRefresh(ctx, ctx.model);
    }
  };

  const clearStatus = (ctx: ExtensionContext, retryProviderId?: string) => {
    historyController?.abort();
    statusGeneration += 1;
    statusController?.abort();
    statusController = undefined;
    clearStatusValue(ctx, retryProviderId);
  };

  const clearStaleAccountStatus = (ctx: ExtensionContext, rejectedIdentity?: ProviderIdentity) => {
    const published = publishedAccount;
    if (!published) return;
    const rejected = rejectedIdentity !== undefined && rejectedIdentity === published.accountObservation?.identity;
    if ((rejected || !reportStillCurrent(published)) && published === publishedAccount) {
      clearStatusValue(ctx, published.state.providerId);
    }
  };

  const scheduleStatusRefresh = (ctx: ExtensionContext, model: PiModel, expiresAt = Date.now() + CACHE_TTL_MS) => {
    clearStatusRefreshTimer();
    const generation = statusGeneration;
    statusRefreshTimer = setTimeout(
      () => {
        statusRefreshTimer = undefined;
        if (!sessionActive || generation !== statusGeneration) return;
        startStatusRefresh(ctx, model, true, Number.NEGATIVE_INFINITY);
      },
      Math.max(0, expiresAt - Date.now()),
    );
    statusRefreshTimer.unref?.();
  };

  const publishStatus = (ctx: ExtensionContext, outcome: QueryOutcome, model: PiModel, shouldSchedule: boolean) => {
    if (!usagePolicyIsCurrent(outcome.usagePolicy)) return;
    clearStatusCountdownTimer();
    if (adapterForProvider(outcome.state.providerId)?.publishesStatusline === false) {
      clearStatusRefreshTimer();
      safeSetStatus(ctx, undefined);
      return;
    }
    if (outcome.state.status === "unsupported") {
      clearStatusRefreshTimer();
      safeSetStatus(ctx, undefined);
      return;
    }
    if (outcome.state.status === "selection-required") {
      if (safeSetStatus(ctx, "selection required") && shouldSchedule && sessionActive) {
        scheduleStatusRefresh(ctx, model);
      }
      return;
    }
    if (outcome.state.status !== "ready") {
      clearStatusRefreshTimer();
      const chip =
        outcome.state.status === "auth-unavailable"
          ? "auth unavailable"
          : `usage err: ${outcome.state.message.slice(0, 50)}`;
      safeSetStatus(ctx, chip);
      return;
    }
    const settings = settingsRuntime.get().settings;
    const reportProviderId = outcome.state.report.providerId;
    const showResetCountdown =
      (reportProviderId === "openai-codex" && settings.codexStatusResetCountdown) ||
      (reportProviderId === "anthropic" && settings.claudeStatusResetCountdown);
    const isCompanionReport = outcome.state.report.source === "openai-chatgpt-companion";
    const now = Date.now();
    const status = formatUsageStatuslineWithCountdown(
      outcome.state.report,
      model.provider === outcome.state.providerId ? model : { ...model, provider: outcome.state.providerId },
      now,
      showResetCountdown,
      reportProviderId === "anthropic" ? settings.claudeStatusPercentage : settings.codexStatusPercentage,
      settings.statuslineDisplay,
      (prefix) => fastRuntime.decorateStatus(model, prefix),
    );
    const owner = statusGeneration;
    if (!reportStillCurrent(outcome)) {
      if (owner === statusGeneration) clearStatusValue(ctx, outcome.state.providerId);
      return;
    }
    if (!safeSetStatus(ctx, status.value, outcome)) return;
    if (shouldSchedule && sessionActive) scheduleStatusRefresh(ctx, model, outcome.cacheExpiresAt);
    const expiry = status.refreshAt ?? status.nextChangeAt;
    const expiryDelay = expiry === undefined ? undefined : expiry - now;
    if (
      sessionActive &&
      ((expiryDelay !== undefined && expiryDelay < CACHE_TTL_MS) ||
        status.hasCountdown ||
        ((showResetCountdown || isCompanionReport) &&
          outcome.state.report.buckets.some(
            (bucket) =>
              (!isCompanionReport || bucket.groupId === "chatgpt-plan") &&
              bucket.resetsAt !== undefined &&
              Number.isFinite(bucket.resetsAt) &&
              bucket.resetsAt * 1_000 > now,
          )))
    ) {
      const generation = statusGeneration;
      const deadlineDelay = expiryDelay ?? STATUS_COUNTDOWN_REFRESH_MS;
      const delay = status.hasCountdown ? Math.min(deadlineDelay, STATUS_COUNTDOWN_REFRESH_MS) : deadlineDelay;
      statusCountdownTimer = setTimeout(() => {
        if (!sessionActive || generation !== statusGeneration) return;
        statusCountdownTimer = undefined;
        if (status.refreshAt !== undefined && Date.now() >= status.refreshAt) {
          if (reportStillCurrent(outcome)) startStatusRefresh(ctx, model, true, status.refreshAt);
          else if (generation === statusGeneration) clearStatusValue(ctx, outcome.state.providerId);
          return;
        }
        publishStatus(ctx, outcome, model, false);
      }, delay);
      statusCountdownTimer.unref?.();
    }
  };

  const invalidateProviderState = (providerId: string, notify = true) => {
    if (providerId === "openai-codex") historyController?.abort();
    const prefix = accountKey(providerId);
    for (const key of failureBackoff.keys()) {
      if (key.startsWith(prefix)) failureBackoff.delete(key);
    }
    for (const key of latestQueries.keys()) {
      if (key.startsWith(prefix)) latestQueries.delete(key);
    }
    cache.clearProvider(providerId, notify);
  };

  const invalidateAdapterState = (adapterId: string) => {
    const accounts = new Set([adapterId]);
    for (const [providerId, observed] of providerIdentities) {
      if (observed.adapterId === adapterId) accounts.add(providerId);
    }
    for (const account of accounts) invalidateProviderState(account);
  };

  const observeProviderIdentity = (providerId: string, adapterId: string, identity: string) => {
    const previous = providerIdentities.get(providerId);
    const evicted =
      !previous && providerIdentities.size >= MAX_ACCOUNT_STATES ? providerIdentities.keys().next().value : undefined;
    const unchanged = previous?.adapterId === adapterId && previous.identity === identity;
    setBoundedMap(providerIdentities, providerId, unchanged ? previous : { adapterId, identity }, MAX_ACCOUNT_STATES);
    if (evicted !== undefined) invalidateProviderState(evicted);
    if (previous && !unchanged) invalidateProviderState(providerId);
  };

  const transitionCurrentIdentity = (providerId: string, identity: string) => {
    const previous = activeCurrentIdentity;
    activeCurrentIdentity = { providerId, identity, queryId: providerQueries.get(providerId) };
    if (!previous) return;
    if (previous.providerId === providerId) {
      if (previous.identity !== identity) invalidateProviderState(providerId);
    } else if (providerQueries.get(previous.providerId) === previous.queryId) {
      invalidateProviderState(previous.providerId);
    }
  };

  const selectedTarget = (providerId: string): string | undefined => {
    const targets = settingsRuntime.get().settings.selectedTargets;
    return Object.hasOwn(targets, providerId) ? targets[providerId] : undefined;
  };

  const invalidateObservedAccount = (providerId: string) => {
    if (providerId !== "antigravity" && providerId !== "google-ai-ultra") return;
    providerIdentities.delete(providerId);
    invalidateProviderState(providerId);
  };

  const reportStillCurrent = (outcome: QueryOutcome): boolean => {
    if (outcome.state.status !== "ready") return true;
    const accountId = usageStateIdentity(outcome.state);
    const observation = outcome.accountObservation;
    if (observation) {
      if (!observation.identity || providerIdentities.get(accountId) !== observation.identity) return false;
      const current = observation.isCurrent();
      if (providerIdentities.get(accountId) !== observation.identity) return false;
      if (!current) {
        invalidateObservedAccount(accountId);
        return false;
      }
    }
    const targets = adapterForProvider(outcome.state.providerId)?.targets;
    return !targets || selectedTarget(accountId) === outcome.rememberedTargetId;
  };

  const queryAdapterStateInternal = async (
    ctx: ExtensionContext,
    adapter: UsageProviderAdapter,
    displayState: UsageDisplayState,
    force: boolean,
    signal: AbortSignal,
    authRetry = 0,
    deadlineAt = Date.now() + DEFAULT_TIMEOUT_MS,
    apiRequest?: ApiQueryRequest,
    identityProviderId = adapter.id,
    backgroundReusableSince?: number,
  ): Promise<QueryOutcome> => {
    const reusableSince = backgroundReusableSince ?? (force ? Date.now() : Number.NEGATIVE_INFINITY);
    const expectedPolicy = usagePolicy(adapter.id);
    const expectedSessionGeneration = sessionGeneration;
    const expectedSessionId = ctx.sessionManager.getSessionId();
    const expectedModelIdentity = modelIdentity(ctx.model);
    const expectedModel = JSON.stringify(ctx.model);
    const expectedTargetId = adapter.targets ? selectedTarget(identityProviderId) : undefined;
    const providerName = providerDisplayName(ctx, identityProviderId);
    const alias = identityProviderId !== adapter.id;
    const aliasRegistration =
      alias || adapter.id === "antigravity" ? snapshotAliasRegistration(ctx, identityProviderId) : undefined;
    const queryId = ++querySequence;
    setBoundedMap(providerQueries, identityProviderId, queryId, MAX_ACCOUNT_STATES);
    const checkOwnership = () => {
      apiRequest?.checkCurrent();
      if (signal.aborted) throw abortError();
      if (
        providerQueries.get(identityProviderId) !== queryId ||
        expectedSessionGeneration !== sessionGeneration ||
        ctx.sessionManager.getSessionId() !== expectedSessionId ||
        !usagePolicyIsCurrent(expectedPolicy) ||
        (adapter.targets !== undefined && selectedTarget(identityProviderId) !== expectedTargetId)
      ) {
        if (apiRequest) throw staleUsageQuery();
        throw abortError();
      }
      if (displayState === "current" || aliasRegistration) {
        const model = ctx.model;
        if (aliasRegistration?.isCurrent() === false && modelIdentity(model) === expectedModelIdentity) {
          invalidateObservedAccount(identityProviderId);
          throw new UsageAliasRegistrationChangedError("Usage alias registration changed.");
        }
        if (JSON.stringify(model) !== expectedModel) {
          if (apiRequest) throw staleUsageQuery();
          throw abortError();
        }
      }
    };
    checkOwnership();
    if (expectedPolicy?.providerId === "anthropic" && !expectedPolicy.enabled) {
      observeProviderIdentity(identityProviderId, adapter.id, "disabled");
      invalidateProviderState(identityProviderId);
      checkOwnership();
      return {
        state: {
          providerId: adapter.id,
          identityProviderId,
          providerName,
          displayState,
          status: "unsupported",
          message:
            "Claude plan limits and extra usage are off. Enable either one in /usage Settings to use the experimental endpoint. Manage usage: https://claude.ai/settings/usage",
        },
      };
    }
    let auth: ResolvedUsageAuth | undefined;
    try {
      auth = await awaitWithDeadline(
        resolveUsageAuth(ctx, adapter, undefined, credentialReader, credentialCandidates, undefined, {
          signal,
          checkCurrent: checkOwnership,
          providerId: identityProviderId,
        }),
        signal,
        Math.max(1, deadlineAt - Date.now()),
        `resolving ${adapter.displayName} runtime auth`,
      );
    } catch (error) {
      checkOwnership();
      if (signal.aborted || !usagePolicyIsCurrent(expectedPolicy)) throw abortError();
      if (isStaleExtensionContextError(error) || isAbortError(error)) throw error;
      observeProviderIdentity(identityProviderId, adapter.id, "auth-error");
      if (expectedPolicy) invalidateProviderState(identityProviderId);
      const authState = isUnsupportedUsageAuthError(error)
        ? "unsupported"
        : expectedPolicy && !isTimeoutError(error)
          ? "failed"
          : undefined;
      if (displayState === "current") {
        transitionCurrentIdentity(identityProviderId, "auth-error");
      }
      checkOwnership();
      return {
        state: {
          providerId: adapter.id,
          identityProviderId,
          providerName,
          displayState,
          status:
            authState === "unsupported" ? "unsupported" : isTimeoutError(error) ? "query-failed" : "auth-unavailable",
          message: errorMessage(error),
        },
        ...(authState ? { authState } : {}),
        rememberedTargetId: expectedTargetId,
      };
    }
    const requiresRequestBoundaryGuard =
      apiRequest !== undefined ||
      alias ||
      adapter.targets !== undefined ||
      [
        "anthropic",
        "antigravity",
        "baseten",
        "command-code",
        "deepseek",
        "google-ai-ultra",
        "minimax",
        "minimax-cn",
        "mistral",
        "moonshotai",
        "moonshotai-cn",
        "openai",
        "vercel-ai-gateway",
        "xai",
        "zai",
        "zai-coding-cn",
      ].includes(adapter.id);
    const requestContextChanged = () =>
      !usagePolicyIsCurrent(expectedPolicy) ||
      expectedSessionGeneration !== sessionGeneration ||
      ctx.sessionManager.getSessionId() !== expectedSessionId ||
      modelIdentity(ctx.model) !== expectedModelIdentity ||
      (adapter.targets !== undefined && selectedTarget(identityProviderId) !== expectedTargetId);
    checkOwnership();
    if (requiresRequestBoundaryGuard && requestContextChanged()) {
      if (apiRequest) throw staleUsageQuery();
      throw abortError();
    }
    if (!auth) {
      observeProviderIdentity(identityProviderId, adapter.id, "auth-unavailable");
      if (expectedPolicy) invalidateProviderState(identityProviderId);
      if (displayState === "current") {
        transitionCurrentIdentity(identityProviderId, "unavailable");
      }
      checkOwnership();
      return {
        state: {
          providerId: adapter.id,
          identityProviderId,
          providerName,
          displayState,
          status: "auth-unavailable",
          message: `No runtime credential is configured for ${providerName}.`,
        },
        authState: "unavailable",
        rememberedTargetId: expectedTargetId,
      };
    }
    observeProviderIdentity(
      identityProviderId,
      adapter.id,
      JSON.stringify({
        auth: auth.fingerprint,
        grant: auth.googleGrant?.revision,
        target: expectedTargetId,
        policy: expectedPolicy,
        registration: adapter.id === "antigravity" ? aliasRegistration?.baseUrl : undefined,
      }),
    );
    if (adapter.id === "openai" && !auth.openaiCompanion) invalidateProviderState(identityProviderId);
    const grant = auth.googleGrant;
    const isCurrent = grant
      ? () =>
          googleGrantIsCurrent(grant, collectOAuthCredentialCandidates(pi, ctx, identityProviderId, credentialReader))
      : (auth.sameOriginAlias?.registrationIsCurrent ?? aliasRegistration?.isCurrent);
    const accountObservation = isCurrent && {
      isCurrent,
      identity: providerIdentities.get(identityProviderId),
    };
    const directZai = (adapter.id === "zai" || adapter.id === "zai-coding-cn") && auth.model.api !== "pi-virtual";
    let retryableAuthChanged = false;
    let guardFailed = false;
    const guard = async () => {
      try {
        checkOwnership();
        if (signal.aborted || requestContextChanged()) {
          if (apiRequest && !signal.aborted) throw staleUsageQuery();
          throw abortError();
        }
        if (!requiresRequestBoundaryGuard) return;
        const revalidated = await awaitWithDeadline(
          resolveUsageAuth(ctx, adapter, undefined, credentialReader, credentialCandidates, undefined, {
            signal,
            checkCurrent: checkOwnership,
            providerId: identityProviderId,
          }),
          signal,
          Math.max(1, deadlineAt - Date.now()),
          `revalidating ${providerName} runtime auth`,
        );
        checkOwnership();
        if (signal.aborted || requestContextChanged()) {
          if (apiRequest && !signal.aborted) throw staleUsageQuery();
          throw abortError();
        }
        if (revalidated?.fingerprint !== auth.fingerprint) {
          if (apiRequest) {
            providerIdentities.delete(identityProviderId);
            invalidateProviderState(identityProviderId);
            throw staleUsageQuery();
          }

          if (alias || directZai || ["deepseek", "google-ai-ultra", "minimax", "minimax-cn"].includes(adapter.id)) {
            retryableAuthChanged = true;
            throw new Error(`${providerName} runtime credential changed during the usage query.`);
          }
          throw abortError();
        }
      } catch (error) {
        guardFailed = true;
        throw error;
      }
    };
    const codexAccount =
      adapter.id === "openai-codex"
        ? codexAccountIdFromAccessToken(openAIAuthAccessToken(auth) ?? "")
        : auth.openaiCompanion?.headers["ChatGPT-Account-Id"];
    const generation = () =>
      !codexAccount ? "" : unsharedCodexAccounts.has(codexAccount) ? undefined : codexCacheGeneration(codexAccount);
    const resetGeneration = generation();
    const fingerprint = resetGeneration ? `${auth.fingerprint}:reset:${resetGeneration}` : auth.fingerprint;
    let queryFingerprint = adapter.targets ? `${fingerprint}:target:${expectedTargetId ?? "unresolved"}` : fingerprint;
    let failureKey = accountKey(identityProviderId, queryFingerprint);
    setBoundedMap(latestQueries, failureKey, queryId, MAX_ACCOUNT_STATES);
    try {
      const previousDiscoveryFailure = failureBackoff.get(failureKey);
      if ((!force || apiRequest) && previousDiscoveryFailure && previousDiscoveryFailure.until > Date.now()) {
        return {
          state: {
            providerId: adapter.id,
            identityProviderId,
            providerName,
            displayState,
            status: "query-failed",
            message: previousDiscoveryFailure.message,
          },
          fingerprint: auth.fingerprint,
          rememberedTargetId: expectedTargetId,
        };
      }
      const target = await resolveUsageTarget(
        adapter,
        auth,
        expectedTargetId,
        signal,
        Math.max(1, deadlineAt - Date.now()),
        guard,
      );
      checkOwnership();
      if (requiresRequestBoundaryGuard && (signal.aborted || requestContextChanged())) {
        if (apiRequest && !signal.aborted) throw staleUsageQuery();
        throw abortError();
      }
      if (target.kind === "selection-required") {
        if (displayState === "current") {
          transitionCurrentIdentity(identityProviderId, queryFingerprint);
        }
        checkOwnership();
        return {
          state: {
            providerId: adapter.id,
            identityProviderId,
            providerName,
            displayState,
            status: "selection-required",
            singularLabel: adapter.targets?.singularLabel ?? "target",
            pluralLabel: adapter.targets?.pluralLabel ?? "targets",
            choices: target.choices,
          },
          fingerprint: auth.fingerprint,
          rememberedTargetId: expectedTargetId,
        };
      }
      queryFingerprint = adapter.targets ? `${fingerprint}:target:${target.targetId ?? "none"}` : fingerprint;
      failureKey = accountKey(identityProviderId, queryFingerprint);
      if (displayState === "current") {
        transitionCurrentIdentity(identityProviderId, queryFingerprint);
      }
      checkOwnership();
      setBoundedMap(latestQueries, failureKey, queryId, MAX_ACCOUNT_STATES);
      const canReuseReport = !force && adapter.id !== "antigravity";
      const cached = canReuseReport ? cache.getEntry(identityProviderId, queryFingerprint) : undefined;
      checkOwnership();
      if (cached) {
        return {
          state: {
            providerId: adapter.id,
            identityProviderId,
            providerName,
            displayState,
            status: "ready",
            report: { ...cached.report, providerName },
          },
          cacheExpiresAt: cached.expiresAt,
          fingerprint: auth.fingerprint,
          accountObservation,
          rememberedTargetId: expectedTargetId,
        };
      }
      const previousFailure = failureBackoff.get(failureKey);
      if ((!force || apiRequest) && previousFailure && previousFailure.until > Date.now()) {
        return {
          state: {
            providerId: adapter.id,
            identityProviderId,
            providerName,
            displayState,
            status: "query-failed",
            message: previousFailure.message,
          },
          fingerprint: auth.fingerprint,
          rememberedTargetId: expectedTargetId,
        };
      }
      failureBackoff.delete(failureKey);
      const query = async (onRateLimit?: (retryAt: number) => void) => {
        if (apiRequest || alias) await guard();
        checkOwnership();
        const queryTimeoutMs = Math.max(
          1,
          deadlineAt - Date.now() - (adapter.id === "command-code" ? COMMAND_CODE_REVALIDATION_RESERVE_MS : 0),
        );
        return queryProviderUsage(
          adapter,
          { ...auth, onRateLimit },
          signal,
          queryTimeoutMs,
          requiresRequestBoundaryGuard ? guard : undefined,
          target.targetId,
        );
      };
      const canShareReport =
        resetGeneration !== undefined &&
        adapter.id !== "antigravity" &&
        (adapter.id !== "openai" || auth.openaiCompanion);
      let checkedBeforeWrite = false;
      const checkPublication = () => {
        checkOwnership();
        if (generation() !== resetGeneration) {
          if (apiRequest) throw staleUsageQuery();
          retryableAuthChanged = true;
          throw new Error("Codex usage was reset during the query.");
        }
        if (apiRequest && latestQueries.get(failureKey) !== queryId) throw staleUsageQuery();
      };
      const { report, createdAt } = await (canShareReport
        ? querySharedUsage({
            key: createHash("sha256")
              .update(JSON.stringify([adapter.id, identityProviderId, queryFingerprint, expectedPolicy?.claudeUsage]))
              .digest("hex"),
            accountKey: createHash("sha256")
              .update(JSON.stringify([adapter.id, auth.openaiCompanion?.headers ?? auth.headers]))
              .digest("hex"),
            providerId: adapter.id,
            secrets: auth.cacheSecrets ?? auth.secrets,
            validate: requiresRequestBoundaryGuard ? guard : undefined,
            checkCurrent: () => {
              checkPublication();
              checkedBeforeWrite = true;
            },
            ttlMs: CACHE_TTL_MS,
            reusableSince,
            ignoreEarlierRateLimit: force && !apiRequest && backgroundReusableSince === undefined,
            discardOnFailure: adapter.invalidateCacheOnFailure === true,
            deadlineAt,
            signal,
            query,
          })
        : query().then((report) => ({ report, createdAt: Date.now() }))
      ).catch(async (error) => {
        if (
          !checkedBeforeWrite &&
          !guardFailed &&
          requiresRequestBoundaryGuard &&
          (apiRequest ||
            adapter.id === "google-ai-ultra" ||
            (canShareReport && error instanceof UsageRateLimitError)) &&
          !isAbortError(error) &&
          !isStaleExtensionContextError(error) &&
          !(error instanceof Error && error.name === "UsageStaleContextError")
        ) {
          await guard();
        }
        throw error;
      });
      if (!checkedBeforeWrite && requiresRequestBoundaryGuard) await guard();
      checkPublication();
      if (
        signal.aborted ||
        expectedSessionGeneration !== sessionGeneration ||
        ctx.sessionManager.getSessionId() !== expectedSessionId
      )
        throw abortError();
      const publicationIsCurrent = !requestContextChanged();
      const effectiveReport = { ...report, providerName };
      if (publicationIsCurrent && latestQueries.get(failureKey) === queryId) {
        failureBackoff.delete(failureKey);
        cache.set(identityProviderId, queryFingerprint, effectiveReport, createdAt);
      }
      checkOwnership();
      return {
        state: {
          providerId: adapter.id,
          identityProviderId,
          providerName,
          displayState,
          status: "ready",
          report: effectiveReport,
        },
        cacheFingerprint: queryFingerprint,
        cacheExpiresAt: createdAt + CACHE_TTL_MS,
        queryId,
        fingerprint: auth.fingerprint,
        accountObservation,
        rememberedTargetId: expectedTargetId,
      };
    } catch (error) {
      checkOwnership();
      if (
        apiRequest &&
        (requestContextChanged() || (error instanceof Error && error.name === "UsageStaleContextError"))
      ) {
        throw staleUsageQuery();
      }
      if (
        signal.aborted ||
        expectedSessionGeneration !== sessionGeneration ||
        ctx.sessionManager.getSessionId() !== expectedSessionId ||
        (requiresRequestBoundaryGuard && requestContextChanged())
      )
        throw abortError();
      if (isStaleExtensionContextError(error) || isAbortError(error)) throw error;
      if (
        !apiRequest &&
        retryableAuthChanged &&
        authRetry === 0 &&
        !signal.aborted &&
        !requestContextChanged() &&
        Date.now() < deadlineAt
      ) {
        if (latestQueries.get(failureKey) === queryId) {
          latestQueries.delete(failureKey);
        }
        return queryAdapterState(
          ctx,
          adapter,
          displayState,
          true,
          signal,
          authRetry + 1,
          deadlineAt,
          undefined,
          identityProviderId,
          backgroundReusableSince ?? (force ? undefined : Number.NEGATIVE_INFINITY),
        );
      }
      const message = errorMessage(error);
      const now = Date.now();
      for (const [key, failure] of failureBackoff) {
        if (failure.until <= now) failureBackoff.delete(key);
      }
      if (!requestContextChanged() && latestQueries.get(failureKey) === queryId) {
        if (adapter.invalidateCacheOnFailure) cache.delete(identityProviderId, queryFingerprint);
        setBoundedMap(failureBackoff, failureKey, { until: now + FAILURE_BACKOFF_MS, message }, MAX_ACCOUNT_STATES);
        usageApi?.changed(identityProviderId, "query-failed");
      }
      checkOwnership();
      return {
        state: {
          providerId: adapter.id,
          identityProviderId,
          providerName,
          displayState,
          status: "query-failed",
          message,
        },
        fingerprint:
          (alias || directZai || adapter.id === "google-ai-ultra") && retryableAuthChanged
            ? undefined
            : auth.fingerprint,
        rememberedTargetId: expectedTargetId,
      };
    }
  };

  const executeAdapterState = async (...args: Parameters<typeof queryAdapterStateInternal>): Promise<QueryOutcome> => {
    const [ctx, adapter, displayState, force, signal, ...rest] = args;
    const policy = usagePolicy(adapter.id);
    if (!policy) return queryAdapterStateInternal(...args);
    const controller = new AbortController();
    policyQueryControllers.set(controller, policy.providerId);
    try {
      const outcome = await queryAdapterStateInternal(
        ctx,
        adapter,
        displayState,
        force,
        AbortSignal.any([signal, controller.signal]),
        ...rest,
      );
      if (signal.aborted || controller.signal.aborted || !usagePolicyIsCurrent(policy)) throw abortError();
      return { ...outcome, usagePolicy: policy };
    } finally {
      controller.abort();
      policyQueryControllers.delete(controller);
    }
  };

  const queryAdapterState = (...args: Parameters<typeof queryAdapterStateInternal>): Promise<QueryOutcome> => {
    const providerId = args[8] ?? args[1].id;
    const apiRequest = args[7];
    if (apiRequest) return executeAdapterState(...args);
    if (providerId === "antigravity") usageApi?.observeRegistration(args[0], providerId);
    const queries = presentationQueries.get(providerId) ?? new Set<Promise<QueryOutcome>>();
    const pending = executeAdapterState(...args);
    queries.add(pending);
    presentationQueries.set(providerId, queries);
    return pending.finally(() => {
      queries.delete(pending);
      if (queries.size === 0 && presentationQueries.get(providerId) === queries) presentationQueries.delete(providerId);
    });
  };

  usageApi = registerUsageApi(pi, {
    invalidateProvider: (providerId) => {
      providerIdentities.delete(providerId);
      invalidateProviderState(providerId, false);
    },
    selectedTarget,
    policyIdentity: () =>
      JSON.stringify({
        openai: usagePolicy("openai"),
        anthropic: usagePolicy("anthropic"),
      }),
    refresh: async (ctx, providerId, signal, deadlineAt, checkCurrent): Promise<UsageQueryResultV1> => {
      await awaitWithDeadline(
        settingsRuntime.flush(),
        signal,
        Math.max(1, deadlineAt - Date.now()),
        "waiting for usage settings publication",
      );
      checkCurrent();
      const adapter = resolveUsageAdapter(ctx, providerId);
      if (!adapter) return { status: "unavailable", providerId, reason: "unsupported" };
      while (true) {
        const presentations = presentationQueries.get(providerId);
        if (!presentations?.size) break;
        await awaitWithDeadline(
          Promise.allSettled([...presentations]),
          signal,
          Math.max(1, deadlineAt - Date.now()),
          "waiting for usage presentation queries",
        );
        checkCurrent();
      }
      const outcome = await queryAdapterState(
        ctx,
        adapter,
        "configured",
        true,
        signal,
        0,
        deadlineAt,
        { checkCurrent },
        providerId,
      );
      checkCurrent();
      const state = outcome.state;
      if (state.status !== "ready") {
        return { status: "unavailable", providerId, reason: state.status };
      }
      const fingerprint = outcome.cacheFingerprint;
      if (!fingerprint) throw staleUsageQuery();
      const entry = cache.getEntry(providerId, fingerprint);
      checkCurrent();
      if (!entry || entry.report !== state.report) throw staleUsageQuery();
      let accountCurrent = true;
      if (adapter.id === "google-ai-ultra") {
        const authCurrent = await outcomeStillCurrent(ctx, ctx.model, undefined, outcome, signal);
        checkCurrent();
        accountCurrent = authCurrent && reportStillCurrent(outcome);
        checkCurrent();
        if (!cache.hasReport(providerId, fingerprint, state.report)) throw staleUsageQuery();
      }
      if (latestQueries.get(accountKey(providerId, fingerprint)) !== outcome.queryId) throw staleUsageQuery();
      if (!accountCurrent) {
        const observed = outcome.accountObservation?.identity;
        if (observed && providerIdentities.get(providerId) === observed) invalidateObservedAccount(providerId);
        throw staleUsageQuery();
      }
      return {
        status: "ready",
        providerId,
        source: "refresh",
        expiresAt: entry.expiresAt,
        report:
          state.report.providerId === providerId
            ? copyUsageReportForApi(state.report)
            : copyUsageReportForApi({ ...state.report, providerId }),
      };
    },
  });

  const loadTargetChoices = async (
    ctx: ExtensionContext,
    adapter: UsageProviderAdapter,
    signal: AbortSignal,
    identityProviderId: string,
  ) => {
    if (!adapter.targets) throw new Error("Provider does not support usage targets.");
    const expectedSessionGeneration = sessionGeneration;
    const expectedSessionId = ctx.sessionManager.getSessionId();
    const expectedModel = modelIdentity(ctx.model);
    const expectedTargetId = selectedTarget(identityProviderId);
    const providerName = providerDisplayName(ctx, identityProviderId);
    const deadlineAt = Date.now() + DEFAULT_TIMEOUT_MS;
    const changed = () =>
      expectedSessionGeneration !== sessionGeneration ||
      ctx.sessionManager.getSessionId() !== expectedSessionId ||
      modelIdentity(ctx.model) !== expectedModel ||
      selectedTarget(identityProviderId) !== expectedTargetId;
    const auth = await awaitWithDeadline(
      resolveUsageAuth(ctx, adapter, undefined, credentialReader, credentialCandidates, undefined, {
        signal,
        providerId: identityProviderId,
      }),
      signal,
      Math.max(1, deadlineAt - Date.now()),
      `resolving ${providerName} runtime auth`,
    );
    if (!auth || signal.aborted || changed()) throw abortError();
    const guard = async () => {
      if (signal.aborted || changed()) throw abortError();
      const revalidated = await awaitWithDeadline(
        resolveUsageAuth(ctx, adapter, undefined, credentialReader, credentialCandidates, undefined, {
          signal,
          providerId: identityProviderId,
        }),
        signal,
        Math.max(1, deadlineAt - Date.now()),
        `revalidating ${providerName} runtime auth`,
      );
      if (signal.aborted || changed() || revalidated?.fingerprint !== auth.fingerprint) {
        throw abortError();
      }
    };
    const choices = await listUsageTargets(adapter, auth, signal, Math.max(1, deadlineAt - Date.now()), guard);
    return { choices, fingerprint: auth.fingerprint };
  };

  const queryCurrentState = async (
    ctx: ExtensionContext,
    model: PiModel | undefined,
    force: boolean,
    signal: AbortSignal,
    backgroundReusableSince?: number,
  ): Promise<QueryOutcome> => {
    const adapter = resolveUsageAdapter(ctx, model?.provider);
    if (!adapter) {
      const providerId = model?.provider ?? "none";
      transitionCurrentIdentity(providerId, "unsupported");
      return {
        state: {
          providerId,
          identityProviderId: providerId,
          providerName: providerDisplayName(ctx, providerId),
          displayState: "current",
          status: "unsupported",
          message: model
            ? `Usage reporting is not supported for ${providerDisplayName(ctx, providerId)}.`
            : "No model is selected.",
        },
      };
    }
    return queryAdapterState(
      ctx,
      adapter,
      "current",
      force,
      signal,
      0,
      undefined,
      undefined,
      model?.provider,
      backgroundReusableSince,
    );
  };

  const refreshCurrentStatus = async (
    ctx: ExtensionContext,
    model: PiModel | undefined,
    force: boolean,
    backgroundReusableSince?: number,
  ) => {
    const adapter = resolveUsageAdapter(ctx, model?.provider);
    if (!adapter || !model) {
      const providerId = model?.provider ?? "none";
      transitionCurrentIdentity(providerId, "unsupported");
      clearStatus(ctx);
      return;
    }
    if (adapter.publishesStatusline === false || (adapter.id === "anthropic" && !usagePolicy(adapter.id)?.enabled)) {
      if (adapter.id === "anthropic") invalidateProviderState(model.provider);
      clearStatus(ctx);
      return;
    }
    const aliasRegistration =
      model.provider !== adapter.id || adapter.id === "antigravity"
        ? snapshotAliasRegistration(ctx, model.provider)
        : undefined;
    const menu =
      force && adapter.id === "antigravity" && antigravityMenu?.generation === statusGeneration
        ? antigravityMenu
        : undefined;
    if (menu && presentationQueries.has(adapter.id)) {
      clearStatusValue(ctx, adapter.id);
      return;
    }
    if (!menu) statusGeneration += 1;
    const generation = statusGeneration;
    clearStatusCountdownTimer();
    statusController?.abort();
    const controller = new AbortController();
    statusController = controller;
    activeControllers.add(controller);
    const ownsStatus = () => sessionActive && generation === statusGeneration && !controller.signal.aborted;
    try {
      if (!safeSetStatus(ctx, "checking")) return;
      const outcome = await queryCurrentState(ctx, model, force, controller.signal, backgroundReusableSince);
      if (!ownsStatus()) return;
      const stable = await outcomeStillCurrent(ctx, model, generation, outcome, controller.signal);
      if (!ownsStatus()) return;
      if (!stable) {
        if (adapter.id === "google-ai-ultra") {
          publishStatus(ctx, changedAccountOutcome(outcome), model, true);
          return;
        }
        queueMicrotask(() => {
          if (sessionActive && generation === statusGeneration) startStatusRefresh(ctx, ctx.model, false);
        });
        return;
      }
      if (menu && menu === antigravityMenu) menu.update({ outcome, model });
      publishStatus(ctx, outcome, model, true);
    } catch (error) {
      if (
        isAbortError(error) &&
        ownsStatus() &&
        aliasRegistration &&
        (error instanceof UsageAliasRegistrationChangedError || !aliasRegistration.isCurrent())
      ) {
        if (menu) clearStatusValue(ctx, adapter.id);
        else clearStatus(ctx, adapter.id);
        return;
      }
      throw error;
    } finally {
      controller.abort();
      activeControllers.delete(controller);
      if (statusController === controller) statusController = undefined;
    }
  };

  const startStatusRefresh = (
    ctx: ExtensionContext,
    model: PiModel | undefined,
    force: boolean,
    backgroundReusableSince?: number,
  ) => {
    void refreshCurrentStatus(ctx, model, force, backgroundReusableSince).catch((error) => {
      if (isStaleExtensionContextError(error) || isAbortError(error)) return;
      const message = errorMessage(error);
      console.error("[pi-usage] refresh failed:", message);
      safeSetStatus(ctx, `usage err: ${message.slice(0, 50)}`);
    });
  };

  pi.events.on(ACCOUNTS_SELECTION_COMMITTED_CHANNEL, (value) => {
    try {
      if (!value || typeof value !== "object" || Array.isArray(value)) return;
      const event = value as Record<string, unknown>;
      const session = event.session;
      const sessionId = event.sessionId;
      const providerId = event.providerId;
      const ctx = activeContext;
      if (
        !session ||
        typeof session !== "object" ||
        Array.isArray(session) ||
        typeof sessionId !== "string" ||
        typeof providerId !== "string" ||
        !ctx ||
        !sessionActive ||
        session !== ctx.sessionManager ||
        sessionId !== ctx.sessionManager.getSessionId()
      )
        return;

      if (providerId === "google-ai-ultra") {
        usageApi?.cancelStaleRefresh(ctx, providerId);
        invalidateObservedAccount(providerId);
      }
      if (providerId !== ctx.model?.provider) return;
      clearStatus(ctx);
      const generation = sessionGeneration;
      queueMicrotask(() => {
        const current = activeContext;
        try {
          if (
            !sessionActive ||
            generation !== sessionGeneration ||
            !current ||
            current.sessionManager !== session ||
            current.sessionManager.getSessionId() !== sessionId ||
            current.model?.provider !== providerId
          )
            return;
        } catch {
          return;
        }
        startStatusRefresh(current, current.model, true, Number.NEGATIVE_INFINITY);
      });
    } catch {}
  });

  const runMenuOperation = async <T>(
    ctx: ExtensionCommandContext,
    label: string,
    parentSignal: AbortSignal,
    operation: (signal: AbortSignal) => Promise<T>,
    cancellable = true,
  ): Promise<T | undefined> => {
    const { runTask } = await import("@narumitw/pi-tui-kit");
    if (parentSignal.aborted) return undefined;
    const result = await runTask(ctx, {
      label,
      signal: parentSignal,
      cancellable,
      onError: () => undefined,
      task: ({ signal }) => operation(signal),
    });
    switch (result.kind) {
      case "completed":
        return result.value;
      case "cancelled":
      case "stale":
        return undefined;
      case "error":
        throw result.error;
    }
  };

  const outcomeStillCurrent = async (
    ctx: ExtensionContext,
    model: PiModel | undefined,
    generation: number | undefined,
    outcome: QueryOutcome,
    signal: AbortSignal,
  ): Promise<boolean> => {
    const adapter = adapterForProvider(outcome.state.providerId);
    const identityProviderId = usageStateIdentity(outcome.state);
    const stillCurrent = () =>
      !signal.aborted &&
      usagePolicyIsCurrent(outcome.usagePolicy) &&
      (generation === undefined || generation === statusGeneration) &&
      modelIdentity(ctx.model) === modelIdentity(model) &&
      (!adapter?.targets || selectedTarget(identityProviderId) === outcome.rememberedTargetId);
    if (!stillCurrent()) return false;
    const { authState, fingerprint, state } = outcome;
    if (!authState && !fingerprint) return true;
    if (!adapter) return false;
    try {
      const auth = await awaitWithDeadline(
        resolveUsageAuth(ctx, adapter, undefined, credentialReader, credentialCandidates, undefined, {
          signal,
          providerId: identityProviderId,
        }),
        signal,
        DEFAULT_TIMEOUT_MS,
        `revalidating ${adapter.displayName} runtime auth`,
      );
      if (!stillCurrent()) return false;
      return authState ? authState === "unavailable" && auth === undefined : auth?.fingerprint === fingerprint;
    } catch (error) {
      if (error instanceof UsageAliasRegistrationChangedError && stillCurrent()) return false;
      if (isAbortError(error) || isStaleExtensionContextError(error)) throw error;
      const unchangedFailure =
        (authState === "unsupported" && isUnsupportedUsageAuthError(error)) ||
        (authState === "failed" &&
          state.status === "auth-unavailable" &&
          !isUnsupportedUsageAuthError(error) &&
          !isTimeoutError(error) &&
          errorMessage(error) === state.message);
      return unchangedFailure && stillCurrent();
    }
  };

  const confirmForPublication = async (
    ctx: ExtensionContext,
    model: PiModel | undefined,
    generation: number,
    outcome: QueryOutcome,
    signal: AbortSignal,
  ) => {
    const accountId = usageStateIdentity(outcome.state);
    const observed = providerIdentities.get(accountId);
    const authCurrent = await outcomeStillCurrent(ctx, model, generation, outcome, signal);
    return {
      accountId,
      outcome,
      canPublish: () => authCurrent && providerIdentities.get(accountId) === observed && reportStillCurrent(outcome),
    };
  };

  const queryStableAdapterState = async (
    ctx: ExtensionContext,
    adapter: UsageProviderAdapter,
    displayState: UsageDisplayState,
    force: boolean,
    signal: AbortSignal,
    providerId?: string,
  ): Promise<QueryOutcome> => {
    const query = () =>
      queryAdapterState(ctx, adapter, displayState, force, signal, 0, undefined, undefined, providerId);
    if (!usagePolicy(adapter.id)) return query();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const model = ctx.model;
      const generation = statusGeneration;
      const outcome = await query();
      if (signal.aborted) throw abortError();
      if (await outcomeStillCurrent(ctx, model, generation, outcome, signal)) return outcome;
      force = false;
    }
    throw new Error(`${adapter.displayName} runtime authentication kept changing; reopen /usage to retry.`);
  };

  const queryStableCurrent = async (
    ctx: ExtensionCommandContext,
    force: boolean,
    controller: AbortController,
    label: string,
  ): Promise<StableCurrent | undefined> => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const model = ctx.model;
      const generation = statusGeneration;
      const result = await runMenuOperation(ctx, label, controller.signal, async (signal) => {
        if (generation === statusGeneration && antigravityMenu?.generation === generation && statusController) {
          statusController.abort();
          clearStatusValue(ctx, "antigravity");
        }
        const outcome = await queryCurrentState(ctx, model, force, signal);
        return {
          outcome,
          stable: await outcomeStillCurrent(ctx, model, generation, outcome, signal),
        };
      });
      if (!result || controller.signal.aborted || generation !== statusGeneration) return undefined;
      if (result.stable && reportStillCurrent(result.outcome)) return { outcome: result.outcome, model };
      clearStaleAccountStatus(ctx);
      force = false;
    }
    ctx.ui.notify("The active model or account kept changing; reopen /usage to retry.", "warning");
    return undefined;
  };

  const showMenu = async (ctx: ExtensionCommandContext): Promise<void> => {
    if (!ctx.hasUI) throw new Error("/usage requires TUI or RPC mode.");
    historyController?.abort();
    const controller = new AbortController();
    const menuSessionGeneration = sessionGeneration;
    let menuGeneration = -1;
    let initialLoad = true;
    let resume: { timer: ReturnType<typeof setTimeout>; model: PiModel; expiresAt: number } | undefined;
    const publishStableCurrent = (ctx: ExtensionCommandContext, current: StableCurrent) => {
      resume = undefined;
      if (!current.model) return safeSetStatus(ctx, undefined);
      const { cacheExpiresAt } = current.outcome;
      publishStatus(ctx, { ...current.outcome, cacheExpiresAt: undefined }, current.model, sessionActive);
      if (statusRefreshTimer && cacheExpiresAt !== undefined && current.outcome.state.providerId !== "antigravity") {
        resume = { timer: statusRefreshTimer, model: current.model, expiresAt: cacheExpiresAt };
      }
    };
    activeControllers.add(controller);
    try {
      if (isOfficialCodexModel(ctx.model)) {
        const refreshed = await runMenuOperation(
          ctx,
          "Checking Codex Fast capability…",
          controller.signal,
          async (signal) => {
            await fastRuntime.refreshCapabilities(ctx, signal);
            return true;
          },
        );
        if (!refreshed || controller.signal.aborted) return;
      }
      statusGeneration += 1;
      menuGeneration = statusGeneration;
      statusController?.abort();
      statusController = undefined;
      clearStatusTimers();
      let stableCurrent = await queryStableCurrent(ctx, false, controller, "Checking current usage…");
      if (!stableCurrent) return;
      publishStableCurrent(ctx, stableCurrent);
      initialLoad = false;
      let current = stableCurrent.outcome;
      let visibleStates: ProviderUsageState[] = [current.state];
      let configuredAntigravity: QueryOutcome | undefined;
      let configuredGoogle: QueryOutcome | undefined;
      const replaceVisibleAntigravity = (next: ProviderUsageState) => {
        visibleStates = visibleStates.map((state) => (usageStateIdentity(state) === "antigravity" ? next : state));
      };
      const updateAntigravity = (next: StableCurrent) => {
        stableCurrent = next;
        current = next.outcome;
        replaceVisibleAntigravity(current.state);
      };
      if (stableCurrent.model?.provider === "antigravity") {
        antigravityMenu = { generation: menuGeneration, update: updateAntigravity };
      }
      const queryMenuAdapter = async (
        adapter: UsageProviderAdapter,
        displayState: UsageDisplayState,
        force: boolean,
        signal: AbortSignal,
      ) => {
        const outcome = await queryStableAdapterState(ctx, adapter, displayState, force, signal);
        if (
          adapter.id === "antigravity" &&
          displayState === "configured" &&
          !signal.aborted &&
          !controller.signal.aborted &&
          statusGeneration === menuGeneration
        ) {
          configuredAntigravity = outcome;
          replaceVisibleAntigravity(outcome.state);
        }
        return outcome;
      };
      const revalidateCurrent = async (force = false) => {
        const next = await queryStableCurrent(ctx, force, controller, "Revalidating current usage…");
        if (!next || controller.signal.aborted || statusGeneration !== menuGeneration) return undefined;
        if (next.model?.provider === "antigravity" && modelIdentity(ctx.model) === modelIdentity(next.model)) {
          updateAntigravity(next);
          publishStableCurrent(ctx, next);
        }
        return next;
      };
      const showConfiguredProvider = (revalidated: StableCurrent, outcome: QueryOutcome) => {
        if (controller.signal.aborted || statusGeneration !== menuGeneration) return;
        if (revalidated.model?.provider !== "antigravity") {
          stableCurrent = revalidated;
          current = revalidated.outcome;
          if (revalidated.model?.provider === "google-ai-ultra") publishStableCurrent(ctx, revalidated);
        }
        configuredGoogle = outcome.state.providerId === "google-ai-ultra" ? outcome : undefined;
        visibleStates = [
          usageStateIdentity(outcome.state) === usageStateIdentity(current.state)
            ? current.state
            : { ...outcome.state, displayState: "configured" },
        ];
      };
      let fastState = settingsRuntime.get();
      let resetAvailability: CodexResetAvailability | undefined;
      let selectedReset: CodexResetOption | undefined;
      let resetAuthFingerprint: string | undefined;
      let resetModelIdentity: string | undefined;
      let redemptionId: string | undefined;
      let resetOutcome: CodexResetOutcome | undefined;
      let resetFailure: string | undefined;
      const clearVisibleReports = (
        matches: (state: ProviderUsageState) => boolean,
        message: string,
        policy?: QueryOutcome["usagePolicy"],
      ) => {
        const clearReport = (state: ProviderUsageState): ProviderUsageState =>
          matches(state)
            ? {
                providerId: state.providerId,
                identityProviderId: state.identityProviderId,
                providerName: state.providerName,
                displayState: state.displayState,
                status: "unsupported",
                message,
              }
            : state;
        visibleStates = visibleStates.map(clearReport);
        if (matches(current.state)) {
          current = { state: clearReport(current.state), usagePolicy: policy };
          stableCurrent = { model: stableCurrent?.model, outcome: current };
        }
      };
      const actionableTargetState = (): ProviderUsageState | undefined => {
        if (visibleStates.length !== 1) return undefined;
        const state = visibleStates[0];
        if (state === current.state && !reportStillCurrent(current)) return undefined;
        return state &&
          (state.status === "ready" || state.status === "selection-required") &&
          adapterForProvider(state.providerId)?.targets
          ? state
          : undefined;
      };
      const promptForTarget = async (state: ProviderUsageState, stateFingerprint?: string): Promise<boolean> => {
        const adapter = adapterForProvider(state.providerId);
        if (!adapter?.targets) return false;
        const identityProviderId = usageStateIdentity(state);
        const providerName = state.providerName;
        const expectedRememberedTargetId = selectedTarget(identityProviderId);
        const snapshot =
          state.status === "selection-required" && stateFingerprint
            ? { choices: state.choices, fingerprint: stateFingerprint }
            : await runMenuOperation(ctx, `Loading ${adapter.targets.pluralLabel}…`, controller.signal, (signal) =>
                loadTargetChoices(ctx, adapter, signal, identityProviderId),
              );
        if (!snapshot || controller.signal.aborted || statusGeneration !== menuGeneration) {
          return false;
        }
        const selectOptions = createUsageTargetSelectOptions(snapshot.choices);
        const selected = await ctx.ui.select(
          `Select ${adapter.targets.singularLabel} for ${providerName}`,
          [...selectOptions.options],
          { signal: controller.signal },
        );
        if (
          selected === undefined ||
          controller.signal.aborted ||
          statusGeneration !== menuGeneration ||
          selectedTarget(identityProviderId) !== expectedRememberedTargetId
        ) {
          return false;
        }
        const targetId = selectOptions.targetIdFor(selected);
        if (!targetId) return false;
        const revalidated = await runMenuOperation(
          ctx,
          `Revalidating ${adapter.targets.singularLabel}…`,
          controller.signal,
          (signal) => loadTargetChoices(ctx, adapter, signal, identityProviderId),
        );
        if (
          !revalidated ||
          controller.signal.aborted ||
          statusGeneration !== menuGeneration ||
          selectedTarget(identityProviderId) !== expectedRememberedTargetId
        ) {
          return false;
        }
        if (
          revalidated.fingerprint !== snapshot.fingerprint ||
          !revalidated.choices.some((choice) => choice.id === targetId)
        ) {
          ctx.ui.notify(`${providerName} ${adapter.targets.pluralLabel} changed; choose again.`, "warning");
          return false;
        }
        const saveTarget = async (signal: AbortSignal) => {
          const updated = await settingsRuntime.updateSelectedTarget(identityProviderId, targetId, signal, async () => {
            let published: Awaited<ReturnType<typeof loadTargetChoices>>;
            try {
              published = await loadTargetChoices(ctx, adapter, signal, identityProviderId);
            } catch (error) {
              if (
                signal.aborted ||
                controller.signal.aborted ||
                statusGeneration !== menuGeneration ||
                isStaleExtensionContextError(error)
              ) {
                throw error;
              }
              throw new UsageTargetSelectionChangedError();
            }
            if (
              published.fingerprint !== snapshot.fingerprint ||
              !published.choices.some((choice) => choice.id === targetId)
            ) {
              throw new UsageTargetSelectionChangedError();
            }
          });
          if (menuSessionGeneration !== sessionGeneration) return updated;
          invalidateProviderState(identityProviderId, false);
          if (targetId !== expectedRememberedTargetId) {
            clearVisibleReports(
              (entry) => usageStateIdentity(entry) === identityProviderId,
              "Billing target changed. Refresh usage to load the current report.",
            );
            const model = ctx.model;
            if (model?.provider === identityProviderId) {
              if (statusGeneration === menuGeneration) clearStatusValue(ctx);
              else clearStatus(ctx);
              if (sessionActive) scheduleStatusRefresh(ctx, model);
            }
          }
          usageApi?.observe(ctx);
          return updated;
        };
        try {
          const saved = await runMenuOperation(
            ctx,
            `Saving ${adapter.targets.singularLabel}…`,
            controller.signal,
            saveTarget,
          );
          return saved !== undefined && !controller.signal.aborted && statusGeneration === menuGeneration;
        } catch (error) {
          if (error instanceof UsageTargetSelectionChangedError) {
            ctx.ui.notify(`${providerName} ${adapter.targets.pluralLabel} changed; choose again.`, "warning");
            return false;
          }
          throw error;
        }
      };
      const { defineMenu, runMenu } = await import("@narumitw/pi-tui-kit");
      if (controller.signal.aborted || statusGeneration !== menuGeneration) return;
      type Screen = "main" | "providers" | "reset-picker" | "reset-confirm" | "reset-result" | "reset-error";
      type Action =
        | "refresh"
        | "settings"
        | "target"
        | "toggle-fast"
        | "another"
        | "all"
        | "provider"
        | "open-resets"
        | "history"
        | "select-reset"
        | "cancel-reset"
        | "consume-reset"
        | "back-to-usage"
        | "back-to-resets";
      const menu = defineMenu<undefined, Screen, Action, ExtensionCommandContext>({
        start: "main",
        screens: {
          main: () => {
            const currentState = reportStillCurrent(current) ? current.state : changedAccountOutcome(current).state;
            const now = Date.now();
            const displayStates = visibleStates.map((state) => {
              if (state === current.state) return antigravityMenuState(currentState, now);
              const configured =
                state.providerId === "antigravity"
                  ? configuredAntigravity
                  : state.providerId === "google-ai-ultra"
                    ? configuredGoogle
                    : undefined;
              if (configured && !reportStillCurrent(configured)) return changedAccountOutcome(configured).state;
              return antigravityMenuState(state, now);
            });
            if (currentState !== current.state && statusGeneration === menuGeneration) clearStaleAccountStatus(ctx);
            const fastAvailability = fastRuntime.availability(ctx.model);
            const targetState = actionableTargetState();
            const targetAdapter = adapterForProvider(targetState?.providerId);
            const fastLines =
              fastAvailability.kind === "available"
                ? [`Fast mode: ${fastAvailability.enabled ? "On" : "Off"}`, FAST_USAGE_WARNING]
                : fastAvailability.kind === "unavailable"
                  ? [`Fast mode: Unavailable · ${fastAvailability.reason}`]
                  : fastAvailability.kind === "unknown"
                    ? [`Fast mode: Unknown · ${fastAvailability.reason}`]
                    : [];
            return {
              kind: "actions",
              title: "Provider usage",
              lines: [...formatProviderStates(displayStates).split("\n"), ...fastLines],
              items: [
                { id: "refresh", label: REFRESH_CURRENT, action: "refresh" },
                { id: "settings", label: SETTINGS, action: "settings" },
                ...(targetState && targetAdapter?.targets
                  ? [
                      {
                        id: "target",
                        label: `${targetState.status === "selection-required" ? "Select" : "Change"} ${targetAdapter.targets.singularLabel}…`,
                        action: "target" as const,
                      },
                    ]
                  : []),
                ...(fastAvailability.kind === "available" ||
                (fastState.settings.codexFastMode && isOfficialCodexModel(ctx.model))
                  ? [
                      {
                        id: "toggle-fast",
                        label: fastState.settings.codexFastMode ? "Turn Fast mode off" : "Turn Fast mode on",
                        description:
                          fastState.kind === "invalid"
                            ? "Repair pi-usage.json and reload before changing Fast mode."
                            : FAST_USAGE_WARNING,
                        disabled: fastState.kind === "invalid",
                        action: "toggle-fast" as const,
                      },
                    ]
                  : []),
                ...(current.state.status === "ready" && usageStateIdentity(current.state) === "openai-codex"
                  ? [
                      {
                        id: "open-resets",
                        label: REDEEM_CODEX_RESET,
                        description: codexResetActionDescription(current.state.report),
                        disabled: codexResetCount(current.state.report) === 0,
                        action: "open-resets" as const,
                      },
                    ]
                  : []),
                ...(currentState.status === "ready" &&
                usageStateIdentity(currentState) === "openai-codex" &&
                visibleStates.length === 1 &&
                visibleStates[0] === current.state
                  ? [{ id: "history", label: "Usage history", action: "history" as const }]
                  : []),
                { id: "another", label: VIEW_ANOTHER, action: "another" },
                { id: "all", label: VIEW_ALL, action: "all" },
                { id: "close", label: CLOSE, close: true },
              ],
              hint: "close",
            };
          },
          providers: () => ({
            kind: "actions",
            title: "Select a configured provider",
            items: configuredAdapters(ctx)
              .filter((adapter) => adapter.id !== ctx.model?.provider)
              .map((adapter) => ({
                id: adapter.id,
                label: providerDisplayName(ctx, adapter.id),
                action: "provider" as const,
              })),
            hint: "back",
          }),
          "reset-picker": () => ({
            kind: "choice",
            title: "Usage limit resets",
            lines: [
              `${resetAvailability?.availableCount ?? 0} ${resetLabel(resetAvailability?.availableCount ?? 0)} available.`,
            ],
            items: (resetAvailability?.options ?? []).map((option, index) => ({
              id: `reset-${index}`,
              label: option.title,
              description: resetOptionExpiration(option),
              details: [option.description],
            })),
            action: "select-reset",
            initialItemId: "reset-0",
            hint: "back",
          }),
          "reset-confirm": () => ({
            kind: "actions",
            title: "Use this reset?",
            lines: resetConfirmationLines(selectedReset),
            items: [
              { id: "cancel-reset", label: "No, go back", action: "cancel-reset" },
              { id: "consume-reset", label: "Yes, use reset", action: "consume-reset" },
            ],
            hint: "back",
          }),
          "reset-result": () => ({
            kind: "actions",
            title: "Usage limit resets",
            lines: [
              formatCodexResetOutcome(
                resetOutcome,
                current.state.status === "ready" ? codexResetCount(current.state.report) : undefined,
              ),
            ],
            items: [
              {
                id: "back-to-usage",
                label: "Back to usage",
                action: "back-to-usage",
              },
              { id: "close", label: CLOSE, close: true },
            ],
            hint: "back",
          }),
          "reset-error": () => ({
            kind: "actions",
            title: "Usage limit resets",
            lines: [resetFailure ?? "Couldn't reset usage. Please try again."],
            items: [
              { id: "consume-reset", label: "Try again", action: "consume-reset" },
              { id: "back-to-resets", label: "Back", action: "back-to-resets" },
            ],
            hint: "back",
          }),
        },
        actions: {
          target: async () => {
            const targetState = actionableTargetState();
            if (!targetState) return { kind: "rejected" };
            try {
              const stateFingerprint = targetState === current.state ? current.fingerprint : undefined;
              if (!(await promptForTarget(targetState, stateFingerprint))) {
                return { kind: "stay" };
              }
              const adapter = adapterForProvider(targetState.providerId);
              if (!adapter) return { kind: "rejected" };
              if (targetState.displayState === "current") {
                const refreshed = await queryStableCurrent(
                  ctx,
                  true,
                  controller,
                  `Checking ${providerDisplayName(ctx, adapter.id)} usage…`,
                );
                if (!refreshed) return { kind: "stay" };
                stableCurrent = refreshed;
                current = refreshed.outcome;
                visibleStates = [current.state];
                publishStableCurrent(ctx, refreshed);
                return { kind: "stay" };
              }
              const outcome = await runMenuOperation(
                ctx,
                `Checking ${providerDisplayName(ctx, adapter.id)} usage…`,
                controller.signal,
                (signal) => queryStableAdapterState(ctx, adapter, "configured", true, signal),
              );
              if (!outcome) return { kind: "stay" };
              const revalidated = await revalidateCurrent();
              if (!revalidated) return { kind: "stay" };
              showConfiguredProvider(revalidated, outcome);
              return { kind: "stay" };
            } catch (error) {
              if (isAbortError(error) || isStaleExtensionContextError(error)) {
                return { kind: "stay" };
              }
              ctx.ui.notify(`Could not select target: ${errorMessage(error)}`, "error");
              return { kind: "stay" };
            }
          },
          settings: async () => {
            await showUsageSettings(
              ctx,
              settingsRuntime,
              controller.signal,
              () => statusGeneration === menuGeneration && !controller.signal.aborted,
              (id, uiClosed) => {
                if (id === "openaiUseCodexUsage" || id === "anthropicExtraUsage" || id === "claudePlanLimits") {
                  if (menuSessionGeneration !== sessionGeneration) return;
                  const providerId = id === "openaiUseCodexUsage" ? "openai" : "anthropic";
                  usageGenerations[providerId] += 1;
                  cancelPolicyQueries(providerId);
                  invalidateAdapterState(providerId);
                  clearVisibleReports(
                    (state) => state.providerId === providerId,
                    "Usage settings changed. Refresh usage to load the current report.",
                    usagePolicy(providerId),
                  );
                  usageApi?.observe(ctx);
                  if (resolveUsageAdapter(ctx, ctx.model?.provider)?.id === providerId) {
                    statusController?.abort();
                    clearStatusTimers();
                    safeSetStatus(ctx, undefined);
                    if (
                      sessionActive &&
                      (uiClosed || statusGeneration !== menuGeneration || controller.signal.aborted)
                    ) {
                      startStatusRefresh(ctx, ctx.model, false);
                    }
                  }
                  return;
                }
                if (
                  (id === "codexStatusResetCountdown" ||
                    id === "codexStatusPercentage" ||
                    id === "claudeStatusResetCountdown" ||
                    id === "claudeStatusPercentage") &&
                  stableCurrent &&
                  stableCurrent.outcome.state.providerId !== "antigravity" &&
                  statusGeneration === menuGeneration &&
                  !controller.signal.aborted
                ) {
                  publishStableCurrent(ctx, stableCurrent);
                }
              },
            );
            if (controller.signal.aborted || statusGeneration !== menuGeneration) return { kind: "close" };
            fastState = settingsRuntime.get();
            const revalidated = await queryStableCurrent(ctx, false, controller, "Applying usage settings…");
            if (!revalidated) return { kind: "stay" };
            stableCurrent = revalidated;
            current = revalidated.outcome;
            visibleStates = [current.state];
            publishStableCurrent(ctx, revalidated);
            return { kind: "stay" };
          },
          "toggle-fast": async () => {
            const availability = fastRuntime.availability(ctx.model);
            const enabled = settingsRuntime.get().settings.codexFastMode;
            if ((availability.kind !== "available" && !enabled) || fastState.kind === "invalid") {
              return { kind: "rejected" };
            }
            const changed = await fastRuntime.toggle(ctx, !enabled, controller.signal);
            if (!changed) return { kind: "rejected" };
            fastState = settingsRuntime.get();
            return { kind: "stay" };
          },
          history: async ({ signal }) => {
            if (!current.fingerprint || usageStateIdentity(current.state) !== "openai-codex")
              return { kind: "rejected" };
            const owner = new AbortController();
            historyController = owner;
            try {
              const { showCodexHistory } = await import("./codex-history-menu.js");
              const kind = await showCodexHistory(
                ctx,
                credentialCandidates,
                current.fingerprint,
                AbortSignal.any([signal, owner.signal]),
                () => !controller.signal.aborted && !owner.signal.aborted,
                DEFAULT_TIMEOUT_MS,
              );
              return { kind };
            } finally {
              owner.abort();
              if (historyController === owner) historyController = undefined;
            }
          },
          "open-resets": async () => {
            const summaryCount =
              current.state.status === "ready" && current.state.providerId === "openai-codex"
                ? codexResetCount(current.state.report)
                : undefined;
            try {
              const loaded = await runMenuOperation(
                ctx,
                "Checking usage limit resets…",
                controller.signal,
                async (signal) => {
                  const expectedModel = modelIdentity(ctx.model);
                  const auth = await awaitWithDeadline(
                    resolveCodexResetAuth(ctx, undefined, credentialReader, credentialCandidates),
                    signal,
                    DEFAULT_TIMEOUT_MS,
                    "resolving current Codex reset authentication",
                  );
                  let availability: CodexResetAvailability;
                  try {
                    availability = await listCodexResetCredits(auth, signal, DEFAULT_TIMEOUT_MS);
                  } catch (error) {
                    if (isAbortError(error) || summaryCount === undefined || summaryCount <= 0) {
                      throw error;
                    }
                    availability = {
                      availableCount: summaryCount,
                      options: [genericCodexResetOption()],
                    };
                  }
                  const revalidated = await awaitWithDeadline(
                    resolveCodexResetAuth(ctx, undefined, credentialReader, credentialCandidates),
                    signal,
                    DEFAULT_TIMEOUT_MS,
                    "revalidating current Codex reset authentication",
                  );
                  if (modelIdentity(ctx.model) !== expectedModel || revalidated.fingerprint !== auth.fingerprint) {
                    throw new Error("The active Codex model or account changed while loading usage limit resets.");
                  }
                  return { availability, auth, expectedModel };
                },
              );
              if (!loaded) return { kind: "stay" };
              resetAvailability = loaded.availability;
              resetAuthFingerprint = loaded.auth.fingerprint;
              resetModelIdentity = loaded.expectedModel;
              selectedReset = undefined;
              redemptionId = undefined;
              resetOutcome = undefined;
              resetFailure = undefined;
              return {
                kind: "to",
                screen: loaded.availability.availableCount > 0 ? "reset-picker" : "reset-result",
              };
            } catch (error) {
              if (isAbortError(error) || isStaleExtensionContextError(error)) {
                return { kind: "stay" };
              }
              ctx.ui.notify(`Couldn't load usage limit resets: ${errorMessage(error)}`, "error");
              return { kind: "stay" };
            }
          },
          "select-reset": ({ itemId }) => {
            const index = Number(itemId.replace(/^reset-/u, ""));
            const option = Number.isSafeInteger(index) ? resetAvailability?.options[index] : undefined;
            if (!option) return { kind: "rejected" };
            selectedReset = option;
            redemptionId = undefined;
            resetFailure = undefined;
            return { kind: "to", screen: "reset-confirm" };
          },
          "cancel-reset": () => ({ kind: "back" }),
          "consume-reset": async () => {
            if (!selectedReset || !resetAuthFingerprint || !resetModelIdentity) {
              return { kind: "rejected" };
            }
            try {
              redemptionId ??= createRedemptionId();
              const attemptId = redemptionId;
              const option = selectedReset;
              const expectedFingerprint = resetAuthFingerprint;
              const expectedModel = resetModelIdentity;
              const result = await runMenuOperation(
                ctx,
                "Resetting your usage…",
                controller.signal,
                async (signal) => {
                  const auth = await awaitWithDeadline(
                    resolveCodexResetAuth(ctx, undefined, credentialReader, credentialCandidates),
                    signal,
                    DEFAULT_TIMEOUT_MS,
                    "revalidating current Codex reset authentication",
                  );
                  if (modelIdentity(ctx.model) !== expectedModel || auth.fingerprint !== expectedFingerprint) {
                    throw new Error("The active Codex model or account changed; the reset was not used.");
                  }
                  const outcome = await consumeCodexResetCredit(auth, option, attemptId, signal, DEFAULT_TIMEOUT_MS);
                  const account = auth.headers["chatgpt-account-id"];
                  if (account) {
                    if (resetCodexCache(account)) unsharedCodexAccounts.delete(account);
                    else unsharedCodexAccounts.add(account);
                  }
                  invalidateAdapterState("openai-codex");
                  invalidateAdapterState("openai");
                  const model = ctx.model;
                  if (modelIdentity(model) !== expectedModel) return { outcome };
                  const refreshed = await queryCurrentState(ctx, model, true, signal);
                  const stable = await outcomeStillCurrent(ctx, model, menuGeneration, refreshed, signal);
                  return stable ? { outcome, refreshed, model } : { outcome };
                },
                false,
              );
              if (!result) return { kind: "close" };
              resetOutcome = result.outcome;
              resetFailure = undefined;
              if (result.refreshed && result.model) {
                stableCurrent = { outcome: result.refreshed, model: result.model };
                current = result.refreshed;
                visibleStates = [current.state];
                publishStableCurrent(ctx, stableCurrent);
              }
              return { kind: "to", screen: "reset-result" };
            } catch (error) {
              if (isAbortError(error) || isStaleExtensionContextError(error)) {
                return { kind: "close" };
              }
              resetFailure = `Couldn't reset usage: ${errorMessage(error)}. Try again with the same request.`;
              return { kind: "to", screen: "reset-error" };
            }
          },
          "back-to-usage": () => ({ kind: "to", screen: "main" }),
          "back-to-resets": () => {
            redemptionId = undefined;
            resetFailure = undefined;
            return { kind: "to", screen: "reset-picker" };
          },
          refresh: async () => {
            const refreshed = await queryStableCurrent(ctx, true, controller, "Refreshing current usage…");
            if (!refreshed) return { kind: "stay" };
            stableCurrent = refreshed;
            publishStableCurrent(ctx, refreshed);
            current = refreshed.outcome;
            visibleStates = [current.state];
            return { kind: "stay" };
          },
          another: async () => {
            const others = configuredAdapters(ctx).filter((adapter) => adapter.id !== ctx.model?.provider);
            if (others.length === 0) {
              ctx.ui.notify("No other supported provider has configured runtime auth.", "info");
              return { kind: "stay" };
            }
            return { kind: "to", screen: "providers" };
          },
          provider: async ({ itemId }) => {
            const adapter = configuredAdapters(ctx).find(
              (candidate) => candidate.id === itemId && candidate.id !== ctx.model?.provider,
            );
            if (!adapter) return { kind: "back" };
            let outcome = await runMenuOperation(
              ctx,
              `Checking ${providerDisplayName(ctx, adapter.id)} usage…`,
              controller.signal,
              (signal) => queryMenuAdapter(adapter, "configured", false, signal),
            );
            if (!outcome) return { kind: "back" };
            if (outcome.state.status === "selection-required") {
              if (!(await promptForTarget(outcome.state, outcome.fingerprint))) {
                return { kind: "back" };
              }
              outcome = await runMenuOperation(
                ctx,
                `Checking ${providerDisplayName(ctx, adapter.id)} usage…`,
                controller.signal,
                (signal) => queryStableAdapterState(ctx, adapter, "configured", true, signal),
              );
              if (!outcome) return { kind: "back" };
            }
            const revalidated = await revalidateCurrent();
            if (!revalidated) return { kind: "back" };
            if (usagePolicy(adapter.id)) {
              outcome = await runMenuOperation(
                ctx,
                `Revalidating ${adapter.displayName} usage…`,
                controller.signal,
                (signal) => queryStableAdapterState(ctx, adapter, "configured", false, signal),
              );
              if (!outcome) return { kind: "back" };
            } else if (adapter.id === "google-ai-ultra") {
              const queriedOutcome = outcome;
              const confirmed = await runMenuOperation(
                ctx,
                `Revalidating ${adapter.displayName} usage…`,
                controller.signal,
                (signal) => confirmForPublication(ctx, revalidated.model, menuGeneration, queriedOutcome, signal),
              );
              if (!confirmed || controller.signal.aborted || statusGeneration !== menuGeneration) {
                return { kind: "back" };
              }
              if (!confirmed.canPublish()) outcome = changedAccountOutcome(queriedOutcome);
            }
            showConfiguredProvider(revalidated, outcome);
            return { kind: "back" };
          },
          all: async () => {
            const currentProviderId = ctx.model?.provider;
            const queryCurrentSeparately = currentProviderId === "antigravity";
            const adapters = configuredAdapters(ctx).filter(
              (adapter) => !queryCurrentSeparately || adapter.id !== currentProviderId,
            );
            const settled = await runMenuOperation(
              ctx,
              "Checking configured provider usage…",
              controller.signal,
              (signal) =>
                runWithConcurrency(
                  adapters,
                  ALL_PROVIDER_CONCURRENCY,
                  (adapter, _index, workerSignal) =>
                    queryMenuAdapter(
                      adapter,
                      adapter.id === currentProviderId ? "current" : "configured",
                      true,
                      workerSignal,
                    ),
                  signal,
                ),
            );
            if (!settled) return { kind: "stay" };
            const queriedStates: ProviderUsageState[] = settled.map((result, index) => {
              if (result.status === "fulfilled") {
                return { ...result.value.state, displayState: "configured" };
              }
              const adapter = adapters[index] as UsageProviderAdapter;
              return {
                providerId: adapter.id,
                identityProviderId: adapter.id,
                providerName: providerDisplayName(ctx, adapter.id),
                displayState: "configured",
                status: "query-failed",
                message: errorMessage(result.reason),
              };
            });
            const revalidated = await revalidateCurrent(queryCurrentSeparately);
            if (!revalidated) return { kind: "stay" };
            const gatedAccounts = adapters
              .filter((adapter) => usagePolicy(adapter.id))
              .map((adapter) => ({
                adapter,
                providerId: adapter.id,
              }));
            const currentAdapter = resolveUsageAdapter(ctx, currentProviderId);
            if (
              currentProviderId &&
              currentAdapter &&
              usagePolicy(currentAdapter.id) &&
              !gatedAccounts.some(({ providerId }) => providerId === currentProviderId)
            ) {
              gatedAccounts.push({ adapter: currentAdapter, providerId: currentProviderId });
            }
            const gated =
              gatedAccounts.length === 0
                ? []
                : await runMenuOperation(ctx, "Revalidating subscription usage…", controller.signal, async (signal) => {
                    const entries = await Promise.all(
                      gatedAccounts.map(async ({ adapter, providerId }) => {
                        const read = async () => {
                          try {
                            return await queryStableAdapterState(
                              ctx,
                              adapter,
                              providerId === currentProviderId ? "current" : "configured",
                              false,
                              signal,
                              providerId,
                            );
                          } catch (error) {
                            if (
                              error instanceof UsageAliasRegistrationChangedError &&
                              !signal.aborted &&
                              statusGeneration === menuGeneration
                            ) {
                              return changedAccountOutcome(revalidated.outcome);
                            }
                            throw error;
                          }
                        };
                        return { read, outcome: await read() };
                      }),
                    );
                    return Promise.all(
                      entries.map(async ({ read, outcome }) => {
                        if (
                          currentAdapter &&
                          currentProviderId !== currentAdapter.id &&
                          outcome.state.providerId === currentAdapter.id &&
                          !(await outcomeStillCurrent(ctx, revalidated.model, menuGeneration, outcome, signal))
                        ) {
                          return read();
                        }
                        return outcome;
                      }),
                    );
                  });
            if (!gated || controller.signal.aborted || statusGeneration !== menuGeneration) return { kind: "stay" };
            const googleOutcome =
              revalidated.outcome.state.providerId === "google-ai-ultra"
                ? revalidated.outcome
                : settled.find(
                    (result): result is PromiseFulfilledResult<QueryOutcome> =>
                      result.status === "fulfilled" && result.value.state.providerId === "google-ai-ultra",
                  )?.value;
            const confirmed =
              gated.length === 0 && !googleOutcome
                ? []
                : await runMenuOperation(
                    ctx,
                    "Confirming subscription accounts…",
                    controller.signal,
                    async (signal) => {
                      const results = await Promise.all(
                        gated.map((outcome) =>
                          confirmForPublication(ctx, revalidated.model, menuGeneration, outcome, signal),
                        ),
                      );
                      if (googleOutcome) {
                        results.push(
                          await confirmForPublication(ctx, revalidated.model, menuGeneration, googleOutcome, signal),
                        );
                      }
                      return results;
                    },
                  );
            if (
              !confirmed ||
              controller.signal.aborted ||
              statusGeneration !== menuGeneration ||
              confirmed.some(({ outcome }) => !usagePolicyIsCurrent(outcome.usagePolicy))
            ) {
              return { kind: "stay" };
            }
            let rejectedAccountIdentity: ProviderIdentity | undefined;
            const publishable = new Map(
              confirmed.map(({ accountId, outcome, canPublish }) => {
                if (canPublish()) return [accountId, outcome] as const;
                if (accountId === currentProviderId) rejectedAccountIdentity = outcome.accountObservation?.identity;
                return [accountId, changedAccountOutcome(outcome)] as const;
              }),
            );
            const latestCurrent = currentProviderId === undefined ? undefined : publishable.get(currentProviderId);
            const previous = queryCurrentSeparately ? current : revalidated.outcome;
            const currentOutcome =
              latestCurrent ??
              (previous.usagePolicy || !reportStillCurrent(previous) ? changedAccountOutcome(previous) : previous);
            clearStaleAccountStatus(ctx, rejectedAccountIdentity);
            stableCurrent = { outcome: currentOutcome, model: revalidated.model };
            if (currentProviderId === "google-ai-ultra" && currentOutcome.state.status === "ready") {
              publishStableCurrent(ctx, stableCurrent);
            }
            current = stableCurrent.outcome;
            configuredGoogle = currentProviderId === "google-ai-ultra" ? undefined : publishable.get("google-ai-ultra");
            visibleStates = [
              current.state,
              ...queriedStates
                .filter((state) => usageStateIdentity(state) !== usageStateIdentity(current.state))
                .map((state) => publishable.get(usageStateIdentity(state))?.state ?? state),
            ];
            return { kind: "stay" };
          },
        },
      });
      await runMenu(ctx, menu, {
        getState: () => undefined,
        signal: controller.signal,
        isCurrent: () => statusGeneration === menuGeneration && !controller.signal.aborted,
      });
    } finally {
      controller.abort(new DOMException("Usage menu closed", "AbortError"));
      activeControllers.delete(controller);
      if (antigravityMenu?.generation === menuGeneration) antigravityMenu = undefined;
      if (menuGeneration === statusGeneration) {
        if (initialLoad && ctx.model?.provider === "antigravity") {
          clearStatusValue(ctx, ctx.model.provider);
        } else clearStaleAccountStatus(ctx);
        if (sessionActive && resume && statusRefreshTimer === resume.timer) {
          scheduleStatusRefresh(ctx, resume.model, resume.expiresAt);
        }
      }
    }
  };

  pi.registerCommand("usage", {
    description: "Show usage for the current runtime account",
    handler: async (args, ctx) => {
      usageApi?.observe(ctx);
      if (args.trim()) {
        ctx.ui.notify("/usage does not accept arguments; choose an action from its menu.", "warning");
        return;
      }
      try {
        await showMenu(ctx);
      } catch (error) {
        if (isStaleExtensionContextError(error) || isAbortError(error)) return;
        throw error;
      }
    },
  });
  pi.on("session_start", async (_event, ctx) => {
    activeContext = ctx;
    publishedAccount = undefined;
    failureBackoff.clear();
    latestQueries.clear();
    providerQueries.clear();
    presentationQueries.clear();
    providerIdentities.clear();
    activeCurrentIdentity = undefined;
    cache.clear();
    usageApi?.start(ctx);
    sessionGeneration += 1;
    statusGeneration += 1;
    clearStatusTimers();
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
    statusController = undefined;
    cancelPolicyQueries();
    sessionActive = true;
    const ownerGeneration = sessionGeneration;
    try {
      await fastRuntime.prepareSession(ctx);
      if (ownerGeneration !== sessionGeneration) return;
      usageApi?.ready(ctx);
    } catch (error) {
      if (isStaleExtensionContextError(error) || ownerGeneration !== sessionGeneration) return;
      throw error;
    }
  });
  pi.on("session_tree", (_event, ctx) => {
    activeContext = ctx;
    usageApi?.observe(ctx);
    startStatusRefresh(ctx, ctx.model, false);
  });
  pi.on("model_select", (event, ctx) => {
    activeContext = ctx;
    usageApi?.observe(ctx);
    historyController?.abort();
    cancelPolicyQueries();
    startStatusRefresh(ctx, event.model, false);
  });
  pi.on("turn_start", (_event, ctx) => {
    activeContext = ctx;
    usageApi?.observe(ctx);
    startStatusRefresh(ctx, ctx.model, false);
  });
  pi.on("session_shutdown", (_event, ctx) => {
    sessionActive = false;
    activeContext = undefined;
    sessionGeneration += 1;
    statusGeneration += 1;
    clearStatusTimers();
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
    statusController = undefined;
    cancelPolicyQueries();
    failureBackoff.clear();
    latestQueries.clear();
    providerQueries.clear();
    presentationQueries.clear();
    providerIdentities.clear();
    activeCurrentIdentity = undefined;
    cache.clear();
    usageApi?.stop(ctx);
    safeSetStatus(ctx, undefined);
  });

  fastRuntime = registerCodexFastMode(pi, settingsRuntime, (ctx) => startStatusRefresh(ctx, ctx.model, false), {
    registerSessionStart: false,
    credentialReader,
    candidateReader: credentialCandidates,
    timeoutMs: DEFAULT_TIMEOUT_MS,
  });
}
