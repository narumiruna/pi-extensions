import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { rateLimitRetryAt } from "../src/query.js";
import type { UsageReport } from "../src/types.js";
import { deferred, routerResponse, usageApiRuntime } from "./fixtures/usage-api-runtime.js";

const TTL_MS = 5 * 60_000;
const API_KEY = "synthetic-shared-key";
const openRouterModel = {
  id: "router",
  name: "Router",
  provider: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
};
const zaiModel = { id: "glm", name: "GLM", provider: "zai", baseUrl: "https://api.z.ai/api/coding/paas/v4" };
let directory: string;
let cachePath: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "pi-usage-shared-"));
  cachePath = join(directory, "pi-usage.cache.json");
  vi.stubEnv("PI_CODING_AGENT_DIR", directory);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

function report(value: number): UsageReport {
  return {
    providerId: "openrouter",
    providerName: "OpenRouter",
    capturedAt: Date.now(),
    source: "synthetic",
    semantics: { kind: "api-key", label: "Synthetic" },
    buckets: [],
    metrics: [{ id: "value", label: "Value", value }],
  };
}

async function cacheProcess() {
  vi.resetModules();
  const { querySharedUsage } = await import("../src/shared-cache.js");
  const { UsageRateLimitError } = await import("../src/core.js");
  type Options = Parameters<typeof querySharedUsage>[0];
  return {
    UsageRateLimitError,
    query: (query: Options["query"], options: Partial<Options> = {}) =>
      querySharedUsage({
        key: "account",
        ttlMs: TTL_MS,
        reusableSince: Number.NEGATIVE_INFINITY,
        ignoreEarlierRateLimit: false,
        discardOnFailure: false,
        deadlineAt: Date.now() + 15_000,
        signal: new AbortController().signal,
        query,
        ...options,
      }),
  };
}

async function piProcess({ apiKey = API_KEY, headers = {}, model = openRouterModel, selectDelayMs = 0 } = {}) {
  vi.resetModules();
  const { default: extension } = await import("../src/usage.js");
  const mock = createMockPi();
  extension(mock.pi);
  const choices: string[] = [];
  const titles: string[] = [];
  const context = createMockContext({
    mode: "rpc",
    hasUI: true,
    model,
    select: async (title: string) => {
      titles.push(title);
      if (selectDelayMs) await new Promise((resolve) => setTimeout(resolve, selectDelayMs));
      return choices.shift() ?? "Close";
    },
    modelRegistry: {
      getAll: () => [model],
      getAvailable: () => [model],
      getProvider: () => ({ baseUrl: model.baseUrl }),
      getProviderAuth: async () => ({ source: "API key", auth: { apiKey, headers } }),
      getProviderAuthStatus: () => ({ configured: true }),
      getProviderDisplayName: () => "OpenRouter",
    },
  });
  const emit = async (name: string) => {
    for (const handler of mock.events.get(name) ?? []) await handler({}, context.ctx);
  };
  const usage = () => mock.commands.get("usage")?.handler("", context.ctx);
  return {
    emit,
    titles,
    usage,
    status: () => context.statuses.get("usage"),
    refresh: async () => {
      choices.push("Refresh current usage", "Close");
      await usage();
    },
  };
}

test("processes starting together send one request, then share each background refresh", async () => {
  vi.useFakeTimers();
  const first = await piProcess();
  const second = await piProcess();
  const entered = deferred<void>();
  const response = deferred<Response>();
  let fetches = 0;
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    entered.resolve();
    return fetches === 1 ? response.promise : routerResponse();
  });

  await first.emit("session_start");
  await entered.promise;
  await second.emit("session_start");
  await vi.advanceTimersByTimeAsync(500);
  assert.equal(fetches, 1);
  assert.equal(second.status(), "checking");
  response.resolve(routerResponse());
  await vi.advanceTimersByTimeAsync(500);
  assert.equal(first.status(), "openrouter $75.00 left");
  assert.equal(second.status(), "openrouter $75.00 left");
  assert.equal(fetches, 1);

  await vi.advanceTimersByTimeAsync(TTL_MS + 1_000);
  assert.equal(fetches, 2);
  assert.equal(second.status(), "openrouter $75.00 left");

  await second.refresh();
  assert.equal(fetches, 3, "a manual refresh always asks the provider");
  await first.emit("session_shutdown");
  await second.emit("session_shutdown");
});

