import { isDeepStrictEqual } from "node:util";
import { lazyStream, type ProviderHeaders } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { AccountStore, getOwnCredential, isBindingId, parseAccountName } from "./account-store.js";
import { verifyResolvedModelApiKeyAuth } from "./model-auth-verification.js";
import { createBuiltinProviderAdapters } from "./oauth.js";
import { RUNTIME_HEADER_AUTH_SELECTOR, RuntimeAuthCoordinator } from "./runtime-auth.js";

const failure = "The inherited Pi account is no longer available.";

type Request = {
  session: object;
  provider: string;
  model: string;
  binding: { version: 1; name: string; bindingId: string };
  signal: AbortSignal;
  offer(result: Promise<boolean>): void;
  confirm?(): void;
  refresh?(signal: AbortSignal): Promise<boolean>;
};

type Auth = { apiKey: string; headers: ProviderHeaders };

export default function childAuth(pi: ExtensionAPI): void {
  let owner: ExtensionContext | undefined;
  let child: ReturnType<typeof install> | undefined;
  pi.on("session_start", (_event, ctx) => {
    owner = ctx;
  });
  pi.events.on("accounts:child-activate:v1", (value) => {
    const request = value as Request;
    if (!owner || !request || owner.sessionManager !== request.session || typeof request.offer !== "function") return;
    try {
      child ??= install(pi, owner, request);
      request.offer(child.validate(request));
    } catch {
      request.offer(Promise.resolve(false));
    }
  });
  pi.on("turn_start", (_event, ctx) => {
    if (child && !child.matches(ctx)) ctx.abort();
  });
  pi.on("session_shutdown", async () => {
    owner = undefined;
    const previous = child;
    child = undefined;
    await previous?.dispose();
  });
}

