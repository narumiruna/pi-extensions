import { type ExtensionContext, readStoredCredential } from "@earendil-works/pi-coding-agent";
import { resolveAnthropicUsageAuth } from "./anthropic-auth.js";
import { asObject } from "./as-object.js";
import { createUsageAuthGuard, type UsageAuthLifecycle } from "./auth-resolution-guard.js";
import { abortError, errorMessage, fingerprintResolvedAuth, redactUsageError, UsageRateLimitError } from "./core.js";
import { fallbackOAuthCredentialCandidates, type OAuthCredentialCandidateReader } from "./oauth-credential-source.js";
import { isBoundedProviderId } from "./provider-id.js";
import { type AnthropicUsagePayload, normalizeAnthropicUsagePayload } from "./providers/anthropic.js";
import { fetchAntigravityUsage } from "./providers/antigravity.js";
import { normalizeBasetenBillingUsagePayload } from "./providers/baseten.js";
import { normalizeCodexBackendPayload } from "./providers/codex.js";
import { commandCodeOrgId, normalizeCommandCodeUsagePayload } from "./providers/command-code.js";
import { normalizeDeepSeekBalancePayload } from "./providers/deepseek.js";
import { createFireworksAdapter } from "./providers/fireworks.js";
import { normalizeGitHubCopilotUsagePayload } from "./providers/github-copilot.js";
import { type GoogleAIUltraUsagePayload, normalizeGoogleAIUltraUsagePayload } from "./providers/google-ai-ultra.js";
import { normalizeKimiCodingUsagePayload } from "./providers/kimi-coding.js";
import { type MiniMaxProviderId, miniMaxUsageKind, normalizeMiniMaxUsagePayload } from "./providers/minimax.js";
import {
  type MistralBudgetPayload,
  type MistralSubscriptionPayload,
  normalizeMistralBillingPayload,
} from "./providers/mistral.js";
import { normalizeMoonshotBalancePayload } from "./providers/moonshot.js";
import {
  OPENAI_CHATGPT_ADAPTER,
  resolveOpenAIChatGPTAuth,
  UnsupportedOpenAIUsageAuthError,
} from "./providers/openai-chatgpt.js";
import { normalizeOpenCodeZenPayload } from "./providers/opencode-zen.js";
import { normalizeOpenRouterKeyPayload } from "./providers/openrouter.js";
import { normalizeVercelAIGatewayCreditsPayload } from "./providers/vercel-ai-gateway.js";
import { normalizeXaiBillingPayload } from "./providers/xai.js";
import { normalizeZaiQuotaPayload, normalizeZaiSubscriptionPayload } from "./providers/zai.js";
import { zaiResponseError } from "./providers/zai-errors.js";
import type {
  BasetenBillingUsagePayload,
  CodexBackendPayload,
  CommandCodeAccountPayload,
  CommandCodeCreditsPayload,
  CommandCodeSubscriptionPayload,
  CommandCodeUsageBundle,
  CommandCodeUsageSummaryPayload,
  DeepSeekBalancePayload,
  GitHubCopilotUsagePayload,
  KimiCodingUsagePayload,
  MiniMaxUsagePayload,
  MoonshotBalancePayload,
  OpenCodeZenPayload,
  OpenRouterKeyPayload,
  PiModel,
  ResolvedUsageAuth,
  UsageProviderAdapter,
  UsageQuerySettings,
  UsageReport,
  UsageRequestGuard,
  VercelAIGatewayCreditsPayload,
  XaiBillingPayload,
  XaiUserPayload,
  ZaiPlanInfo,
  ZaiQuotaPayload,
  ZaiSubscriptionPayload,
} from "./types.js";
import { resolveUsageTarget } from "./usage-targets.js";

const ANTHROPIC_USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const BASETEN_BILLING_USAGE_URL = "https://api.baseten.co/v1/billing/usage_summary";
const BASETEN_USAGE_WINDOW_DAYS = 30;
const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
const COMMAND_CODE_API_ORIGIN = "https://api.commandcode.ai";
const COMMAND_CODE_ACCOUNT_URL = `${COMMAND_CODE_API_ORIGIN}/alpha/whoami`;
const COMMAND_CODE_CREDITS_URL = `${COMMAND_CODE_API_ORIGIN}/alpha/billing/credits`;
const COMMAND_CODE_SUBSCRIPTIONS_URL = `${COMMAND_CODE_API_ORIGIN}/alpha/billing/subscriptions`;
const COMMAND_CODE_USAGE_SUMMARY_URL = `${COMMAND_CODE_API_ORIGIN}/alpha/usage/summary`;
const DEEPSEEK_BALANCE_URL = "https://api.deepseek.com/user/balance";
const GITHUB_COPILOT_USAGE_URL = "https://api.github.com/copilot_internal/user";
const GOOGLE_AI_ULTRA_API_ORIGIN = "https://generativelanguage.googleapis.com";
const GOOGLE_AI_ULTRA_USAGE_URL = `${GOOGLE_AI_ULTRA_API_ORIGIN}/v1alpha:getUsagePerUserQuota`;
const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
const VERCEL_AI_GATEWAY_CREDITS_URL = "https://ai-gateway.vercel.sh/v1/credits";
const OPENCODE_GO_USAGE_URL = "https://opencode.ai/zen/go/v1/usage";
const KIMI_CODING_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
const MINIMAX_API_ROOTS = Object.freeze({
  minimax: "https://api.minimax.io",
  "minimax-cn": "https://api.minimaxi.com",
});
const MOONSHOT_BALANCE_URLS = Object.freeze({
  moonshotai: "https://api.moonshot.ai/v1/users/me/balance",
  "moonshotai-cn": "https://api.moonshot.cn/v1/users/me/balance",
});
const SHARED_MOONSHOT_ENV_VAR = "MOONSHOT_API_KEY";
const MISTRAL_API_ORIGIN = "https://api.mistral.ai";
const MISTRAL_SUBSCRIPTION_URL = `${MISTRAL_API_ORIGIN}/v1/billing/subscription`;
const MISTRAL_BUDGET_URL = `${MISTRAL_API_ORIGIN}/v1/billing/budget`;
const MISTRAL_BUDGET_REVALIDATION_RESERVE_MS = 1_000;
const XAI_USER_URL = "https://cli-chat-proxy.grok.com/v1/user?include=subscription";
const XAI_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const XAI_CLIENT_HEADERS = Object.freeze({
  "X-XAI-Token-Auth": "xai-grok-cli",
  "x-grok-client-version": "1.0.10",
  "x-grok-client-mode": "interactive",
});
const MAX_SUCCESS_BODY_BYTES = 64 * 1024;
const MAX_ERROR_BODY_BYTES = 4 * 1024;
const METADATA_HEADERS = new Set(["dnt", "x-debug", "x-title"]);

const SAME_ORIGIN_ALIAS_POLICIES: ReadonlyMap<string, { origin: string; localOnly?: true }> = new Map([
  ["anthropic", { origin: new URL(ANTHROPIC_USAGE_URL).origin }],
  ["baseten", { origin: new URL(BASETEN_BILLING_USAGE_URL).origin }],
  ["openai", { origin: "https://api.openai.com", localOnly: true }],
  ["openai-codex", { origin: new URL(CODEX_USAGE_URL).origin }],
  ["command-code", { origin: COMMAND_CODE_API_ORIGIN }],
  ["deepseek", { origin: new URL(DEEPSEEK_BALANCE_URL).origin }],
  ["fireworks", { origin: "https://api.fireworks.ai" }],
  ["kimi-coding", { origin: new URL(KIMI_CODING_USAGE_URL).origin }],
  ["minimax", { origin: MINIMAX_API_ROOTS.minimax }],
  ["minimax-cn", { origin: MINIMAX_API_ROOTS["minimax-cn"] }],
  ["mistral", { origin: MISTRAL_API_ORIGIN }],
  ["moonshotai", { origin: new URL(MOONSHOT_BALANCE_URLS.moonshotai).origin }],
  ["moonshotai-cn", { origin: new URL(MOONSHOT_BALANCE_URLS["moonshotai-cn"]).origin }],
  ["opencode-go", { origin: new URL(OPENCODE_GO_USAGE_URL).origin }],
  ["openrouter", { origin: new URL(OPENROUTER_KEY_URL).origin }],
  ["vercel-ai-gateway", { origin: new URL(VERCEL_AI_GATEWAY_CREDITS_URL).origin }],
  ["zai", { origin: "https://api.z.ai" }],
  ["zai-coding-cn", { origin: "https://open.bigmodel.cn" }],
]);

