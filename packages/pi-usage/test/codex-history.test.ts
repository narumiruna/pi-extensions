import assert from "node:assert/strict";
import type { CredentialStore } from "@earendil-works/pi-ai";
import { type ExtensionContext, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { createCodexHistory, HistoryAuthError } from "../src/codex-history.js";
import { accountFamily, dailyPath, dailyRange, reportChoices } from "../src/codex-history-routes.js";
import type { DailyKind, Grouping, HistoryFamily } from "../src/codex-history-types.js";
import { adapterForProvider, resolveUsageAuth } from "../src/query.js";
import { accountId, accounts, credential, model, period, plan, registry, root } from "./fixtures/codex-history.js";

const signal = new AbortController().signal;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function setup(initial = credential(), timeout = 15000, headers?: Record<string, string>) {
  const state = { current: initial, offered: [initial], valid: true, source: "OAuth", id: "session" };
  const modelRegistry = {
    ...registry(() => state.current),
    getProviderAuth: async () => ({ source: state.source, auth: { apiKey: state.current.access, headers } }),
    getApiKeyAndHeaders: async (): Promise<{ ok: boolean; apiKey: string; headers?: Record<string, string> }> => ({
      ok: true,
      apiKey: state.current.access,
      headers,
    }),
  };
  const ctx: ExtensionContext = createMockContext({
    model: { ...model },
    modelRegistry,
    sessionManager: { getSessionId: () => state.id },
  }).ctx;
  const adapter = adapterForProvider("openai-codex");
  assert.ok(adapter);
  const auth = await resolveUsageAuth(ctx, adapter);
  assert.ok(auth);
  const client = createCodexHistory(
    ctx,
    () => ({ ok: true, candidates: state.offered }),
    auth.fingerprint,
    () => state.valid,
    timeout,
  );
  return { client, ctx, state, modelRegistry };
}

test("installed Pi can use the active Codex OAuth grant but not a runtime API-key override", async () => {
  const login = credential();
  const store: CredentialStore = {
    read: async (id) => (id === model.provider ? login : undefined),
    list: async () => [{ providerId: model.provider, type: "oauth" }],
    modify: async () => {
      throw new Error("A fresh synthetic login must not refresh.");
    },
    delete: async () => undefined,
  };
  const runtime = await ModelRuntime.create({ credentials: store, modelsPath: null, allowModelNetwork: false });
  const modelRegistry = new ModelRegistry(runtime);
  const selected = modelRegistry.getAll().find((entry) => entry.provider === model.provider);
  assert.ok(selected);
  const ctx: ExtensionContext = createMockContext({ model: selected, modelRegistry }).ctx;
  const adapter = adapterForProvider(model.provider);
  assert.ok(adapter);
  const auth = await resolveUsageAuth(ctx, adapter);
  assert.ok(auth);
  const client = createCodexHistory(
    ctx,
    () => ({ ok: true, candidates: [login] }),
    auth.fingerprint,
    () => true,
    15000,
  );
  const fetch = vi.fn(async () => Response.json(accounts("team")));
  vi.stubGlobal("fetch", fetch);
  assert.equal(await client.discover(signal), "business");
  await runtime.setRuntimeApiKey(model.provider, "synthetic-key");
  await assert.rejects(client.daily("tokens", "model", 7, signal), HistoryAuthError);
  assert.equal(fetch.mock.calls.length, 1);
});

test("only the unique active server plan selects a billing family", () => {
  const entry = { account: { account_id: accountId, plan_type: "business" } };
  const map = { accounts: { default: entry, [accountId]: entry }, account_ordering: [accountId] };
  assert.equal(accountFamily(map, accountId), "enterprise");
  const active = { id: accountId, plan_type: "plus" };
  for (const payload of [
    { accounts: [] },
    { accounts: [active, active] },
    { accounts: [{ id: accountId }] },
    { accounts: [{ id: "other", plan_type: "plus" }] },
    accounts("future"),
    { ...map, account_ordering: [] },
    { ...map, account_ordering: [accountId, accountId] },
    { ...map, accounts: { ...map.accounts, duplicate: entry } },
    { ...map, accounts: { [accountId]: { account: { account_id: "other", plan_type: "team" } } } },
  ])
    assert.equal(accountFamily(payload, accountId), undefined);
  for (const [family, plans] of [
    ["consumer", ["free", "go", "plus", "pro", "prolite", "promax"]],
    ["business", ["team", "self_serve_business_prolite", "self_serve_business_usage_based", "sci", "sci_plus"]],
    [
      "enterprise",
      [
        "business",
        "ent26",
        "hc_consumption",
        "law",
        "finserv",
        "enterprise_cbp_automation",
        "enterprise_cbp_usage_based",
        "enterprise",
        "hc",
        "edu",
        "education",
        "edu_pro",
        "edu_plus",
      ],
    ],
  ] as const)
    for (const name of plans) assert.equal(accountFamily(accounts(name), accountId), family);
});

test("Codex report allowlist and daily query signatures are family-specific", () => {
  const dates = dailyRange("2024-03-01", 7);
  assert.equal(dates.start, "2024-02-24");
  assert.equal(dailyRange("2026-01-01", 30).start, "2025-12-03");
  const path = (family: HistoryFamily, kind: DailyKind, group: Grouping) =>
    dailyPath({ ...dates, family, kind, group });
  const range = "start_date=2024-02-24&end_date=2024-03-01";
  const daily = `${range}&group_by=day`;
  const workspace = `usage/daily-workspace-user-token-usage-breakdown?${daily}`;
  const activity = `${daily}&workspace_user=true`;
  assert.deepEqual(reportChoices("consumer"), ["plan", "daily", "credits", "messages", "plugins", "skills"]);
  assert.equal(path("consumer", "daily", "model"), `usage/daily-token-usage-breakdown?${daily}`);
  assert.equal(path("consumer", "credits", "surface"), "usage/credit-usage-events");
  assert.equal(path("consumer", "messages", "model"), `analytics/daily-workspace-usage-counts?${activity}`);
  for (const family of ["consumer", "business", "enterprise"] as const) {
    assert.equal(
      path(family, "skills", "skill"),
      `analytics/daily-skill-usage-metrics?${activity}&top_skill_limit=${family === "enterprise" ? 6 : 10}`,
    );
    assert.equal(
      path(family, "plugins", "plugin"),
      `analytics/daily-plugin-usage-metrics?${activity}&top_plugin_limit=${family === "enterprise" ? 8 : 10}`,
    );
    if (family === "consumer") continue;
    assert.deepEqual(reportChoices(family), ["tokens", "credits", "plugins", "skills"]);
    assert.throws(() => path(family, "daily", "model"));
    assert.throws(() => path(family, "messages", "surface"));
  }
  assert.equal(path("business", "credits", "speed"), workspace);
  assert.equal(path("business", "tokens", "model"), workspace);
  assert.equal(path("enterprise", "tokens", "token_type"), `${workspace}&breakdown_by=model&modes=codex&modes=work`);
  for (const group of ["surface", "speed", "model", "reasoning_effort"] as const) {
    assert.equal(
      path("enterprise", "credits", group),
      `usage/daily-workspace-user-credit-usage?${range}&breakdown=${group === "surface" ? "product" : group}`,
    );
  }
  assert.throws(() => path("consumer", "tokens", "model"));
  assert.throws(() => path("consumer", "credits", "speed"));
  assert.throws(() => path("business", "credits", "reasoning_effort"));
});

test("reject non-current, overridden, missing and conflicting grants before any history GET", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  for (const reason of [
    "key",
    "alias",
    "provider",
    "proxy",
    "authorization",
    "account",
    "conflict",
    "missing",
    "credentials",
  ]) {
    const { client, ctx, state, modelRegistry } = await setup();
    if (reason === "key") state.source = "API key";
    if (reason === "alias") Object.assign(ctx.model as object, { provider: "my-codex" });
    if (reason === "provider") Object.assign(ctx.model as object, { provider: "openai" });
    if (reason === "proxy") Object.assign(modelRegistry, { getProvider: () => ({ baseUrl: "https://proxy.invalid" }) });
    if (reason === "authorization")
      Object.assign(modelRegistry, {
        getApiKeyAndHeaders: async () => ({ ok: true, apiKey: state.current.access, headers: { Authorization: null } }),
      });
    if (reason === "account") state.offered = [{ ...state.current, accountId: "another" }];
    if (reason === "conflict") state.offered.push({ ...state.current, refresh: "conflict" });
    if (reason === "missing") state.offered = [];
    if (reason === "credentials") {
      state.current = { ...credential(), access: "not-a-codex-grant" };
      state.offered = [state.current];
    }
    await assert.rejects(client.discover(signal), /could not be verified|aborted/i, reason);
  }
  assert.equal(fetch.mock.calls.length, 0);
});

