import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { waitForActivation } from "./account-activation.js";
import { type AccountStore, BindingRefreshRequired, type StoredCredential } from "./account-store.js";
import type { SessionSelectionOwner } from "./accounts.js";
import type { AccountsChildBindingReply, AccountsChildBindingRequest } from "./accounts-protocol.js";
import { verifyModelApiKeyAuth } from "./model-auth-verification.js";
import { type AccountProviderId, resolveProviderOAuth } from "./oauth.js";
import {
  type EnsureActiveProviderAuthResult,
  RUNTIME_HEADER_AUTH_SELECTOR,
  type RuntimeAuthCoordinator,
  refreshStoredCredential,
} from "./runtime-auth.js";

const blocked = Object.freeze({ status: "blocked" } as const);

export function createChildBinding(
  store: AccountStore,
  getOwner: (session: object) => SessionSelectionOwner | undefined,
  isOwnerCurrent: (owner: SessionSelectionOwner) => boolean,
  startupProvider: (
    providerId: AccountProviderId,
    ctx: ExtensionContext,
    owner: SessionSelectionOwner,
  ) => Promise<EnsureActiveProviderAuthResult>,
  resync: (
    providerId: AccountProviderId,
    owner: SessionSelectionOwner,
    bindingId: string,
  ) => Promise<EnsureActiveProviderAuthResult>,
): (request: AccountsChildBindingRequest) => Promise<AccountsChildBindingReply> {
  const backfills = new WeakMap<EnsureActiveProviderAuthResult, string>();
  const admissions = new WeakMap<RuntimeAuthCoordinator, Promise<AccountsChildBindingReply>>();
  return async (request) => {
    const { session, sessionId, provider, signal: requestSignal } = request;
    const owner = getOwner(session);
    if (!owner || owner.sessionId !== sessionId || requestSignal.aborted) return blocked;
    const providerId = provider as AccountProviderId;
    const ctx = owner.context;
    const registry = ctx.modelRegistry;
    const signal = AbortSignal.any([owner.signal, requestSignal]);
    const revision = owner.selectionRevisions.get(providerId);
    const activation = owner.activationRequests.get(providerId);
    const sameOwner = () =>
      !signal.aborted &&
      isOwnerCurrent(owner) &&
      ctx.sessionManager === session &&
      owner.sessionManager.getSessionId() === sessionId &&
      ctx.modelRegistry === registry &&
      owner.selectionRevisions.get(providerId) === revision &&
      owner.activationRequests.get(providerId) === activation;
    if (!sameOwner()) return blocked;
    const coordinator = owner.coordinators.get(providerId);
    if (!coordinator) return { status: "unmanaged" };

    const verify = async (retry: boolean): Promise<AccountsChildBindingReply> => {
      if (!sameOwner()) return blocked;
      const hasRuntimeKey = () => registry.getProviderAuthStatus(providerId).source === "runtime";
      const initial = owner.syncTasks.get(providerId);
      if (!initial && hasRuntimeKey()) return blocked;
      await waitForActivation(owner.ready, signal);
      if (!sameOwner() || owner.environmentError || (owner.error && !owner.environmentAccount)) return blocked;
      const name = owner.environmentAccount ?? owner.selections[providerId];
      const existing = owner.syncTasks.get(providerId);
      if (name === undefined || (initial && initial !== existing)) return blocked;
      if (!existing && (hasRuntimeKey() || (name !== null && !coordinator.ownsProviderConfig(ctx)))) return blocked;
      const pending = existing ?? startupProvider(providerId, ctx, owner);
      const task = owner.syncTasks.get(providerId);
      const result = await waitForActivation(pending, signal);
      if (!result || result.status === "error" || !sameOwner()) return blocked;
      if ((result.status === "inactive" ? null : result.accountName) !== name) return blocked;

      const config = registry.getRegisteredProviderConfig(providerId);
      const native = registry.getRegisteredNativeProvider(providerId);
      const current = (): boolean => {
        try {
          return (
            sameOwner() &&
            (owner.environmentAccount ?? owner.selections[providerId]) === name &&
            owner.syncTasks.get(providerId) === task &&
            owner.results.get(providerId) === result &&
            registry.getRegisteredProviderConfig(providerId) === config &&
            registry.getRegisteredNativeProvider(providerId) === native &&
            (name === null ? !hasRuntimeKey() : hasRuntimeKey() && coordinator.ownsProviderConfig(ctx))
          );
        } catch {
          return false;
        }
      };
      if (!current()) return blocked;
      if (name === null) return { status: "builtin", current };

      const credential = coordinator.verifiedCredential(ctx, name);
      if (!credential) return blocked;
      const matches = () => waitForActivation(matchesRuntimeAuth(ctx, coordinator, credential, signal), signal);
      if (!(await matches()) || !current()) return blocked;
      const pinned = backfills.get(result);
      const expected = pinned ? { ...credential, bindingId: pinned } : credential;
      let bindingId: string | undefined;
      try {
        bindingId = await waitForActivation(store.ensureBinding(providerId, name, expected, signal), signal);
      } catch (error) {
        if (!(error instanceof BindingRefreshRequired) || !retry || !expected.bindingId || !current()) return blocked;
        if (!(await matches()) || !current()) return blocked;
        const refresh = resync(providerId, owner, expected.bindingId);
        const synced = await waitForActivation(refresh, signal);
        if (!sameOwner() || owner.syncTasks.get(providerId) !== refresh || synced?.status !== "active") return blocked;
        return verify(false);
      }
      if (!bindingId || !current()) return blocked;
      if (!credential.bindingId) {
        const concurrent = backfills.get(result);
        if (concurrent && concurrent !== bindingId) return blocked;
        backfills.set(result, bindingId);
      }
      if (!(await matches()) || !current()) return blocked;
      const binding = Object.freeze({ version: 1, name, bindingId });
      const oauth = credential.type === "oauth" ? resolveProviderOAuth(coordinator.provider, ctx) : undefined;
      const refresh = async () => {
        if (!oauth || !isOwnerCurrent(owner) || owner.sessionManager.getSessionId() !== sessionId) return false;
        try {
          await refreshStoredCredential(store, providerId, oauth, name, binding.bindingId, Date.now());
          return true;
        } catch {
          return false;
        }
      };
      return { status: "bound", binding, current, refresh };
    };
    const previous = admissions.get(coordinator) ?? Promise.resolve();
    const pending = previous.then(() => verify(true)).catch(() => blocked);
    admissions.set(coordinator, pending);
    void pending.then(() => {
      if (admissions.get(coordinator) === pending) admissions.delete(coordinator);
    });
    return (await waitForActivation(pending, signal)) ?? blocked;
  };
}