test("a 429 stops automatic requests in every process until Retry-After, but not a manual refresh", async () => {
  vi.useFakeTimers();
  const first = await piProcess();
  const second = await piProcess();
  let fetches = 0;
  let limited = true;
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    return limited
      ? new Response("private provider body", { status: 429, headers: { "Retry-After": "600" } })
      : routerResponse();
  });

  await first.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.match(first.status() ?? "", /429/);
  assert.equal(fetches, 1);
  assert.doesNotMatch(readFileSync(cachePath, "utf8"), /private provider body/);

  await second.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(second.status(), "usage err: Rate limited (429). Next automatic try in 10m.");
  await vi.advanceTimersByTimeAsync(TTL_MS);
  await first.emit("turn_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(fetches, 1);

  limited = false;
  await second.refresh();
  assert.equal(fetches, 2);
  await vi.advanceTimersByTimeAsync(30_000);
  await first.emit("turn_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(first.status(), "openrouter $75.00 left");
  assert.equal(fetches, 2);
  await first.emit("session_shutdown");
  await second.emit("session_shutdown");
});

test("a session that adopts a shared report refreshes when that report expires", async () => {
  vi.useFakeTimers();
  let fetches = 0;
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    return routerResponse();
  });
  const first = await piProcess();
  await first.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  await first.emit("session_shutdown");
  await vi.advanceTimersByTimeAsync(TTL_MS - 60_000);
  const second = await piProcess();
  await second.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(second.status(), "openrouter $75.00 left");
  assert.equal(fetches, 1);
  await vi.advanceTimersByTimeAsync(61_000);
  assert.equal(fetches, 2);
  await second.emit("session_shutdown");
});

test("a credential changed while waiting for another process is never sent by the API", async () => {
  const runtime = await usageApiRuntime();
  const lock = vi.fn();
  try {
    const { default: lockfile } = await import("proper-lockfile");
    const lockSync = lockfile.lockSync;
    vi.spyOn(lockfile, "lockSync").mockImplementation((path, options) => {
      lock();
      if (lock.mock.calls.length === 1) {
        runtime.key("replacement-key");
        throw Object.assign(new Error("held"), { code: "ELOCKED" });
      }
      return lockSync(path, options);
    });
    const result = await runtime.query({ refresh: true });
    assert.deepEqual(result, { status: "unavailable", providerId: "openrouter", reason: "stale-context" });
    assert.ok(lock.mock.calls.length > 1);
    assert.equal(runtime.fetches.length, 0);
  } finally {
    await runtime.close();
  }
});

test.each(["the fetch", "the write lock wait"])(
  "the API rejects a stale OpenRouter report if the credential changes during %s",
  async (phase) => {
    const runtime = await usageApiRuntime();
    const path = join(runtime.directory, "pi-usage.cache.json");
    vi.useFakeTimers();
    try {
      const { default: lockfile } = await import("proper-lockfile");
      const locks = vi.spyOn(lockfile, "lockSync");
      runtime.onFetch(async () => {
        if (phase === "the fetch") runtime.key("replacement-key");
        else mkdirSync(`${path}.lock`);
        return routerResponse();
      });
      const pending = runtime.query({ refresh: true });
      if (phase === "the write lock wait") {
        await vi.advanceTimersByTimeAsync(0);
        assert.ok(locks.mock.calls.some(([file]) => file === path));
        runtime.key("replacement-key");
        rmSync(`${path}.lock`, { recursive: true });
        await vi.advanceTimersByTimeAsync(500);
      }
      assert.deepEqual(await pending, { status: "unavailable", providerId: "openrouter", reason: "stale-context" });
      assert.equal(runtime.fetches.length, 1);
      if (existsSync(path)) assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).entries, {});
    } finally {
      vi.useRealTimers();
      await runtime.close();
    }
  },
);