test("a bearer override cannot substitute a different offered grant for the selected API key", async () => {
  const bob = credential("bob", 2);
  const { client, state } = await setup(credential(), 15000, { Authorization: `Bearer ${bob.access}` });
  state.offered.push(bob);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await assert.rejects(client.discover(signal), HistoryAuthError);
  assert.equal(fetch.mock.calls.length, 0);
});

test("history is tied to the exact grant, not just workspace ID, including cached data and grants without user claims", async () => {
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("check") ? accounts("plus") : plan));
  vi.stubGlobal("fetch", fetch);
  for (const [initial, next] of [
    [credential(), credential("bob")],
    [credential(null), credential(null, 2)],
    [credential(), { ...credential(), refresh: "rotated" }],
  ]) {
    const { client, state } = await setup(initial);
    assert.equal(await client.discover(signal), "consumer");
    await client.plan(signal);
    state.current = next;
    state.offered = [next];
    await assert.rejects(client.plan(signal), HistoryAuthError);
    await assert.rejects(client.discover(signal), HistoryAuthError);
  }
  assert.equal(fetch.mock.calls.length, 6);
});

test("fixed GETs use only matched Codex headers and isolated errors, never a response body", async () => {
  const { client, state } = await setup();
  let response: Response;
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => response);
  vi.stubGlobal("fetch", fetch);
  response = Response.json(accounts("plus"));
  await client.discover(signal);
  for (const [status, pattern] of [
    [401, /Sign in/],
    [403, /Access denied/],
    [404, /unavailable/],
    [429, /Wait/],
    [503, /later/],
  ] as const) {
    response = new Response("private body", { status });
    await assert.rejects(
      client.plan(signal),
      (error: Error) => pattern.test(error.message) && !error.message.includes("private"),
    );
  }
  const redirected = Object.defineProperty(Response.json(plan), "redirected", { value: true });
  for (response of [new Response("private{bad-json"), Response.json({ private: true }), redirected]) {
    client.discardReport();
    await assert.rejects(client.plan(signal), (error: Error) => !error.message.includes("private"));
  }
  response = Response.json(plan);
  client.discardReport();
  assert.equal((await client.plan(signal)).fiveHour.length, 1);
  for (const [i, [url, init]] of fetch.mock.calls.entries()) {
    assert.equal(url, root + (i === 0 ? "accounts/check" : "usage/plan_limit_history?days=7"));
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.deepEqual(init.headers, {
      Authorization: `Bearer ${state.current.access}`,
      "ChatGPT-Account-Id": accountId,
      "User-Agent": "pi-usage",
    });
    assert.equal(init.body, undefined);
  }
});

