export const root = "https://chatgpt.com/backend-api/wham/";
export const accountId = "workspace-fixture";
export const model = {
  id: "gpt-5.3-codex",
  name: "Codex",
  provider: "openai-codex",
  baseUrl: "https://chatgpt.com/backend-api/codex",
};

export function credential(user: string | null = "alice", serial = 1) {
  const claims = { chatgpt_account_id: accountId, chatgpt_user_id: user ?? undefined, chatgpt_plan_type: "pro" };
  return {
    type: "oauth" as const,
    access: `header.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": claims })).toString("base64url")}.${serial}`,
    refresh: `private-refresh-${serial}`,
    expires: Date.now() + 3600_000,
    accountId,
  };
}

export function registry(current: () => ReturnType<typeof credential>) {
  return {
    getAll: () => [model],
    getAvailable: () => [model],
    getProviderAuth: async () => ({ source: "OAuth", auth: { apiKey: current().access } }),
    getApiKeyAndHeaders: async () => ({ ok: true, apiKey: current().access }),
    getProviderAuthStatus: () => ({ configured: true }),
  };
}

export const accounts = (plan: string) => ({
  accounts: [
    { id: "other", plan_type: "enterprise" },
    { id: accountId, plan_type: plan },
  ],
});
export const quota = { rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 18_000 } } };
export const period = {
  id: "not-a-display-id",
  plan_type: "plus",
  window_minutes: 300,
  starts_at: "2026-09-02T10:00:00Z",
  ends_at: "2026-09-02T15:00:00Z",
  accounting_complete: false,
  used_basis_points: 12500,
  breakdowns: [{ dimension: "model", rows: [{ key: "Synthetic model", basis_points: 4250 }] }],
};
export const plan = { data_as_of: "2026-09-02T12:00:00Z", coverage_complete: false, periods: [period] };
