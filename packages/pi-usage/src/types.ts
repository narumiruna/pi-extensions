import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export type PiModel = NonNullable<ExtensionContext["model"]>;
export type UsageModel = Pick<PiModel, "id" | "name" | "provider">;

export type UsageSemanticsKind = "consumer-subscription" | "api-key" | "project";
export type UsageUnit = "percent" | "usd" | "currency" | "count";
export type UsageDisplayState = "current" | "configured";

export interface UsageSemantics {
  kind: UsageSemanticsKind;
  label: string;
}

export interface UsageBucket {
  id: string;
  label: string;
  groupId?: string;
  groupLabel?: string;
  modelKeys?: string[];
  used?: number;
  remaining?: number;
  limit?: number;
  unit: UsageUnit;
  period?: string;
  windowMinutes?: number;
  resetsAt?: number;
}

export interface UsageMetric {
  id: string;
  label: string;
  value: number | string;
  unit?: UsageUnit;
  currency?: string;
}

export interface UsageReport {
  providerId: string;
  providerName: string;
  capturedAt: number;
  source: string;
  semantics: UsageSemantics;
  accountLabel?: string;
  buckets: UsageBucket[];
  metrics: UsageMetric[];
  notes?: string[];
}

export interface ResolvedUsageAuth {
  /** Native registration metadata stays local; only companion headers reach ChatGPT. */
  openaiClientId?: string;
  openaiCompanion?: { headers: Record<string, string> };
  openaiUseCodexUsage?: boolean;
  apiKey?: string;
  headers: Record<string, string>;
  fingerprint: string;
  secrets: string[];
  model: PiModel;
  auth?: {
    apiKey?: string;
    headers?: Record<string, string | null>;
    baseUrl?: string;
  };
  env?: Record<string, string>;
  source?: string;
  effectiveBaseUrl?: string;
}

export interface UsageQuerySettings {
  fireworksAccountId?: string;
}

export type UsageRequestGuard = () => Promise<void>;

export interface UsageProviderTarget {
  id: string;
  label: string;
  description?: string;
}

export interface UsageTargetResolver {
  singularLabel: string;
  pluralLabel: string;
  list(
    auth: ResolvedUsageAuth,
    signal: AbortSignal,
    timeoutMs: number,
    guard: UsageRequestGuard,
  ): Promise<readonly UsageProviderTarget[]>;
}

export interface UsageProviderAdapter {
  id: string;
  displayName: string;
  semantics: UsageSemantics;
  publishesStatusline?: boolean;
  /** Invalidate the matching ready report when the latest query fails; default preserves it. */
  invalidateCacheOnFailure?: boolean;
  targets?: UsageTargetResolver;
  query(
    auth: ResolvedUsageAuth,
    signal: AbortSignal,
    timeoutMs: number,
    guard?: UsageRequestGuard,
    targetId?: string,
  ): Promise<UsageReport>;
}

export type ProviderUsageState =
  | {
      providerId: string;
      /** Account identity the query resolved: a same-origin alias's provider id, else adapter.id. */
      identityProviderId?: string;
      providerName: string;
      displayState: UsageDisplayState;
      status: "ready";
      report: UsageReport;
    }
  | {
      providerId: string;
      /** Account identity the query resolved: a same-origin alias's provider id, else adapter.id. */
      identityProviderId?: string;
      providerName: string;
      displayState: UsageDisplayState;
      status: "selection-required";
      singularLabel: string;
      pluralLabel: string;
      choices: readonly UsageProviderTarget[];
    }
  | {
      providerId: string;
      /** Account identity the query resolved: a same-origin alias's provider id, else adapter.id. */
      identityProviderId?: string;
      providerName: string;
      displayState: UsageDisplayState;
      status: "unsupported" | "auth-unavailable" | "query-failed";
      message: string;
    };

export type BasetenBillingUsagePayload = {
  dedicated_usage?: unknown;
  model_apis_usage?: unknown;
  training_usage?: unknown;
};

export type DeepSeekBalancePayload = {
  is_available?: unknown;
  balance_infos?: unknown;
};

export type FireworksAccountsPayload = {
  accounts?: unknown;
  nextPageToken?: unknown;
};

export type FireworksBillingSummaryPayload = {
  lineItems?: unknown;
};

export type GitHubCopilotUsagePayload = {
  login?: unknown;
  copilot_plan?: unknown;
  access_type_sku?: unknown;
  limited_user_quotas?: unknown;
  limited_user_reset_date?: unknown;
  monthly_quotas?: unknown;
  quota_reset_date?: unknown;
  quota_reset_date_utc?: unknown;
  quota_snapshots?: unknown;
};

export type OpenRouterKeyPayload = {
  data?: unknown;
};

export type MiniMaxUsagePayload = {
  available_amount?: unknown;
  balance_alert_switch?: unknown;
  balance_alert_threshold?: unknown;
  base_resp?: unknown;
  cash_balance?: unknown;
  credit_balance?: unknown;
  model_remains?: unknown;
  owed_amount?: unknown;
  voucher_balance?: unknown;
};

export type MoonshotBalancePayload = {
  code?: unknown;
  data?: unknown;
  scode?: unknown;
  status?: unknown;
};

export type VercelAIGatewayCreditsPayload = {
  balance?: unknown;
  total_used?: unknown;
};

export type OpenCodeZenPayload = {
  usage?: unknown;
};

export type ZaiQuotaPayload = {
  error?: unknown;
  code?: unknown;
  success?: unknown;
  data?: unknown;
};

export type ZaiSubscriptionPayload = {
  error?: unknown;
  code?: unknown;
  success?: unknown;
  data?: unknown;
};

export interface ZaiPlanInfo {
  name: string;
  renewsAt?: string;
}

export type KimiCodingUsagePayload = {
  usage?: unknown;
  limits?: unknown;
  usages?: unknown;
  boosterWallet?: unknown;
  booster_wallet?: unknown;
};

export type XaiUserPayload = {
  userId?: unknown;
  subscriptionTier?: unknown;
};

export type XaiBillingPayload = {
  config?: unknown;
};

export type CodexBackendPayload = {
  plan_type?: unknown;
  rate_limit?: unknown;
  additional_rate_limits?: unknown;
  credits?: unknown;
  rate_limit_reset_credits?: unknown;
};

export type CommandCodeAccountPayload = {
  user?: unknown;
  org?: unknown;
};

export type CommandCodeCreditsPayload = {
  credits?: unknown;
  windowLimits?: unknown;
};

export type CommandCodeSubscriptionPayload = {
  data?: unknown;
};

export type CommandCodeUsageSummaryPayload = {
  totalCost?: unknown;
  totalCount?: unknown;
  totalTokens?: unknown;
  totalTokensIn?: unknown;
  totalTokensOut?: unknown;
};

export interface CommandCodeUsageBundle {
  account: CommandCodeAccountPayload;
  credits?: CommandCodeCreditsPayload;
  subscription?: CommandCodeSubscriptionPayload;
  usage?: CommandCodeUsageSummaryPayload;
}