test("discovery stays bounded at 64 KiB; a realistic 1,000-period payload fits the 512 KiB report bound", async () => {
  const { client } = await setup();
  const large = { ...plan, periods: Array.from({ length: 1000 }, (_, id) => ({ ...period, id: String(id) })) };
  const size = JSON.stringify(large).length;
  assert.ok(size > 65536 && size < 524288);
  let response: Response;
  vi.stubGlobal("fetch", async () => response);
  const padded = (value: unknown, bytes: number) => new Response(JSON.stringify(value).padEnd(bytes));
  response = padded(accounts("plus"), 65537);
  await assert.rejects(client.discover(signal));
  response = padded(accounts("plus"), 65536);
  await client.discover(signal);
  response = padded(large, 524289);
  await assert.rejects(client.plan(signal));
  response = padded(large, 524288);
  assert.equal((await client.plan(signal)).fiveHour.length, 1000);
});

test("all operation boundaries share a deadline; late authentication cannot start an expired fetch", async () => {
  const { client, modelRegistry } = await setup(credential(), 20);
  const pending = Promise.withResolvers<{ ok: boolean; apiKey: string }>();
  modelRegistry.getApiKeyAndHeaders = () => pending.promise;
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  await assert.rejects(client.discover(signal), /timed out/);
  pending.resolve({ ok: true, apiKey: credential().access });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fetch.mock.calls.length, 0);
});

test("late report failures from an old snapshot cannot clear the new snapshot's cached report", async () => {
  for (const kind of ["plan", "daily", "skills"] as const) {
    const { client } = await setup();
    const delayed = Promise.withResolvers<Response>();
    const sent = Promise.withResolvers<void>();
    const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("check") ? accounts("plus") : { data: [] }));
    vi.stubGlobal("fetch", fetch);
    await client.discover(signal);
    fetch.mockImplementationOnce(async () => {
      sent.resolve();
      return delayed.promise;
    });
    const old =
      kind === "plan" ? client.plan(signal) : client.daily(kind, kind === "daily" ? "model" : "skill", 7, signal);
    await sent.promise;
    const rejected = assert.rejects(old, { name: "AbortError" });
    await client.discover(signal);
    await rejected;
    await client.daily("credits", "surface", 7, signal);
    delayed.reject(new Error("private late failure"));
    await new Promise((resolve) => setImmediate(resolve));
    await client.daily("credits", "surface", 30, signal);
    assert.equal(fetch.mock.calls.length, 4);
  }
});

test("a refresh supersedes a delayed discovery, then freezes the UTC range until the next refresh", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-01T23:59:59Z"));
  const { client } = await setup();
  const delayed = Promise.withResolvers<Response>();
  const sent = Promise.withResolvers<void>();
  const fetch = vi.fn(async (url: string) => Response.json(url.endsWith("check") ? accounts("plus") : { data: [] }));
  fetch.mockImplementationOnce(async () => {
    sent.resolve();
    return delayed.promise;
  });
  vi.stubGlobal("fetch", fetch);
  const old = client.discover(signal);
  await sent.promise;
  const rejected = assert.rejects(old, { name: "AbortError" });
  assert.equal(await client.discover(signal), "consumer");
  delayed.resolve(Response.json(accounts("business")));
  await rejected;
  vi.setSystemTime(new Date("2026-01-02T00:00:01Z"));
  assert.equal((await client.daily("daily", "model", 7, signal)).request.end, "2026-01-01");
  await client.discover(signal);
  assert.equal((await client.daily("daily", "model", 7, signal)).request.end, "2026-01-02");
});