export const AUTH_FINGERPRINT_SALT = Buffer.from("@narumitw/pi-usage");
const MIN_RATE_LIMIT_DELAY_MS = 30_000;
const DEFAULT_RATE_LIMIT_DELAY_MS = 5 * 60_000;

export const SUPPORTED_ADAPTERS: readonly UsageProviderAdapter[] = [
  {
    id: "anthropic",
    displayName: "Anthropic",
    semantics: { kind: "consumer-subscription", label: "Claude extra-usage spending limit" },
    invalidateCacheOnFailure: true,
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Claude usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      signal.throwIfAborted();
      const payload = await fetchProviderJson(
        ANTHROPIC_USAGE_URL,
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching Claude usage"),
        "Claude usage endpoint",
        { redirect: "error" },
      );
      await guard();
      signal.throwIfAborted();
      return normalizeAnthropicUsagePayload(payload as AnthropicUsagePayload, Date.now(), auth.claudeUsage);
    },
  },
  {
    id: "baseten",
    displayName: "Baseten",
    semantics: { kind: "api-key", label: "Organization Model APIs spend" },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Baseten billing usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      const windowAt = Date.now();
      const payload = (await fetchProviderJson(
        basetenBillingUsageUrl(windowAt),
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching Baseten billing usage"),
        "Baseten billing usage endpoint",
        { redirect: "error" },
      )) as BasetenBillingUsagePayload;
      await guard();
      return normalizeBasetenBillingUsagePayload(payload, Date.now());
    },
  },
  OPENAI_CHATGPT_ADAPTER,
  {
    id: "openai-codex",
    displayName: "OpenAI Codex",
    semantics: {
      kind: "consumer-subscription",
      label: "ChatGPT subscription limits",
    },
    async query(auth, signal, timeoutMs) {
      const payload = await fetchProviderJson(CODEX_USAGE_URL, auth, signal, timeoutMs, "Codex usage endpoint");
      return normalizeCodexBackendPayload(payload as CodexBackendPayload, Date.now());
    },
  },
  {
    id: "deepseek",
    displayName: "DeepSeek",
    semantics: { kind: "api-key", label: "DeepSeek API balance" },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("DeepSeek API balance requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) throw new Error("Timed out while revalidating DeepSeek runtime auth.");
      const payload = await fetchProviderJson(
        DEEPSEEK_BALANCE_URL,
        auth,
        signal,
        remainingMs,
        "DeepSeek API balance endpoint",
        { redirect: "error" },
      );
      return normalizeDeepSeekBalancePayload(payload as DeepSeekBalancePayload, Date.now());
    },
  },
  {
    id: "github-copilot",
    displayName: "GitHub Copilot",
    semantics: {
      kind: "consumer-subscription",
      label: "GitHub Copilot account allowance",
    },
    async query(auth, signal, timeoutMs) {
      const payload = await fetchProviderJson(
        GITHUB_COPILOT_USAGE_URL,
        auth,
        signal,
        timeoutMs,
        "GitHub Copilot usage endpoint",
      );
      return normalizeGitHubCopilotUsagePayload(payload as GitHubCopilotUsagePayload, Date.now());
    },
  },
  {
    id: "google-ai-ultra",
    displayName: "Google AI Ultra",
    semantics: {
      kind: "consumer-subscription",
      label: "Google AI Ultra subscription quota",
    },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Google AI Ultra usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      signal.throwIfAborted();
      const payload = (await fetchProviderJson(
        GOOGLE_AI_ULTRA_USAGE_URL,
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching Google AI Ultra usage"),
        "Google AI Ultra usage endpoint",
        { redirect: "error" },
      )) as GoogleAIUltraUsagePayload;
      await guard();
      signal.throwIfAborted();
      return normalizeGoogleAIUltraUsagePayload(payload, Date.now());
    },
  },
  {
    id: "openrouter",
    displayName: "OpenRouter",
    semantics: { kind: "api-key", label: "API-key spend limits" },
    async query(auth, signal, timeoutMs) {
      const payload = await fetchProviderJson(OPENROUTER_KEY_URL, auth, signal, timeoutMs, "OpenRouter key endpoint");
      return normalizeOpenRouterKeyPayload(payload as OpenRouterKeyPayload, Date.now());
    },
  },
  {
    id: "vercel-ai-gateway",
    displayName: "Vercel AI Gateway",
    semantics: { kind: "api-key", label: "AI Gateway credits and lifetime spend" },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Vercel AI Gateway usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      const payload = (await fetchProviderJson(
        VERCEL_AI_GATEWAY_CREDITS_URL,
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching Vercel AI Gateway credits"),
        "Vercel AI Gateway credits endpoint",
        { redirect: "error" },
      )) as VercelAIGatewayCreditsPayload;
      await guard();
      return normalizeVercelAIGatewayCreditsPayload(payload, Date.now());
    },
  },
  {
    id: "command-code",
    displayName: "Command Code",
    semantics: { kind: "consumer-subscription", label: "Command Code plan credits and rolling limits" },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Command Code usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      const account = (await fetchProviderJson(
        COMMAND_CODE_ACCOUNT_URL,
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching the Command Code account"),
        "Command Code account endpoint",
        { redirect: "error" },
      )) as CommandCodeAccountPayload;
      await guard();
      const orgId = commandCodeOrgId(account);
      const [credits, subscription] = await Promise.all([
        fetchCommandCodeOptional(
          commandCodeUrl(COMMAND_CODE_CREDITS_URL, { orgId }),
          auth,
          signal,
          timeoutMs - (Date.now() - startedAt),
          "Command Code credits endpoint",
        ),
        fetchCommandCodeOptional(
          commandCodeUrl(COMMAND_CODE_SUBSCRIPTIONS_URL, { orgId }),
          auth,
          signal,
          timeoutMs - (Date.now() - startedAt),
          "Command Code plan endpoint",
        ),
      ]);
      await guard();
      const usage = await fetchCommandCodeOptional(
        commandCodeUrl(COMMAND_CODE_USAGE_SUMMARY_URL, {
          orgId,
          since: commandCodeSubscriptionStart(subscription),
        }),
        auth,
        signal,
        timeoutMs - (Date.now() - startedAt),
        "Command Code usage summary endpoint",
      );
      await guard();
      if (signal.aborted) throw abortError();
      const bundle: CommandCodeUsageBundle = {
        account,
        ...(credits ? { credits: credits as CommandCodeCreditsPayload } : {}),
        ...(subscription ? { subscription: subscription as CommandCodeSubscriptionPayload } : {}),
        ...(usage ? { usage: usage as CommandCodeUsageSummaryPayload } : {}),
      };
      return normalizeCommandCodeUsagePayload(bundle, Date.now());
    },
  },
  createFireworksAdapter(fetchProviderJson),
  {
    id: "opencode-go",
    displayName: "OpenCode Go",
    semantics: { kind: "consumer-subscription", label: "OpenCode Zen plan usage" },
    async query(auth, signal, timeoutMs) {
      const payload = await fetchProviderJson(
        OPENCODE_GO_USAGE_URL,
        auth,
        signal,
        timeoutMs,
        "OpenCode Zen usage endpoint",
      );
      return normalizeOpenCodeZenPayload(payload as OpenCodeZenPayload, Date.now());
    },
  },
  {
    id: "kimi-coding",
    displayName: "Kimi For Coding",
    semantics: { kind: "consumer-subscription", label: "Kimi Coding Plan usage" },
    async query(auth, signal, timeoutMs) {
      const payload = await fetchProviderJson(
        KIMI_CODING_USAGE_URL,
        auth,
        signal,
        timeoutMs,
        "Kimi Coding usage endpoint",
        { redirect: "error" },
      );
      return normalizeKimiCodingUsagePayload(payload as KimiCodingUsagePayload, Date.now());
    },
  },
  {
    id: "minimax",
    displayName: "MiniMax",
    semantics: { kind: "consumer-subscription", label: "MiniMax usage" },
    async query(auth, signal, timeoutMs, guard) {
      return queryMiniMaxUsage("minimax", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "minimax-cn",
    displayName: "MiniMax CN",
    semantics: { kind: "consumer-subscription", label: "MiniMax usage" },
    async query(auth, signal, timeoutMs, guard) {
      return queryMiniMaxUsage("minimax-cn", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "moonshotai",
    displayName: "Moonshot AI",
    semantics: { kind: "api-key", label: "Moonshot API account balance" },
    async query(auth, signal, timeoutMs, guard) {
      return queryMoonshotBalance("moonshotai", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "moonshotai-cn",
    displayName: "Moonshot AI CN",
    semantics: { kind: "api-key", label: "Moonshot API account balance" },
    async query(auth, signal, timeoutMs, guard) {
      return queryMoonshotBalance("moonshotai-cn", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "zai",
    displayName: "Z.AI",
    invalidateCacheOnFailure: true,
    semantics: { kind: "consumer-subscription", label: "GLM Coding Plan usage" },
    async query(auth, signal, timeoutMs, guard) {
      return queryZaiUsage("zai", "Z.AI", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "zai-coding-cn",
    displayName: "Z.AI Coding CN",
    invalidateCacheOnFailure: true,
    semantics: { kind: "consumer-subscription", label: "GLM Coding Plan usage" },
    async query(auth, signal, timeoutMs, guard) {
      return queryZaiUsage("zai-coding-cn", "Z.AI Coding CN", auth, signal, timeoutMs, guard);
    },
  },
  {
    id: "mistral",
    displayName: "Mistral",
    semantics: { kind: "api-key", label: "Mistral monthly allowance" },
    async query(auth, signal, timeoutMs, guard) {
      if (!guard) throw new Error("Mistral usage requires request-boundary revalidation.");
      const startedAt = Date.now();
      await guard();
      const subscription = (await fetchProviderJson(
        MISTRAL_SUBSCRIPTION_URL,
        auth,
        signal,
        remainingTimeout(timeoutMs, startedAt, "fetching the Mistral subscription"),
        "Mistral billing subscription endpoint",
        { redirect: "error" },
      )) as MistralSubscriptionPayload;
      await guard();
      const budgetRemainingMs = timeoutMs - (Date.now() - startedAt);
      const budget =
        budgetRemainingMs > MISTRAL_BUDGET_REVALIDATION_RESERVE_MS
          ? await fetchMistralBudgetOptional(
              MISTRAL_BUDGET_URL,
              auth,
              signal,
              budgetRemainingMs - MISTRAL_BUDGET_REVALIDATION_RESERVE_MS,
            )
          : undefined;
      await guard();
      if (signal.aborted) throw abortError();
      return normalizeMistralBillingPayload(subscription, budget as MistralBudgetPayload | undefined, Date.now());
    },
  },
  {
    id: "antigravity",
    displayName: "Antigravity",
    invalidateCacheOnFailure: true,
    semantics: { kind: "consumer-subscription", label: "Antigravity 5h and weekly quota" },
    async query(_auth, signal, timeoutMs, guard) {
      await guard?.();
      const report = await fetchAntigravityUsage(signal, timeoutMs);
      await guard?.();
      return report;
    },
  },
];

export const XAI_ADAPTER: UsageProviderAdapter = {
  id: "xai",
  displayName: "xAI",
  semantics: {
    kind: "consumer-subscription",
    label: "xAI consumer subscription usage",
  },
  publishesStatusline: false,
  async query(auth, signal, timeoutMs, guard) {
    if (!guard) throw new Error("xAI usage requires request-boundary revalidation.");
    const startedAt = Date.now();
    const clientAuth = {
      ...auth,
      headers: { ...auth.headers, ...XAI_CLIENT_HEADERS },
    };
    await guard();
    const userPayload = (await fetchProviderJson(
      XAI_USER_URL,
      clientAuth,
      signal,
      remainingTimeout(timeoutMs, startedAt),
      "xAI consumer identity endpoint",
      { redirect: "error", userAgent: false },
    )) as XaiUserPayload;
    await guard();
    const userId = validatedXaiUserId(userPayload.userId);
    const billingAuth = {
      ...clientAuth,
      headers: { ...clientAuth.headers, "x-userid": userId },
      secrets: [...clientAuth.secrets, userId],
    };
    await guard();
    const billingPayload = (await fetchProviderJson(
      XAI_BILLING_URL,
      billingAuth,
      signal,
      remainingTimeout(timeoutMs, startedAt),
      "xAI consumer billing endpoint",
      { redirect: "error", userAgent: false },
    )) as XaiBillingPayload;
    await guard();
    return normalizeXaiBillingPayload(billingPayload, userPayload.subscriptionTier, Date.now());
  },
};

export function usageAdapters(): readonly UsageProviderAdapter[] {
  return [...SUPPORTED_ADAPTERS, XAI_ADAPTER];
}

export function adapterForProvider(providerId: string | undefined): UsageProviderAdapter | undefined {
  return usageAdapters().find((adapter) => adapter.id === providerId);
}

export function resolveUsageAdapter(
  ctx: ExtensionContext,
  providerId: string | undefined,
): UsageProviderAdapter | undefined {
  const adapter = adapterForProvider(providerId);
  if (adapter || !isBoundedProviderId(providerId)) return adapter;
  const model = ctx.model;
  if (model?.provider !== providerId) return undefined;
  const origin = aliasModelOrigin(model);
  if (!origin) return undefined;
  const alias = usageAdapters().find((candidate) => allowsAliasOrigin(candidate.id, origin));
  if (!alias) return undefined;
  const registry = ctx.modelRegistry as unknown as UsageAuthRegistry;
  return httpsOrigin(registry.getProvider?.(providerId)?.baseUrl) === origin ? alias : undefined;
}

export function snapshotAliasRegistration(ctx: ExtensionContext, providerId: string) {
  const readBaseUrl = () => ctx.modelRegistry.getProvider?.(providerId)?.baseUrl;
  const baseUrl = readBaseUrl();
  const origin = providerId === "antigravity" ? httpsOrigin(baseUrl) : undefined;
  const matches = (model: PiModel | undefined) => model?.provider === providerId && aliasModelOrigin(model) === origin;
  const hasCollision =
    origin && usageAdapters().some((candidate) => allowsAliasOrigin(candidate.id, origin))
      ? () =>
          matches(ctx.model) ||
          ctx.modelRegistry.getAvailable().some(matches) ||
          ctx.modelRegistry.getAll().some(matches)
      : undefined;
  const conflict = hasCollision?.();
  return { baseUrl, conflict, isCurrent: () => readBaseUrl() === baseUrl && hasCollision?.() === conflict };
}

export class UsageAliasRegistrationChangedError extends Error {
  override readonly name = "AbortError";
}

export function isStaleExtensionContextError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.includes("This extension ctx is stale after session replacement or reload")
  );
}

export async function resolveUsageAuth(
  ctx: ExtensionContext,
  adapter: UsageProviderAdapter,
  salt: Uint8Array = AUTH_FINGERPRINT_SALT,
  credentialReader: StoredCredentialReader = readStoredCredential,
  candidateReader?: OAuthCredentialCandidateReader,
  /** @deprecated This historical companion argument is ignored; use options instead. */
  _openaiCompanionUsage?: boolean,
  options: UsageAuthLifecycle & { openaiUseCodexUsage?: boolean; providerId?: string } = {},
): Promise<ResolvedUsageAuth | undefined> {
  let checkAliasSelection: (() => void) | undefined;
  const guard = createUsageAuthGuard({
    signal: options.signal,
    checkCurrent: () => {
      options.checkCurrent?.();
      checkAliasSelection?.();
    },
  });
  guard.check();
  const pid = options.providerId ?? adapter.id;
  const currentSelection = ctx.model;
  const selectedModel = currentSelection?.provider === pid ? currentSelection : undefined;
  if (adapter.id === "antigravity") {
    const model = selectedModel ?? candidateModels(ctx, pid)[0];
    if (!model) return undefined;
    if (snapshotAliasRegistration(ctx, pid).conflict) {
      throw new Error("Rename the antigravity alias and reselect its model. This ID now uses the agy CLI login.");
    }
    const fingerprint = fingerprintResolvedAuth({ source: "agy-cli" }, salt);
    return {
      headers: {},
      fingerprint,
      secrets: [],
      model,
      source: "agy-cli",
    };
  }
  const registry = ctx.modelRegistry as unknown as UsageAuthRegistry;
  const isAlias = pid !== adapter.id;
  const aliasModel = isAlias && isBoundedProviderId(pid) && !adapterForProvider(pid) ? selectedModel : undefined;
  const aliasOrigin = aliasModel ? aliasModelOrigin(aliasModel) : undefined;
  const aliasRegistration = aliasOrigin ? snapshotAliasRegistration(ctx, pid) : undefined;
  const aliasBaseUrl = aliasRegistration?.baseUrl;
  if (isAlias) {
    if (
      !aliasModel ||
      !aliasOrigin ||
      !aliasRegistration ||
      !allowsAliasOrigin(adapter.id, aliasOrigin) ||
      httpsOrigin(aliasBaseUrl) !== aliasOrigin
    ) {
      throw new Error(
        `${adapter.displayName} usage requires a verified official credential destination origin for the selected alias.`,
      );
    }
    const { id, api, baseUrl } = aliasModel;
    checkAliasSelection = () => {
      const currentModel = ctx.model;
      if (currentModel?.provider === pid && currentModel.id === id && !aliasRegistration.isCurrent()) {
        throw new UsageAliasRegistrationChangedError("Usage alias registration changed.");
      }
      if (
        currentModel !== aliasModel ||
        aliasModel.provider !== pid ||
        aliasModel.id !== id ||
        aliasModel.api !== api ||
        aliasModel.baseUrl !== baseUrl
      ) {
        throw abortError();
      }
    };
  }
  const virtualModel =
    (adapter.id === "zai" || adapter.id === "zai-coding-cn") &&
    selectedModel?.api === "pi-virtual" &&
    selectedModel.baseUrl === ""
      ? selectedModel
      : undefined;
  const checkVirtualSelection = () => {
    if (
      virtualModel &&
      (ctx.model !== virtualModel ||
        ctx.modelRegistry.find(adapter.id, virtualModel.id) !== virtualModel ||
        virtualModel.api !== "pi-virtual" ||
        virtualModel.baseUrl !== "")
    ) {
      throw abortError();
    }
  };
  checkVirtualSelection();
  if (selectedModel && !virtualModel && !hasOfficialOrigin(selectedModel, adapter.id)) {
    throw new Error(
      `${adapter.displayName} usage cannot send a custom provider base URL credential to the official usage endpoint.`,
    );
  }

  let model = isAlias
    ? selectedModel
    : (virtualModel ?? candidateModels(ctx, pid).find((candidate) => hasOfficialOrigin(candidate, adapter.id)));
  if (!model) return undefined;
  if (candidateReader?.waitUntilReady && !(await guard.wait(() => candidateReader.waitUntilReady?.(ctx, pid)))) {
    throw new Error(`${adapter.displayName} OAuth credential readiness failed closed.`);
  }
  checkVirtualSelection();
  const provider = isAlias ? undefined : registry.getProvider?.(pid);
  const providerBaseUrl = isAlias ? aliasBaseUrl : provider?.baseUrl;
  if (virtualModel) {
    if (!providerBaseUrl || !hasOfficialUrlOrigin(providerBaseUrl, adapter.id)) {
      throw new Error(`${adapter.displayName} virtual-model usage requires a verified official provider origin.`);
    }
    model = { ...virtualModel, baseUrl: providerBaseUrl };
  }
  if (provider?.baseUrl && !hasOfficialUrlOrigin(provider.baseUrl, adapter.id)) {
    throw new Error(
      `${adapter.displayName} usage cannot send an overridden provider credential to the official usage endpoint.`,
    );
  }
  const readRuntimeAuth = async <T>(operation: () => T | Promise<T>): Promise<T> => {
    try {
      return await guard.wait(operation);
    } catch (error) {
      guard.check();
      if (adapter.id !== "anthropic") throw error;
      throw Object.assign(
        new Error("Anthropic runtime authentication could not be resolved; retry /login anthropic."),
        {
          name: error instanceof Error && error.name === "TimeoutError" ? "TimeoutError" : "Error",
        },
      );
    }
  };
  let modelAuth: RequestAuth | undefined;
  const invalidResolvedOrigin = (baseUrl: string | undefined) =>
    aliasOrigin
      ? baseUrl !== undefined && httpsOrigin(baseUrl) !== aliasOrigin
      : Boolean(baseUrl && !hasOfficialUrlOrigin(baseUrl, adapter.id));
  const checkModelAuthOrigin = (auth: RequestAuth | undefined) => {
    if (invalidResolvedOrigin(auth?.baseUrl)) {
      throw new Error(
        `${adapter.displayName} usage cannot send model-resolved proxy credentials to the official usage endpoint.`,
      );
    }
  };
  const checkProviderAuthOrigin = (auth: RequestAuth | undefined) => {
    if (invalidResolvedOrigin(auth?.baseUrl)) {
      throw new Error(
        `${adapter.displayName} usage cannot send a proxy-resolved credential to the official usage endpoint.`,
      );
    }
  };
  const currentModel = isAlias ? selectedModel : !virtualModel && ctx.model?.provider === pid ? ctx.model : undefined;
  const resolveCurrentModelAuth = async (): Promise<RequestAuth | undefined> => {
    if (!currentModel || typeof registry.getApiKeyAndHeaders !== "function") return undefined;
    const result = await readRuntimeAuth(() => registry.getApiKeyAndHeaders?.(currentModel));
    if (!result) return undefined;
    if (!result.ok)
      throw new Error(
        adapter.id === "anthropic"
          ? "Anthropic model authentication could not be resolved."
          : redactUsageError(result.error),
      );
    if (isAlias) checkModelAuthOrigin(result);
    return adapter.id === "openai" || adapter.id === "anthropic" || authorizationFrom(result) ? result : undefined;
  };
  const resolveSelectedAuthLast =
    isAlias || ["anthropic", "deepseek", "google-ai-ultra", "minimax", "minimax-cn", "openai"].includes(adapter.id);
  if (!virtualModel && !resolveSelectedAuthLast) modelAuth = await guard.wait(resolveCurrentModelAuth);
  if (typeof registry.getProviderAuth !== "function") {
    throw new Error("pi-usage requires Pi 0.81.0 or newer to validate resolved provider auth.");
  }
  if (!moonshotProviderAuthIsAllowed(ctx, pid)) return undefined;
  const providerResult = await readRuntimeAuth(() => registry.getProviderAuth?.(pid));
  checkVirtualSelection();
  if (virtualModel && (registry.getProvider?.(pid) !== provider || provider?.baseUrl !== providerBaseUrl)) {
    throw abortError();
  }
  if (!moonshotProviderAuthIsAllowed(ctx, pid)) return undefined;
  checkProviderAuthOrigin(providerResult?.auth);
  if (virtualModel && providerResult?.auth.baseUrl) model = { ...model, baseUrl: providerResult.auth.baseUrl };
  if (resolveSelectedAuthLast) modelAuth = await guard.wait(resolveCurrentModelAuth);
  checkModelAuthOrigin(modelAuth);
  const auth = modelAuth ?? providerResult?.auth;
  if (!auth) return undefined;
  const finalize = (resolved: ResolvedUsageAuth): ResolvedUsageAuth => {
    const aliasPolicy = aliasRegistration && SAME_ORIGIN_ALIAS_POLICIES.get(adapter.id);
    const preservedAuth = { ...(providerResult?.auth ?? auth) };
    const env = providerResult?.env ?? modelAuth?.env;
    const source = providerResult?.source;
    const effectiveBaseUrl = virtualModel
      ? model.baseUrl
      : (modelAuth?.baseUrl ??
        providerResult?.auth.baseUrl ??
        (isAlias ? aliasBaseUrl : provider?.baseUrl) ??
        model.baseUrl);
    const requestAuthorization = headerValue(resolved.headers, "Authorization")?.trim();
    const credentials = new Set(
      [
        ...resolved.secrets,
        requestAuthorization,
        bearerToken(requestAuthorization),
        preservedAuth.apiKey,
        modelAuth?.apiKey,
        ...Object.values(env ?? {}),
      ].filter((value): value is string => typeof value === "string" && value.length > 0),
    );
    const redactions = new Set(credentials);
    for (const headers of [preservedAuth.headers, modelAuth?.headers]) {
      for (const [name, value] of Object.entries(headers ?? {})) {
        if (!value) continue;
        redactions.add(value);
        if (!METADATA_HEADERS.has(name.toLowerCase())) credentials.add(value);
      }
    }
    const finalized = {
      ...resolved,
      ...(aliasRegistration
        ? {
            sameOriginAlias: {
              destinationOrigin: aliasPolicy?.localOnly ? undefined : aliasPolicy?.origin,
              checkCurrent: guard.check,
              registrationIsCurrent: aliasRegistration.isCurrent,
            },
          }
        : {}),
      auth: preservedAuth,
      ...(env ? { env: { ...env } } : {}),
      ...(source ? { source } : {}),
      effectiveBaseUrl,
      secrets: [...redactions],
      cacheSecrets: [...credentials],
      fingerprint: fingerprintResolvedAuth(
        {
          apiKey: resolved.apiKey,
          headers: resolved.headers,
          baseUrl: effectiveBaseUrl,
          env,
          source,
          providerAuth: preservedAuth,
        },
        salt,
      ),
    };
    if (aliasOrigin) {
      checkProviderAuthOrigin(providerResult?.auth);
      checkModelAuthOrigin(modelAuth);
      guard.check();
    }
    return finalized;
  };
  if (adapter.id === "anthropic") {
    if (!providerResult) return undefined;
    const offered = await guard.wait(() =>
      candidateReader ? candidateReader(ctx, pid) : fallbackOAuthCredentialCandidates(pid, credentialReader),
    );
    if (!offered.ok) throw new Error("Anthropic OAuth credential discovery failed closed.");
    return finalize(
      resolveAnthropicUsageAuth(auth, providerResult.auth, model, offered.candidates, currentModel?.headers),
    );
  }
  if (adapter.id === "openai") {
    if (!providerResult) return undefined;
    if (providerResult.source !== "OAuth") throw new UnsupportedOpenAIUsageAuthError();
    const offered = await guard.wait(() =>
      candidateReader ? candidateReader(ctx, pid) : fallbackOAuthCredentialCandidates(pid, credentialReader),
    );
    if (!offered.ok) throw new Error("OpenAI OAuth credential discovery failed closed.");
    const native = finalize(
      resolveOpenAIChatGPTAuth(auth, providerResult.auth, providerResult.source, model, offered.candidates),
    );
    if (options.openaiUseCodexUsage !== true) return native;
    native.openaiUseCodexUsage = true;
    const { resolveOpenAICompanionAuth } = await guard.wait(() => import("./openai-companion-auth.js"));
    const resolved = await resolveOpenAICompanionAuth(ctx, native, salt, credentialReader, candidateReader, {
      signal: options.signal,
      checkCurrent: aliasOrigin ? guard.check : options.checkCurrent,
    });
    if (aliasOrigin) guard.check();
    return resolved;
  }
  if (adapter.id === "github-copilot") {
    const offered = await guard.wait(() =>
      candidateReader ? candidateReader(ctx, pid) : fallbackOAuthCredentialCandidates(pid, credentialReader),
    );
    if (!offered.ok) {
      throw new Error("GitHub Copilot OAuth credential discovery failed closed.");
    }
    return finalize(resolveGitHubCopilotUsageAuth(auth, model, salt, offered.candidates, offered.offeredCount === 0));
  }
  if (adapter.id === "xai") {
    const offered = await guard.wait(() =>
      candidateReader ? candidateReader(ctx, pid) : fallbackOAuthCredentialCandidates(pid, credentialReader),
    );
    if (!offered.ok) throw new Error("xAI OAuth credential discovery failed closed.");
    return finalize(resolveXaiUsageAuth(auth, model, salt, offered.candidates));
  }
  if (adapter.id === "google-ai-ultra") {
    if (providerResult?.source !== "OAuth") {
      throw new Error("Google AI Ultra usage requires OAuth Bearer authentication.");
    }
    const oauth = providerResult.auth;
    const resolvedAuthorization = authorizationFrom(oauth);
    const access = bearerToken(resolvedAuthorization);
    if (!access) throw new Error("Google AI Ultra usage requires OAuth Bearer authentication.");
    const authorization = `Bearer ${access}`;
    const headers = { Authorization: authorization };
    return finalize({
      apiKey: access,
      headers,
      fingerprint: "",
      secrets: [
        access,
        oauth.apiKey,
        headerValue(oauth.headers, "Authorization"),
        resolvedAuthorization,
        authorization,
      ].filter((value): value is string => Boolean(value)),
      model,
    });
  }
  if (adapter.id === "deepseek") {
    const resolvedAuthorization = authorizationFrom(auth);
    const access = bearerToken(resolvedAuthorization);
    if (!access) throw new Error("DeepSeek API balance requires Bearer authentication.");
    const authorization = `Bearer ${access}`;
    const headers = { Authorization: authorization };
    return finalize({
      apiKey: access,
      headers,
      fingerprint: "",
      secrets: [
        access,
        auth.apiKey,
        headerValue(auth.headers, "Authorization"),
        resolvedAuthorization,
        authorization,
      ].filter((value): value is string => Boolean(value)),
      model,
    });
  }
  const authorization = authorizationFrom(auth);
  if (!authorization) return undefined;
  const headers = { Authorization: authorization };
  const secrets = [
    auth.apiKey,
    headerValue(auth.headers, "Authorization"),
    authorization,
    bearerToken(authorization),
  ].filter((value): value is string => Boolean(value));
  return finalize({
    apiKey: auth.apiKey,
    headers,
    fingerprint: "",
    secrets,
    model,
  });
}

export async function queryProviderUsage(
  adapter: UsageProviderAdapter,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  guard?: UsageRequestGuard,
  targetOrSettings?: string | Readonly<UsageQuerySettings>,
): Promise<UsageReport> {
  const startedAt = Date.now();
  let targetId =
    typeof targetOrSettings === "string"
      ? targetOrSettings
      : adapter.id === "fireworks"
        ? targetOrSettings?.fireworksAccountId
        : undefined;
  let resolvedLegacyFireworksTarget = false;
  try {
    auth.sameOriginAlias?.checkCurrent();
    if (adapter.id === "fireworks" && typeof targetOrSettings !== "string" && adapter.targets && guard) {
      const target = await resolveUsageTarget(
        adapter,
        auth,
        targetId,
        signal,
        remainingTimeout(timeoutMs, startedAt, "resolving the Fireworks account"),
        guard,
      );
      if (target.kind === "selection-required") {
        throw new Error("Fireworks account selection is required.");
      }
      targetId = target.targetId;
      resolvedLegacyFireworksTarget = true;
    }
    const report = await adapter.query(
      auth,
      signal,
      resolvedLegacyFireworksTarget
        ? remainingTimeout(timeoutMs, startedAt, `querying ${adapter.displayName} usage`)
        : timeoutMs,
      guard,
      targetId,
    );
    auth.sameOriginAlias?.checkCurrent();
    return report;
  } catch (error) {
    if (
      isStaleExtensionContextError(error) ||
      isAbortError(error) ||
      (error instanceof Error && error.name === "UsageStaleContextError")
    )
      throw error;
    const message = redactUsageError(errorMessage(error), auth.secrets);
    throw error instanceof UsageRateLimitError ? new UsageRateLimitError(message, error.retryAt) : new Error(message);
  }
}

export function providerIsConfigured(ctx: ExtensionContext, providerId: string): boolean {
  if (providerId === "antigravity") return candidateModels(ctx, providerId).length > 0;
  try {
    const status = ctx.modelRegistry.getProviderAuthStatus(providerId);
    return status.configured && moonshotProviderAuthSourceIsAllowed(ctx, providerId, status.source, status.label);
  } catch {
    return !isMoonshotSiblingProvider(ctx, providerId) && candidateModels(ctx, providerId).length > 0;
  }
}

function moonshotProviderAuthIsAllowed(ctx: ExtensionContext, providerId: string): boolean {
  if (!isMoonshotSiblingProvider(ctx, providerId)) return true;
  try {
    const status = ctx.modelRegistry.getProviderAuthStatus(providerId);
    return moonshotProviderAuthSourceIsAllowed(ctx, providerId, status.source, status.label);
  } catch {
    return false;
  }
}

function moonshotProviderAuthSourceIsAllowed(
  ctx: ExtensionContext,
  providerId: string,
  source: string | undefined,
  label: string | undefined,
): boolean {
  if (!isMoonshotSiblingProvider(ctx, providerId)) return true;
  if (source === undefined) return false;
  if (source !== "environment") return true;
  return (
    label !== undefined &&
    !label
      .split(",")
      .map((name) => name.trim())
      .includes(SHARED_MOONSHOT_ENV_VAR)
  );
}

function isMoonshotSiblingProvider(ctx: ExtensionContext, providerId: string): boolean {
  return (providerId === "moonshotai" || providerId === "moonshotai-cn") && ctx.model?.provider !== providerId;
}

function candidateModels(ctx: ExtensionContext, providerId: string): PiModel[] {
  const candidates: PiModel[] = [];
  const seen = new Set<string>();
  const add = (model: PiModel | undefined) => {
    if (!model || model.provider !== providerId) return;
    const key = `${model.provider}/${model.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(model);
  };
  add(ctx.model);
  for (const model of ctx.modelRegistry.getAvailable()) add(model);
  for (const model of ctx.modelRegistry.getAll()) add(model);
  return candidates;
}

export function rateLimitRetryAt(retryAfter: string | null, now = Date.now()): number {
  const value = retryAfter?.trim() ?? "";
  const delayMs = /^\d+$/u.test(value) ? Number(value) * 1_000 : Date.parse(value) - now;
  return now + (delayMs > 0 ? Math.max(MIN_RATE_LIMIT_DELAY_MS, delayMs) : DEFAULT_RATE_LIMIT_DELAY_MS);
}

export async function fetchProviderJson(
  url: string,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  description: string,
  request: {
    method?: "GET" | "POST";
    body?: Record<string, unknown>;
    redirect?: RequestRedirect;
    userAgent?: boolean;
    maxSuccessBodyBytes?: number;
    responseError?: (status: number, text: string) => string | undefined;
  } = {},
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromCaller = () => controller.abort();
  if (signal.aborted) controller.abort();
  else signal.addEventListener("abort", abortFromCaller, { once: true });
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const headers = { ...auth.headers };
    if (request.userAgent !== false && !hasHeader(headers, "User-Agent")) {
      headers["User-Agent"] = "pi-usage";
    }
    if (request.body && !hasHeader(headers, "Content-Type")) {
      headers["Content-Type"] = "application/json";
    }
    const redirect = auth.sameOriginAlias ? "error" : request.redirect;
    if (auth.sameOriginAlias) {
      const { destinationOrigin, checkCurrent } = auth.sameOriginAlias;
      if (!destinationOrigin || httpsOrigin(url) !== destinationOrigin) {
        throw new Error("Usage request origin does not match the verified alias credential destination.");
      }
      checkCurrent();
    }
    const response = await fetch(url, {
      method: request.method ?? "GET",
      headers,
      ...(request.body ? { body: JSON.stringify(request.body) } : {}),
      ...(redirect ? { redirect } : {}),
      signal: controller.signal,
    });
    if (response.redirected) throw new Error(`${description} refused a redirected response.`);
    if (controller.signal.aborted) throw Object.assign(new Error("Usage query aborted."), { name: "AbortError" });
    const text = await readBoundedResponse(
      response,
      response.ok ? (request.maxSuccessBodyBytes ?? MAX_SUCCESS_BODY_BYTES) : MAX_ERROR_BODY_BYTES,
      !response.ok,
      description,
      controller.signal,
    );
    if (controller.signal.aborted) throw Object.assign(new Error("Usage query aborted."), { name: "AbortError" });
    const responseError = request.responseError?.(response.status, text);
    if (responseError || !response.ok) {
      const message =
        responseError ||
        `${description} returned ${response.status} ${response.statusText}: ${redactUsageError(text, auth.secrets)}`;
      if (response.status === 429) {
        const retryAt = rateLimitRetryAt(response.headers.get("retry-after"));
        auth.onRateLimit?.(retryAt);
        throw new UsageRateLimitError(message, retryAt);
      }
      throw new Error(message);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(`${description} returned invalid JSON: ${errorMessage(error)}`);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`${description} response was not an object.`);
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (timedOut) {
      throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s while fetching usage.`);
    }
    if (signal.aborted) throw Object.assign(new Error("Usage query aborted."), { name: "AbortError" });
    throw error;
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abortFromCaller);
  }
}

async function readBoundedResponse(
  response: Response,
  maxBytes: number,
  truncateOverflow: boolean,
  description: string,
  signal: AbortSignal,
): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  const abort = () => void reader.cancel().catch(() => undefined);
  if (signal.aborted) abort();
  else signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        total = maxBytes;
        truncated = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  if (truncated && !truncateOverflow) {
    throw new Error(`${description} response exceeded ${maxBytes} bytes.`);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const text = new TextDecoder().decode(body);
  return truncated ? `${text}…` : text;
}

type RequestAuth = {
  apiKey?: string;
  headers?: Record<string, string | null>;
  baseUrl?: string;
  env?: Record<string, string>;
};

type StoredCredentialReader = (providerId: string) => unknown;

type UsageAuthRegistry = {
  getProvider?(providerId: string): { baseUrl?: string } | undefined;
  getApiKeyAndHeaders?(model: PiModel): Promise<({ ok: true } & RequestAuth) | { ok: false; error: string }>;
  getProviderAuth?(providerId: string): Promise<
    | {
        auth: RequestAuth;
        env?: Record<string, string>;
        source?: string;
      }
    | undefined
  >;
};

function resolveXaiUsageAuth(
  auth: RequestAuth,
  model: PiModel,
  salt: Uint8Array,
  candidates: readonly unknown[],
): ResolvedUsageAuth {
  const resolvedAccess = bearerToken(headerValue(auth.headers, "Authorization")) ?? auth.apiKey;
  if (!resolvedAccess) throw new Error("xAI runtime authentication was incomplete.");
  let sawOAuth = false;
  let sawMatchingAccess = false;
  let sawIncompleteMatch = false;
  const matches: Array<{ access: string; refresh: string }> = [];
  for (const candidate of candidates) {
    try {
      const credential = asObject(candidate);
      if (credential?.type !== "oauth") continue;
      sawOAuth = true;
      if (credential.access !== resolvedAccess) continue;
      sawMatchingAccess = true;
      if (
        typeof credential.access !== "string" ||
        !credential.access ||
        typeof credential.refresh !== "string" ||
        !credential.refresh ||
        typeof credential.expires !== "number" ||
        !Number.isFinite(credential.expires)
      ) {
        sawIncompleteMatch = true;
        continue;
      }
      matches.push({ access: credential.access, refresh: credential.refresh });
    } catch {}
  }
  if (sawIncompleteMatch) throw new Error("The matching xAI OAuth credential was incomplete.");
  if (matches.length > 1) {
    throw new Error("Multiple OAuth credentials match the active xAI runtime account.");
  }
  const match = matches[0];
  if (!match) {
    if (!sawOAuth) {
      throw new Error(
        "xAI consumer usage requires the OAuth subscription account configured through Pi /login; XAI_API_KEY users can review API spend at console.x.ai.",
      );
    }
    if (sawMatchingAccess) throw new Error("The matching xAI OAuth credential was incomplete.");
    throw new Error("The active xAI runtime account does not match Pi's stored OAuth account.");
  }
  const authorization = `Bearer ${match.access}`;
  const headers = { Authorization: authorization };
  return {
    apiKey: match.access,
    headers,
    fingerprint: fingerprintResolvedAuth({ headers }, salt),
    secrets: [
      match.access,
      match.refresh,
      resolvedAccess,
      auth.apiKey,
      headerValue(auth.headers, "Authorization"),
      authorization,
    ].filter((value): value is string => Boolean(value)),
    model,
  };
}

function resolveGitHubCopilotUsageAuth(
  auth: RequestAuth,
  model: PiModel,
  salt: Uint8Array,
  candidates: readonly unknown[],
  standaloneFallback: boolean,
): ResolvedUsageAuth {
  const resolvedAccess = bearerToken(headerValue(auth.headers, "Authorization")) ?? auth.apiKey;
  if (!resolvedAccess) throw new Error("GitHub Copilot OAuth credentials were incomplete.");
  let sawOAuth = false;
  let sawMatchingAccess = false;
  let sawIncompleteMatch = false;
  let sawEnterpriseMatch = false;
  const matches = new Map<string, { refresh: string; storedAccess: string }>();
  for (const candidate of candidates) {
    try {
      const credential = asObject(candidate);
      if (credential?.type !== "oauth") continue;
      sawOAuth = true;
      const storedAccess = typeof credential.access === "string" && credential.access ? credential.access : undefined;
      if (storedAccess !== resolvedAccess) continue;
      sawMatchingAccess = true;
      const enterpriseUrl = credential.enterpriseUrl;
      if (typeof enterpriseUrl === "string" && enterpriseUrl && !isPublicGitHubDomain(enterpriseUrl)) {
        sawEnterpriseMatch = true;
        continue;
      }
      const refresh = typeof credential.refresh === "string" && credential.refresh ? credential.refresh : undefined;
      if (!refresh) {
        sawIncompleteMatch = true;
        continue;
      }
      matches.set(`${storedAccess.length}:${storedAccess}${refresh}`, { refresh, storedAccess });
    } catch {}
  }
  if (sawEnterpriseMatch) {
    throw new Error("GitHub Copilot usage does not yet support GitHub Enterprise accounts.");
  }
  if (sawIncompleteMatch) throw new Error("GitHub Copilot OAuth credentials were incomplete.");
  if (matches.size > 1) {
    throw new Error("Conflicting OAuth credentials match the active GitHub Copilot runtime account.");
  }
  const match = matches.values().next().value;
  if (!match) {
    if (!sawOAuth) {
      throw new Error(
        standaloneFallback
          ? "GitHub Copilot usage requires the OAuth account configured through Pi /login."
          : "GitHub Copilot usage requires an OAuth account configured through Pi /login or a compatible credential source.",
      );
    }
    if (sawMatchingAccess) throw new Error("GitHub Copilot OAuth credentials were incomplete.");
    throw new Error(
      standaloneFallback
        ? "The active GitHub Copilot runtime account does not match Pi's stored OAuth account."
        : "The active GitHub Copilot runtime account does not match any available OAuth account.",
    );
  }
  const { refresh, storedAccess } = match;
  const authorization = `Bearer ${refresh}`;
  const headers = {
    Authorization: authorization,
    "X-GitHub-Api-Version": "2025-05-01",
  };
  return {
    apiKey: refresh,
    headers,
    fingerprint: fingerprintResolvedAuth({ headers }, salt),
    secrets: [refresh, storedAccess, resolvedAccess, authorization],
    model,
  };
}

function authorizationFrom(auth: RequestAuth): string | undefined {
  return headerValue(auth.headers, "Authorization") ?? (auth.apiKey ? `Bearer ${auth.apiKey}` : undefined);
}

function bearerToken(authorization: string | undefined): string | undefined {
  const match = /^Bearer\s+(.+)$/iu.exec(authorization ?? "");
  return match?.[1];
}

function isPublicGitHubDomain(value: string): boolean {
  try {
    const url = new URL(value.includes("://") ? value : `https://${value}`);
    return url.hostname.toLowerCase() === "github.com";
  } catch {
    return false;
  }
}

function aliasModelOrigin(model: PiModel): string | undefined {
  return model.api === "pi-virtual" ? undefined : httpsOrigin(model.baseUrl);
}

function allowsAliasOrigin(adapterId: string, origin: string): boolean {
  return SAME_ORIGIN_ALIAS_POLICIES.get(adapterId)?.origin === origin && hasOfficialUrlOrigin(origin, adapterId);
}

function httpsOrigin(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

function hasOfficialOrigin(model: PiModel, providerId: string): boolean {
  return hasOfficialUrlOrigin(model.baseUrl, providerId);
}

function hasOfficialUrlOrigin(value: string, providerId: string): boolean {
  try {
    const url = new URL(value);
    if (providerId === "baseten") {
      return ["https://inference.baseten.co", "https://api.baseten.co"].includes(url.origin);
    }
    if (providerId === "anthropic") return url.origin === "https://api.anthropic.com";
    if (providerId === "openai") return url.origin === "https://api.openai.com";
    if (providerId === "openai-codex") return url.origin === "https://chatgpt.com";
    if (providerId === "command-code") return url.origin === COMMAND_CODE_API_ORIGIN;
    if (providerId === "deepseek") return url.origin === "https://api.deepseek.com";
    if (providerId === "fireworks") return url.origin === "https://api.fireworks.ai";
    if (providerId === "google-ai-ultra") return url.origin === GOOGLE_AI_ULTRA_API_ORIGIN;
    if (providerId === "openrouter") return url.origin === "https://openrouter.ai";
    if (providerId === "vercel-ai-gateway") return url.origin === "https://ai-gateway.vercel.sh";
    if (providerId === "opencode-go") return url.origin === "https://opencode.ai";
    if (providerId === "kimi-coding") return url.origin === "https://api.kimi.com";
    if (providerId === "minimax" || providerId === "minimax-cn") {
      return (
        url.origin === MINIMAX_API_ROOTS[providerId] ||
        (providerId === "minimax-cn" && url.origin === "https://api.minimax.cn")
      );
    }
    if (providerId === "mistral") return url.origin === MISTRAL_API_ORIGIN;
    if (providerId === "moonshotai") return url.origin === "https://api.moonshot.ai";
    if (providerId === "moonshotai-cn") return url.origin === "https://api.moonshot.cn";
    if (providerId === "xai") return url.origin === "https://api.x.ai";
    if (providerId === "zai") return url.origin === "https://api.z.ai";
    if (providerId === "zai-coding-cn") return url.origin === "https://open.bigmodel.cn";
    if (providerId === "github-copilot") {
      return url.protocol === "https:" && /^api\.[a-z0-9-]+\.githubcopilot\.com$/u.test(url.hostname);
    }
    return false;
  } catch {
    return false;
  }
}

function headerValue(headers: Record<string, string | null> | undefined, name: string): string | undefined {
  const entry = Object.entries(headers ?? {}).find(([candidate]) => candidate.toLowerCase() === name.toLowerCase());
  return entry?.[1] ?? undefined;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase());
}

function validatedXaiUserId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._~-]{1,128}$/u.test(value)) {
    throw new Error("xAI consumer identity returned an unsafe canonical user ID.");
  }
  return value;
}

function basetenBillingUsageUrl(windowAt: number): string {
  const url = new URL(BASETEN_BILLING_USAGE_URL);
  url.searchParams.set(
    "start_date",
    new Date(windowAt - BASETEN_USAGE_WINDOW_DAYS * 24 * 60 * 60 * 1_000).toISOString(),
  );
  url.searchParams.set("end_date", new Date(windowAt).toISOString());
  return url.toString();
}

async function queryMiniMaxUsage(
  providerId: MiniMaxProviderId,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  guard: UsageRequestGuard | undefined,
): Promise<UsageReport> {
  if (!guard) throw new Error("MiniMax usage requires request-boundary revalidation.");
  const apiKey = bearerToken(headerValue(auth.headers, "Authorization")) ?? auth.apiKey;
  if (!apiKey) throw new Error("MiniMax runtime API key was unavailable.");
  const kind = miniMaxUsageKind(apiKey);
  const path = kind === "account-balance" ? "/account/query_balance" : "/v1/token_plan/remains";
  const startedAt = Date.now();
  await guard();
  const payload = (await fetchProviderJson(
    `${MINIMAX_API_ROOTS[providerId]}${path}`,
    auth,
    signal,
    remainingTimeout(timeoutMs, startedAt, "fetching MiniMax usage"),
    "MiniMax usage endpoint",
    { redirect: "error" },
  )) as MiniMaxUsagePayload;
  await guard();
  return normalizeMiniMaxUsagePayload(providerId, kind, payload, Date.now());
}

async function queryMoonshotBalance(
  providerId: "moonshotai" | "moonshotai-cn",
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  guard: UsageRequestGuard | undefined,
): Promise<UsageReport> {
  if (!guard) throw new Error("Moonshot AI balance requires request-boundary revalidation.");
  const startedAt = Date.now();
  await guard();
  const payload = (await fetchProviderJson(
    MOONSHOT_BALANCE_URLS[providerId],
    auth,
    signal,
    remainingTimeout(timeoutMs, startedAt, "fetching Moonshot AI balance"),
    "Moonshot AI balance endpoint",
    { redirect: "error" },
  )) as MoonshotBalancePayload;
  await guard();
  return normalizeMoonshotBalancePayload(providerId, payload, Date.now());
}

function remainingTimeout(timeoutMs: number, startedAt: number, description = "fetching xAI consumer usage"): number {
  const remaining = timeoutMs - (Date.now() - startedAt);
  if (remaining <= 0) throw new Error(`Timed out while ${description}.`);
  return remaining;
}

function zaiOrigin(baseUrl: string | undefined): string {
  const base = baseUrl?.trim();
  if (!base) throw new Error("Z.AI model base URL is unavailable.");
  return new URL(base).origin;
}

function zaiMonitorUrl(baseUrl: string | undefined): string {
  return `${zaiOrigin(baseUrl)}/api/monitor/usage/quota/limit`;
}

function zaiMonitorAuth(auth: ResolvedUsageAuth): ResolvedUsageAuth {
  const authorization = headerValue(auth.headers, "Authorization");
  const token = authorization === undefined ? undefined : (bearerToken(authorization) ?? authorization);
  if (token === undefined || token === authorization) return auth;
  return { ...auth, headers: { ...auth.headers, Authorization: token } };
}

async function queryZaiUsage(
  providerId: "zai" | "zai-coding-cn",
  providerName: string,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  guard: UsageRequestGuard | undefined,
): Promise<UsageReport> {
  if (!guard) throw new Error("Z.AI usage requires request-boundary revalidation.");
  const startedAt = Date.now();
  await guard();
  const payload = (await fetchProviderJson(
    zaiMonitorUrl(auth.model.baseUrl),
    zaiMonitorAuth(auth),
    signal,
    remainingTimeout(timeoutMs, startedAt, `fetching ${providerName} quota`),
    `${providerName} quota endpoint`,
    { responseError: zaiResponseError },
  )) as ZaiQuotaPayload;
  await guard();
  const planTimeoutMs = timeoutMs - (Date.now() - startedAt);
  const plan = await fetchZaiPlan(providerName, auth, signal, planTimeoutMs);
  return normalizeZaiQuotaPayload(providerId, providerName, payload, Date.now(), plan);
}

async function fetchZaiPlan(
  providerName: string,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ZaiPlanInfo | undefined> {
  if (timeoutMs <= 0 || signal.aborted) return undefined;
  try {
    const payload = (await fetchProviderJson(
      `${zaiOrigin(auth.model.baseUrl)}/api/biz/subscription/list`,
      zaiMonitorAuth(auth),
      signal,
      timeoutMs,
      `${providerName} plan endpoint`,
      { responseError: zaiResponseError },
    )) as ZaiSubscriptionPayload;
    return normalizeZaiSubscriptionPayload(payload);
  } catch (error) {
    if (isAbortError(error)) throw error;
    return undefined;
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function fetchCommandCodeOptional(
  url: string,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
  description: string,
): Promise<Record<string, unknown> | undefined> {
  if (signal.aborted) throw abortError();
  if (timeoutMs <= 0) return undefined;
  try {
    const payload = await fetchProviderJson(url, auth, signal, timeoutMs, description, { redirect: "error" });
    if (signal.aborted) throw abortError();
    return payload;
  } catch (error) {
    if (signal.aborted) throw abortError();
    if (isAbortError(error) || isStaleExtensionContextError(error)) throw error;
    return undefined;
  }
}

async function fetchMistralBudgetOptional(
  url: string,
  auth: ResolvedUsageAuth,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Record<string, unknown> | undefined> {
  if (signal.aborted) throw abortError();
  if (timeoutMs <= 0) return undefined;
  try {
    const payload = await fetchProviderJson(url, auth, signal, timeoutMs, "Mistral billing budget endpoint", {
      redirect: "error",
    });
    if (signal.aborted) throw abortError();
    return payload;
  } catch (error) {
    if (signal.aborted) throw abortError();
    if (isAbortError(error) || isStaleExtensionContextError(error)) throw error;
    return undefined;
  }
}

function commandCodeUrl(base: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) query.set(key, value);
  }
  const search = query.toString();
  return search ? `${base}?${search}` : base;
}

function commandCodeSubscriptionStart(subscription: Record<string, unknown> | undefined): string | undefined {
  const data = subscription?.data;
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const value = (data as Record<string, unknown>).currentPeriodStart;
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
