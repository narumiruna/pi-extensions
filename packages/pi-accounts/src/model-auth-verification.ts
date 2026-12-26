import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AccountProviderAdapter } from "./oauth.js";

export class EffectiveAuthConflictError extends Error {}

/** Verify request-effective auth without rewriting provider or model configuration. */
export async function verifyModelApiKeyAuth(
  ctx: ExtensionContext,
  provider: AccountProviderAdapter,
  apiKey: string,
  signal: AbortSignal,
  availableModelIds?: readonly string[],
): Promise<void> {
  const allowed = availableModelIds ? new Set(availableModelIds) : undefined;
  const models = ctx.modelRegistry
    .getAll()
    .filter((model) => model.provider === provider.id && (!allowed || allowed.has(model.id)));
  for (const model of models) {
    signal.throwIfAborted();
    const resolved = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    signal.throwIfAborted();
    verifyResolvedModelApiKeyAuth(provider, model.api, apiKey, resolved);
  }
}

export function verifyResolvedModelApiKeyAuth(
  provider: AccountProviderAdapter,
  api: string,
  apiKey: string,
  resolved: Awaited<ReturnType<ExtensionContext["modelRegistry"]["getApiKeyAndHeaders"]>>,
): void {
  if (!resolved.ok || resolved.apiKey !== apiKey) {
    throw new EffectiveAuthConflictError(
      `Pi could not verify the runtime ${provider.displayName} model authentication.`,
    );
  }
  // Codex writes its generated Authorization last. The SDKs instead let configured headers
  // override generated auth; pi-messages spreads headers after its lowercase authorization.
  if (api === "openai-codex-responses") return;
  const openai = api === "openai-responses" || api === "openai-completions";
  const keyHeader = api === "anthropic-messages" ? "x-api-key" : openai ? "api-key" : undefined;
  const headers = new Map<string, { name: string; value: string | null }>();
  for (const [name, value] of Object.entries(resolved.headers ?? {})) {
    const normalized = name.toLowerCase();
    // SDK object keys are case-insensitive and last-wins. Anthropic and pi-messages drop
    // nulls before constructing requests; OpenAI retains them to unset generated headers.
    headers.delete(normalized);
    if (value !== null || openai) headers.set(normalized, { name, value });
  }
  for (const [header, { name, value }] of headers) {
    if (header !== "authorization" && header !== keyHeader) continue;
    const text = value?.trim();
    const matches =
      text !== undefined &&
      (header === "authorization"
        ? /^Bearer\s+/iu.test(text) && text.replace(/^Bearer\s+/iu, "") === apiKey
        : text === apiKey);
    // pi-messages passes a plain object to fetch: a differently cased key would coexist
    // with its generated lowercase header and be combined by the HTTP Headers parser.
    const duplicate = api === "pi-messages" && header === "authorization" && name !== header;
    if (!matches || duplicate) {
      throw new EffectiveAuthConflictError(
        `${provider.displayName} has a conflicting authentication header. Remove the configured authentication header or select default from /accounts.`,
      );
    }
  }
}