function install(pi: ExtensionAPI, ctx: ExtensionContext, request: Request) {
  const { provider, model, binding, refresh } = request;
  const requestRefresh = refresh ?? (async () => false);
  const { name, bindingId } = binding;
  const parsed = parseAccountName(name);
  const registry = ctx.modelRegistry;
  const sessionId = ctx.sessionManager.getSessionId();
  const adapter = createBuiltinProviderAdapters().find((item) => item.id === provider);
  const base = registry.getProvider(provider);
  let api = adapter?.refreshModelCatalogAfterAuth ? undefined : registry.find(provider, model)?.api;
  if (
    !adapter ||
    !base ||
    (!api && !adapter.refreshModelCatalogAfterAuth) ||
    api === "pi-virtual" ||
    binding.version !== 1 ||
    !parsed.ok ||
    parsed.name !== name ||
    !isBindingId(bindingId) ||
    registry.getRegisteredProviderIds().includes(provider) ||
    registry.getProviderAuthStatus(provider).source === "runtime" ||
    pi.getCommands().some((cmd) => cmd.source === "extension" && cmd.name === "accounts")
  )
    throw new Error(failure);

  const coordinator = new RuntimeAuthCoordinator(pi, adapter);
  const store = new AccountStore();
  const lifetime = new AbortController();
  let verified: Auth | undefined;
  let identity: string | undefined;
  let guardConfig: ProviderConfig | undefined;
  let ownedConfig: ProviderConfig | undefined;
  const owns = () =>
    !lifetime.signal.aborted &&
    ctx.sessionManager.getSessionId() === sessionId &&
    ctx.modelRegistry === registry &&
    coordinator.ownsProviderConfig(ctx, guardConfig) &&
    registry.getRegisteredProviderConfig(provider) === ownedConfig &&
    (api ? ownedConfig?.streamSimple === guard : !registry.getRegisteredProviderIds().includes(provider));
  const matches = (live: ExtensionContext) =>
    owns() &&
    live.sessionManager === ctx.sessionManager &&
    live.model?.provider === provider &&
    live.model.id === model &&
    live.model.api === api;

  async function synchronize(signal: AbortSignal): Promise<Auth> {
    signal.throwIfAborted();
    if (!owns()) throw new Error(failure);
    if (verified && (await registry.getApiKeyForProvider(provider)) !== verified.apiKey) throw new Error(failure);
    if (!owns()) throw new Error(failure);
    const activationContext: ExtensionContext = api ? ctx : Object.create(ctx, { model: { value: undefined } });
    const result = await coordinator.ensureActive(
      activationContext,
      store,
      name,
      Date.now(),
      signal,
      bindingId,
      requestRefresh,
    );
    ownedConfig = registry.getRegisteredProviderConfig(provider);
    if (!owns() || result.status !== "active" || result.accountName !== name || !coordinator.isModelAvailable(model))
      throw new Error(failure);
    const nextIdentity = coordinator.getAppliedAuthIdentity(ctx, result);
    if (identity !== undefined && identity !== nextIdentity)
      await coordinator.provider.invalidateConnections?.(sessionId);
    identity = nextIdentity;
    coordinator.publishCredentialOffer(ctx, result, identity);
    const selected = registry.find(provider, model);
    if (!selected || selected.api === "pi-virtual" || !owns()) throw new Error(failure);
    if (!api) {
      api = selected.api;
      registerGuard();
    }
    if (selected.api !== api) throw new Error(failure);
    const resolved = await registry.getApiKeyAndHeaders(selected);
    if (!resolved.ok) throw new Error(failure);
    const auth = { ...resolved, headers: { ...resolved.headers } };
    const current = await store.readProviderAsync(coordinator.provider.id, signal);
    const credential = coordinator.verifiedCredential(ctx, name);
    signal.throwIfAborted();
    if (
      !owns() ||
      getOwnCredential(current.accounts, name)?.bindingId !== bindingId ||
      credential?.bindingId !== bindingId ||
      !auth.apiKey ||
      registry.getProviderAuthStatus(provider).source !== "runtime"
    )
      throw new Error(failure);
    const secret = credential.type === "api_key" ? credential.key : credential.access;
    if (credential.type === "oauth" && coordinator.provider.runtimeAuthMode === "authorization-header") {
      const authorization = Object.entries(auth.headers ?? {}).filter(([key]) => key.toLowerCase() === "authorization");
      if (
        auth.apiKey !== RUNTIME_HEADER_AUTH_SELECTOR ||
        authorization.length !== 1 ||
        authorization[0]?.[1] !== `Bearer ${secret}`
      )
        throw new Error(failure);
    } else verifyResolvedModelApiKeyAuth(coordinator.provider, selected.api, secret, auth);
    verified = { apiKey: auth.apiKey, headers: auth.headers };
    return verified;
  }

  const guard: NonNullable<ProviderConfig["streamSimple"]> = (target, context, options) =>
    lazyStream(
      target,
      async () => {
        try {
          if (
            !matches(ctx) ||
            target.provider !== provider ||
            target.id !== model ||
            target.api !== api ||
            !verified ||
            options?.apiKey !== verified.apiKey ||
            !isDeepStrictEqual({ ...options.headers }, verified.headers)
          )
            throw new Error(failure);
          const signal = options.signal ? AbortSignal.any([lifetime.signal, options.signal]) : lifetime.signal;
          const auth = await synchronize(signal);
          const current = registry.find(provider, model);
          if (!matches(ctx) || signal.aborted || current?.baseUrl !== target.baseUrl) throw new Error(failure);
          return base.streamSimple(target, context, { ...options, ...auth });
        } catch {
          lifetime.abort();
          throw new Error(failure);
        }
      },
      undefined,
      options?.signal,
    );

  function registerGuard() {
    registry.registerProvider(provider, { api, streamSimple: guard });
    guardConfig = registry.getRegisteredProviderConfig(provider);
    ownedConfig = guardConfig;
  }
  if (api) registerGuard();
  return {
    matches,
    async validate(next: Request) {
      try {
        if (
          next.provider !== provider ||
          next.model !== model ||
          next.binding.name !== name ||
          next.binding.bindingId !== bindingId ||
          next.binding.version !== 1 ||
          (verified && !matches(ctx))
        )
          return false;
        await synchronize(AbortSignal.any([lifetime.signal, next.signal]));
        if (!owns() || next.signal.aborted) return false;
        next.confirm?.();
        return true;
      } catch {
        lifetime.abort();
        return false;
      }
    },
    async dispose() {
      const removeGuard = coordinator.ownsProviderConfig(ctx, guardConfig);
      lifetime.abort();
      coordinator.invalidate(ctx);
      await coordinator.clear(ctx);
      if (removeGuard && registry.getRegisteredProviderConfig(provider)?.streamSimple === guard)
        registry.unregisterProvider(provider);
    },
  };
}