test("a process keeps its lock until its last overlapping request finishes", async () => {
  vi.useFakeTimers();
  const first = await cacheProcess();
  const second = await cacheProcess();
  const older = deferred<void>();
  const newer = deferred<UsageReport>();
  const olderQuery = first.query(async () => {
    await older.promise;
    throw new Error("superseded");
  });
  const newerQuery = first.query(() => newer.promise);
  await vi.advanceTimersByTimeAsync(0);
  older.resolve();
  await assert.rejects(olderQuery, /superseded/);
  const waiting = second.query(async () => assert.fail("the first process is still requesting"));
  await vi.advanceTimersByTimeAsync(500);
  newer.resolve(report(2));
  await newerQuery;
  await vi.advanceTimersByTimeAsync(500);
  assert.equal((await waiting).report.metrics[0]?.value, 2);
});

test("a 429 pauses only the provider account that received it", async () => {
  vi.useFakeTimers();
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const authorization = (init.headers as Record<string, string>).Authorization;
    requests.push(`${new URL(input).hostname} ${authorization}`);
    if (authorization === "Bearer limited") return new Response("", { status: 429 });
    if (input.includes("deepseek")) {
      return Response.json({
        is_available: true,
        balance_infos: [{ currency: "USD", total_balance: "5", granted_balance: "0", topped_up_balance: "5" }],
      });
    }
    return routerResponse();
  });
  const deepseek = { id: "chat", name: "Chat", provider: "deepseek", baseUrl: "https://api.deepseek.com" };
  const limited = await piProcess({ apiKey: "limited" });
  const otherAccount = await piProcess({ apiKey: "other" });
  const otherProvider = await piProcess({ apiKey: "other", model: deepseek });
  for (const pi of [limited, otherAccount, otherProvider]) {
    await pi.emit("session_start");
    await vi.advanceTimersByTimeAsync(0);
  }
  assert.match(limited.status() ?? "", /429/);
  assert.equal(otherAccount.status(), "openrouter $75.00 left");
  assert.equal(otherProvider.status(), "deepseek USD 5");
  assert.deepEqual(requests, [
    "openrouter.ai Bearer limited",
    "openrouter.ai Bearer other",
    "api.deepseek.com Bearer other",
  ]);
  for (const pi of [limited, otherAccount, otherProvider]) await pi.emit("session_shutdown");
});

function retryAfterTenMinutes() {
  return new Response("", { status: 429, headers: { "Retry-After": "600" } });
}

test("an OpenRouter alias with a trailing slash shares the sending credential's 429", async () => {
  const model = { ...openRouterModel, provider: "team-router", baseUrl: `${openRouterModel.baseUrl}/` };
  const fetch = vi.fn(async () => retryAfterTenMinutes());
  vi.stubGlobal("fetch", fetch);
  const first = await piProcess();
  const alias = await piProcess({ model });
  const other = await piProcess({ model, apiKey: "different-key" });
  for (const pi of [first, alias, other]) {
    await pi.usage();
    assert.match(pi.titles.join("\n"), /429/);
    assert.equal(fetch.mock.calls.length, pi === other ? 2 : 1);
    await pi.emit("session_shutdown");
  }
});

test("an account change rejects the API report but preserves the sending account's 429", async () => {
  const runtime = await usageApiRuntime();
  try {
    runtime.key(API_KEY);
    runtime.onFetch(async () => {
      runtime.key("other-account");
      return retryAfterTenMinutes();
    });
    assert.deepEqual(await runtime.query({ refresh: true }), {
      status: "unavailable",
      providerId: "openrouter",
      reason: "stale-context",
    });
    runtime.onFetch(async () => routerResponse());
    assert.equal((await runtime.query({ refresh: true })).status, "ready");
    runtime.key(API_KEY);
    const restarted = await piProcess();
    await restarted.emit("session_start");
    await vi.waitFor(() => assert.match(restarted.status() ?? "", /429/));
    assert.equal(runtime.fetches.length, 2);
    await restarted.emit("session_shutdown");
  } finally {
    await runtime.close();
  }
});