async function matchesRuntimeAuth(
  ctx: ExtensionContext,
  coordinator: RuntimeAuthCoordinator,
  credential: StoredCredential,
  signal: AbortSignal,
): Promise<boolean> {
  const { provider } = coordinator;
  const registry = ctx.modelRegistry;
  const headerAuth = credential.type === "oauth" && provider.runtimeAuthMode === "authorization-header";
  const secret = credential.type === "api_key" ? credential.key : credential.access;
  const key = headerAuth ? RUNTIME_HEADER_AUTH_SELECTOR : secret;
  if ((await registry.getApiKeyForProvider(provider.id)) !== key) return false;
  signal.throwIfAborted();
  const models = registry
    .getAll()
    .filter((model) => model.provider === provider.id && coordinator.isModelAvailable(model.id));
  if (!headerAuth) {
    const modelIds = models.map((model) => model.id);
    await verifyModelApiKeyAuth(ctx, provider, key, signal, modelIds);
    return true;
  }
  if (!models.length) return false;
  for (const model of models) {
    signal.throwIfAborted();
    const auth = await registry.getApiKeyAndHeaders(model);
    if (!auth.ok || auth.apiKey !== key) return false;
    const headers = Object.entries(auth.headers ?? {}).filter(([name]) => name.toLowerCase() === "authorization");
    if (headers.length !== 1 || headers[0]?.[1] !== `Bearer ${secret}`) return false;
  }
  return true;
}