test("slow publication checks do not block another account's cooldown", async () => {
  const runtime = await usageApiRuntime();
  const other = await cacheProcess();
  const entered = deferred<void>();
  const release = deferred<void>();
  vi.useFakeTimers();
  try {
    runtime.onFetch(async () => {
      runtime.onAuth(async () => {
        entered.resolve();
        await release.promise;
      });
      return routerResponse();
    });
    const slow = runtime.query({ refresh: true });
    await entered.promise;
    const limited = assert.rejects(
      other.query(async () => {
        throw new other.UsageRateLimitError("limited", Date.now() + 600_000);
      }),
      /limited/,
    );
    await vi.advanceTimersByTimeAsync(1_500);
    release.resolve();
    await limited;
    assert.equal((await slow).status, "ready");
    const restarted = await cacheProcess();
    await assert.rejects(
      restarted.query(async () => report(2)),
      /429/,
    );
  } finally {
    release.resolve();
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each([0, 20])("a late success cannot revive a report after a 429 that started %i ms later", async (gap) => {
  vi.useFakeTimers();
  const cache = await cacheProcess();
  const slow = deferred<UsageReport>();
  const old = cache.query(() => slow.promise);
  await vi.advanceTimersByTimeAsync(gap);
  await assert.rejects(
    cache.query(
      async () => {
        throw new cache.UsageRateLimitError("limited", Date.now() + 600_000);
      },
      { discardOnFailure: true },
    ),
    /limited/,
  );
  slow.resolve(report(1));
  await old;
  const restarted = await cacheProcess();
  await assert.rejects(
    restarted.query(async () => report(2)),
    /429/,
  );
});

test("an earlier request can extend an overlapping account cooldown", async () => {
  vi.useFakeTimers();
  const cache = await cacheProcess();
  const release = deferred<void>();
  const alias = { key: "alias", accountKey: "account" };
  const pending = assert.rejects(
    cache.query(async () => {
      await release.promise;
      throw new cache.UsageRateLimitError("long", Date.now() + 600_000);
    }, alias),
    /long/,
  );
  await vi.advanceTimersByTimeAsync(20);
  await assert.rejects(
    cache.query(async () => {
      throw new cache.UsageRateLimitError("short", Date.now() + 30_000);
    }),
    /short/,
  );
  release.resolve();
  await pending;
  await vi.advanceTimersByTimeAsync(31_000);
  const restarted = await cacheProcess();
  await assert.rejects(
    restarted.query(async () => report(1), alias),
    /429/,
  );
});

test.each([false, true])("a successful request cannot clear a concurrent 429 (manual: %s)", async (manual) => {
  vi.useFakeTimers();
  const cache = await cacheProcess();
  const limited = async () => {
    throw new cache.UsageRateLimitError("limited", Date.now() + 600_000);
  };
  if (manual) await assert.rejects(cache.query(limited), /limited/);
  const options = manual ? { reusableSince: Date.now(), ignoreEarlierRateLimit: true } : {};
  const release = deferred<void>();
  const pending = assert.rejects(
    cache.query(async () => {
      await release.promise;
      return limited();
    }, options),
    /limited/,
  );
  await vi.advanceTimersByTimeAsync(manual ? 0 : 20);
  const result = deferred<UsageReport>();
  const success = cache.query(() => result.promise, { ...options, key: "alias", accountKey: "account" });
  await vi.advanceTimersByTimeAsync(0);
  release.resolve();
  await pending;
  result.resolve(report(1));
  await success;
  const restarted = await cacheProcess();
  await assert.rejects(
    restarted.query(async () => report(2)),
    /429/,
  );
});

test("noncredential headers matching a numeric metric do not prevent reuse", async () => {
  const first = await cacheProcess();
  const second = await cacheProcess();
  await first.query(async () => report(1), { secrets: ["1"] });
  assert.equal((await second.query(async () => report(2))).report.metrics[0]?.value, 1);
});

test("metadata headers can match report strings without disabling sharing or storing private headers", async () => {
  const headers = { "X-Title": "pi", DNT: "1", "X-Proxy-Secret": "synthetic-private-header" };
  const fetch = vi.fn(async () =>
    Response.json({
      data: { limit: 100, limit_remaining: 75, limit_reset: "1d", label: headers["X-Proxy-Secret"] },
    }),
  );
  vi.stubGlobal("fetch", fetch);
  for (let i = 0; i < 2; i++) {
    const pi = await piProcess({ headers });
    await pi.usage();
    assert.match(pi.titles.join("\n"), /75\.00/);
    await pi.emit("session_shutdown");
  }
  assert.equal(fetch.mock.calls.length, 1);
  assert.ok(!readFileSync(cachePath, "utf8").includes(headers["X-Proxy-Secret"]));
});

test("a Claude 429 still applies when the same account toggles extra usage", async () => {
  vi.stubEnv("ANTHROPIC_CUSTOM_HEADERS", "");
  const access = "sk-ant-oat-synthetic-current";
  const runtime = await usageApiRuntime({
    model: { id: "claude-sonnet-4-6", name: "Claude", provider: "anthropic", baseUrl: "https://api.anthropic.com" },
    source: "OAuth",
    credential: { type: "oauth", access, refresh: "synthetic-refresh", expires: Date.now() + 3_600_000 },
  });
  vi.useFakeTimers();
  try {
    runtime.key(access);
    await runtime.settings.update({ claudePlanLimits: true, anthropicExtraUsage: false });
    runtime.onFetch(async () => retryAfterTenMinutes());
    assert.equal((await runtime.query({ refresh: true })).status, "unavailable");
    assert.equal(runtime.fetches.length, 1);

    await runtime.settings.update({ anthropicExtraUsage: true });
    runtime.onFetch(async () => Response.json({ five_hour: { utilization: 15 } }));
    await vi.advanceTimersByTimeAsync(301_000);
    assert.equal((await runtime.query({ refresh: true })).status, "unavailable");
    assert.equal(runtime.fetches.length, 1);
    await vi.advanceTimersByTimeAsync(300_000);
    assert.equal((await runtime.query({ refresh: true })).status, "ready");
    assert.equal(runtime.fetches.length, 2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a Z.AI plan 429 keeps the quota report and pauses both requests until Retry-After", async () => {
  vi.useFakeTimers();
  const limits = [{ type: "TOKENS_LIMIT", unit: 3, percentage: 10 }];
  const requests: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    const plan = url.endsWith("/subscription/list");
    requests.push(plan ? "plan" : "quota");
    return plan ? retryAfterTenMinutes() : Response.json({ data: { limits } });
  });
  const check = async () => {
    const pi = await piProcess({ model: zaiModel });
    await pi.emit("session_start");
    await vi.advanceTimersByTimeAsync(0);
    const status = pi.status();
    await pi.emit("session_shutdown");
    return status;
  };
  assert.equal(await check(), "zai 5h:90%");
  assert.deepEqual(requests, ["quota", "plan"]);
  await vi.advanceTimersByTimeAsync(301_000);
  await check();
  assert.deepEqual(requests, ["quota", "plan"]);
  await vi.advanceTimersByTimeAsync(300_000);
  assert.equal(await check(), "zai 5h:90%");
  assert.deepEqual(requests, ["quota", "plan", "quota", "plan"]);
});

test.each(["status", "menu", "api"])("a Z.AI 503 revalidates the %s after credential rotation", async (view) => {
  const runtime = await usageApiRuntime({ mode: "rpc", model: zaiModel });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, zaiModel);
    runtime.onFetch(async (url) => {
      if (runtime.fetches.length === 1) {
        runtime.key("replacement-key");
        return new Response("", { status: 503 });
      }
      if (url.endsWith("/subscription/list")) return Response.json({ data: [] });
      return Response.json({ data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 10 }] } });
    });
    if (view === "api") {
      assert.deepEqual(await runtime.query({ refresh: true }), {
        status: "unavailable",
        providerId: "zai",
        reason: "stale-context",
      });
      assert.equal(runtime.fetches.length, 1);
      return;
    }
    if (view === "menu") await runtime.mock.commands.get("usage")?.handler("", runtime.context.ctx);
    else await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(runtime.context.statuses.get("usage"), "zai 5h:90%");
    assert.deepEqual(
      runtime.fetches.map(({ init }) => new Headers(init.headers).get("Authorization")),
      ["synthetic-api-key", "replacement-key", "replacement-key"],
    );
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a second Z.AI credential change stops the status retry", async () => {
  const runtime = await usageApiRuntime({ mode: "rpc", model: zaiModel });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, zaiModel);
    runtime.onFetch(async () => {
      if (runtime.fetches.length <= 2) runtime.key(`replacement-${runtime.fetches.length}`);
      return new Response("", { status: 503 });
    });
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    assert.equal(runtime.fetches.length, 2);
    assert.match(runtime.context.statuses.get("usage") ?? "", /credential changed/);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("an automatic retry after a credential change respects the new account's 429", async () => {
  const deepseek = { id: "chat", name: "Chat", provider: "deepseek", baseUrl: "https://api.deepseek.com" };
  const runtime = await usageApiRuntime({ mode: "rpc", model: deepseek });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, runtime.providerModel);
    runtime.onFetch(async () => new Response("", { status: 429, headers: { "Retry-After": "600" } }));
    runtime.key("limited");
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(31_000);
    assert.equal(runtime.fetches.length, 1);
    runtime.key("previous");
    const calls = runtime.authCalls();
    runtime.onAuth(async () => {
      if (runtime.authCalls() === calls + 2) runtime.key("limited");
    });
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    assert.match(runtime.context.statuses.get("usage") ?? "", /Rate limited \(429\)/);
    assert.equal(runtime.fetches.length, 1);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("the API reports a stale context when the credential changes before a shared 429 is returned", async () => {
  const runtime = await usageApiRuntime();
  vi.useFakeTimers();
  try {
    runtime.onFetch(async () => new Response("", { status: 429, headers: { "Retry-After": "600" } }));
    assert.equal((await runtime.query({ refresh: true })).status, "unavailable");
    await vi.advanceTimersByTimeAsync(31_000);
    const calls = runtime.authCalls();
    runtime.onAuth(async () => {
      if (runtime.authCalls() === calls + 2) runtime.key("replacement-key");
    });
    assert.deepEqual(await runtime.query({ refresh: true }), {
      status: "unavailable",
      providerId: "openrouter",
      reason: "stale-context",
    });
    assert.equal(runtime.fetches.length, 1);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

async function adoptReportNearExpiry(selectDelayMs: number) {
  const first = await piProcess();
  await first.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  await first.emit("session_shutdown");
  await vi.advanceTimersByTimeAsync(TTL_MS - 1_000);
  const second = await piProcess({ selectDelayMs });
  await second.emit("session_start");
  await vi.advanceTimersByTimeAsync(0);
  assert.equal(second.status(), "openrouter $75.00 left");
  return second;
}

test.each([
  { when: "before", delay: 500, refresh: "at expiry", due: 1_000 },
  { when: "after", delay: 2_000, refresh: "on close", due: 2_000 },
])("closing /usage $when a reused report expires refreshes $refresh", async ({ delay, due }) => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () => routerResponse());
  vi.stubGlobal("fetch", fetch);
  const second = await adoptReportNearExpiry(delay);
  const menu = second.usage();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(due - 1);
  assert.equal(second.titles.length, 1);
  assert.equal(fetch.mock.calls.length, 1);
  await vi.advanceTimersByTimeAsync(2);
  await menu;
  assert.equal(fetch.mock.calls.length, 2);
  await second.emit("session_shutdown");
});

test("an open menu and its manual refresh outlive a reused report that is about to expire", async () => {
  vi.useFakeTimers();
  const response = deferred<Response>();
  let fetches = 0;
  vi.stubGlobal("fetch", async () => {
    fetches += 1;
    return fetches === 2 ? response.promise : routerResponse();
  });
  const second = await adoptReportNearExpiry(2_000);
  const refresh = second.refresh();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(5_000);
  response.resolve(Response.json({ data: { limit: 100, limit_remaining: 60, usage: 40 } }));
  await vi.advanceTimersByTimeAsync(2_000);
  await refresh;
  assert.equal(second.titles.length, 2, "the menu stays open and shows the refreshed report");
  assert.match(second.titles[1] ?? "", /60\.00/);
  assert.equal(second.status(), "openrouter $60.00 left");
  assert.equal(fetches, 2);
  await second.emit("session_shutdown");
});

test("a process that lost its lock while asleep waits for the new owner", async () => {
  vi.useFakeTimers();
  const { default: lockfile } = await import("proper-lockfile");
  const locks = vi.spyOn(lockfile, "lockSync");
  const sleeper = await cacheProcess();
  const owner = await cacheProcess();
  const slept = deferred<UsageReport>();
  const current = deferred<UsageReport>();
  const older = sleeper.query(() => slept.promise);
  const [path, options] = locks.mock.calls[0] ?? [];
  rmSync(`${path}.lock`, { recursive: true });
  const owned = owner.query(() => current.promise);
  options?.onCompromised?.(new Error("lock taken over"));
  const waiting = sleeper.query(async () => assert.fail("the new owner is still requesting"));
  await vi.advanceTimersByTimeAsync(200);
  current.resolve(report(2));
  await owned;
  await vi.advanceTimersByTimeAsync(200);
  assert.equal((await waiting).report.metrics[0]?.value, 2);
  slept.resolve(report(1));
  await older;
});

test("a failed manual refresh keeps an earlier Retry-After", async () => {
  const cache = await cacheProcess();
  const options = { reusableSince: Date.now(), ignoreEarlierRateLimit: true, discardOnFailure: true };
  const limited = async () => {
    throw new cache.UsageRateLimitError("limited", Date.now() + 600_000);
  };
  await assert.rejects(cache.query(limited), /limited/);
  await new Promise((resolve) => setTimeout(resolve, 2));
  options.reusableSince = Date.now();
  await assert.rejects(
    cache.query(async () => {
      throw new Error("unavailable");
    }, options),
    /unavailable/,
  );
  await assert.rejects(
    cache.query(async () => assert.fail()),
    /Next automatic try in 10m/,
  );
});

test("a report expires after its TTL and an older request cannot replace a newer one", async () => {
  vi.useFakeTimers();
  const first = await cacheProcess();
  const second = await cacheProcess();
  const slow = deferred<UsageReport>();
  const older = first.query(() => slow.promise);
  await vi.advanceTimersByTimeAsync(1_000);
  await first.query(async () => report(2), { reusableSince: Date.now() });
  slow.resolve(report(1));
  assert.equal((await older).report.metrics[0]?.value, 1);

  const never = async () => assert.fail("a fresh report must be reused");
  assert.equal((await second.query(never)).report.metrics[0]?.value, 2);
  await vi.advanceTimersByTimeAsync(TTL_MS);
  assert.equal((await second.query(async () => report(3))).report.metrics[0]?.value, 3);
});

test("a failed refresh discards the shared report only when requested", async () => {
  const cache = await cacheProcess();
  const fail = async () => {
    throw new Error("unavailable");
  };
  await cache.query(async () => report(1));
  await assert.rejects(cache.query(fail, { reusableSince: Date.now() }), /unavailable/);
  assert.equal((await cache.query(fail)).report.metrics[0]?.value, 1);
  await assert.rejects(cache.query(fail, { reusableSince: Date.now(), discardOnFailure: true }), /unavailable/);
  assert.equal((await cache.query(async () => report(2))).report.metrics[0]?.value, 2);
});

test("a waiting process can cancel, time out, or recover the lock of a crashed process", async () => {
  vi.useFakeTimers();
  const first = await cacheProcess();
  const second = await cacheProcess();
  const slow = deferred<UsageReport>();
  const running = first.query(() => slow.promise);
  const controller = new AbortController();
  const never = async () => assert.fail("a waiting process must not send a request");
  const cancelled = assert.rejects(second.query(never, { signal: controller.signal }), { name: "AbortError" });
  const timedOut = assert.rejects(second.query(never, { deadlineAt: Date.now() + 1_000 }), /Timed out waiting/);
  controller.abort();
  await vi.advanceTimersByTimeAsync(1_200);
  await Promise.all([cancelled, timedOut]);
  slow.resolve(report(1));
  await running;

  const brief = deferred<UsageReport>();
  const releasing = first.query(() => brief.promise, { key: "brief" });
  const late = assert.rejects(
    second.query(never, { key: "brief", reusableSince: Date.now(), deadlineAt: Date.now() + 50 }),
    /Timed out waiting/,
  );
  brief.resolve(report(1));
  await releasing;
  await vi.advanceTimersByTimeAsync(200);
  await late;

  const crashed = `${cachePath}.other.lock`;
  mkdirSync(crashed);
  const old = new Date(Date.now() - 60_000);
  utimesSync(crashed, old, old);
  assert.equal((await second.query(async () => report(2), { key: "other" })).report.metrics[0]?.value, 2);
  assert.deepEqual(readdirSync(directory), ["pi-usage.cache.json"]);
});

test("the cache file is private and holds no credential", async () => {
  vi.stubGlobal("fetch", async () => routerResponse());
  const pi = await piProcess();
  await pi.emit("session_start");
  await vi.waitFor(() => assert.equal(pi.status(), "openrouter $75.00 left"));
  assert.doesNotMatch(readFileSync(cachePath, "utf8"), new RegExp(API_KEY, "u"));
  if (process.platform !== "win32") assert.equal(statSync(cachePath).mode & 0o777, 0o600);
  await pi.emit("session_shutdown");
});

test("a successful OpenRouter response cannot persist the API key in its label", async () => {
  const runtime = await usageApiRuntime();
  try {
    runtime.key(API_KEY);
    runtime.onFetch(async () => Response.json({ data: { label: API_KEY, usage: 25 } }));
    const result = await runtime.query({ refresh: true });
    assert.equal(result.status, "ready");
    assert.equal(result.report.metrics[0]?.value, 25);
    const path = join(runtime.directory, "pi-usage.cache.json");
    if (existsSync(path)) assert.ok(!readFileSync(path, "utf8").includes(API_KEY));
  } finally {
    await runtime.close();
  }
});

test.each(["API key", "Authorization header"])("HTTP whitespace on the %s cannot leak a key", async (source) => {
  const pi = await piProcess(
    source === "API key"
      ? { apiKey: `${API_KEY} ` }
      : { apiKey: "unused-key", headers: { Authorization: `  Bearer ${API_KEY}\t` } },
  );
  let sentKey: string | undefined;
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    sentKey = new Headers(init.headers).get("Authorization")?.replace(/^Bearer /, "");
    return Response.json({ data: { label: sentKey, limit: 100, limit_remaining: 75 } });
  });
  try {
    await pi.usage();
    assert.equal(sentKey, API_KEY);
    assert.match(pi.titles.join("\n"), /75\.00/);
    assert.ok(!readFileSync(cachePath, "utf8").includes(API_KEY));
  } finally {
    await pi.emit("session_shutdown");
  }
});

test("a report with a credential in a nested field is not shared", async () => {
  const cache = await cacheProcess();
  const secret = 'synthetic-"key';
  const sensitive = { ...report(1), notes: [`Account: ${secret}`] };
  assert.equal((await cache.query(async () => sensitive, { secrets: [secret] })).report, sensitive);
  const second = await cacheProcess();
  assert.equal((await second.query(async () => report(2))).report.metrics[0]?.value, 2);
});

test("a fresh cache entry with a null bucket is ignored and fetched again", async () => {
  vi.useFakeTimers();
  const first = await cacheProcess();
  await first.query(async () => report(1));
  const document = JSON.parse(readFileSync(cachePath, "utf8"), (key, value) => (key === "buckets" ? [null] : value));
  writeFileSync(cachePath, JSON.stringify(document));
  const second = await cacheProcess();
  assert.equal((await second.query(async () => report(2))).report.metrics[0]?.value, 2);
});

test.each([
  "not json",
  "[]",
  '{"version":2,"entries":{}}',
  '{"version":1,"entries":{"account":{"createdAt":1,"report":{}}}}',
])("an unusable cache file is replaced: %s", async (contents) => {
  writeFileSync(cachePath, contents);
  const cache = await cacheProcess();
  assert.equal((await cache.query(async () => report(1))).report.metrics[0]?.value, 1);
  assert.equal((await cache.query(async () => assert.fail())).report.metrics[0]?.value, 1);
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
  "usage still works when the cache directory is read-only",
  async () => {
    chmodSync(directory, 0o500);
    try {
      const cache = await cacheProcess();
      assert.equal((await cache.query(async () => report(1))).report.metrics[0]?.value, 1);
      assert.equal(existsSync(cachePath), false);
    } finally {
      chmodSync(directory, 0o700);
    }
  },
);

test("Retry-After accepts seconds and dates, with a 30-second minimum and a 5-minute default", () => {
  const now = Date.parse("2026-12-30T00:00:00Z");
  assert.equal(rateLimitRetryAt("600", now), now + 600_000);
  assert.equal(rateLimitRetryAt("Wed, 30 Dec 2026 00:10:00 GMT", now), now + 600_000);
  assert.equal(rateLimitRetryAt("1", now), now + 30_000);
  for (const value of [null, "", "0", "soon"]) assert.equal(rateLimitRetryAt(value, now), now + TTL_MS);
});
