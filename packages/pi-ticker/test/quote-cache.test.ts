import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { QuoteCache } from "../src/quote-cache.js";
import type { TimedQuote } from "../src/quotes.js";

const signal = new AbortController().signal;

function result(symbol: string, price = 110): TimedQuote {
  return {
    quote: { symbol, price, previousClose: 100, change: price - 100, changePercent: price - 100 },
    fetchedAt: Date.now(),
  };
}

afterEach(() => vi.restoreAllMocks());

test("freshness starts at success, not at lookup, and hits do not extend it", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  const load = vi.fn(async (symbol: string) => result(symbol));
  const cache = new QuoteCache(load);
  const first = await cache.get("NVDA", signal);
  now.mockReturnValue(30_999);
  assert.equal(await cache.get("NVDA", signal), first);
  now.mockReturnValue(31_000);
  assert.equal((await cache.get("NVDA", signal)).fetchedAt, 31_000);
  now.mockReturnValue(30_500);
  await cache.get("NVDA", signal);
  assert.equal(load.mock.calls.length, 3);
  cache.close();
  await cache.get("NVDA", signal);
  assert.equal(load.mock.calls.length, 4);
});

test("evicts the oldest result when the cache reaches its limit", async () => {
  const load = vi.fn(async (symbol: string) => result(symbol));
  const cache = new QuoteCache(load);
  for (let id = 0; id <= 256; id++) await cache.get(`S${id}`, signal);
  await cache.get("S1", signal);
  assert.equal(load.mock.calls.length, 257);
  await cache.get("S0", signal);
  assert.equal(load.mock.calls.length, 258);
});

test("forced reads skip completed entries but join a pending fetch; other symbols do not wait", async () => {
  const gate = Promise.withResolvers<TimedQuote>();
  const load = vi.fn(async (symbol: string) => result(symbol));
  const cache = new QuoteCache(load);
  await cache.get("NVDA", signal);
  load.mockImplementationOnce(() => gate.promise);
  const a = cache.get("NVDA", signal, true);
  const b = cache.get("NVDA", signal, true);
  assert.equal((await cache.get("MSFT", signal)).quote.symbol, "MSFT");
  gate.resolve(result("NVDA", 120));
  assert.equal(await a, await b);
  assert.equal((await cache.get("NVDA", signal)).quote.price, 120);
  assert.equal(load.mock.calls.length, 3);
});

test("one cancelled waiter leaves the fetch alive; last cancellation prevents late cache writes", async () => {
  const gate = Promise.withResolvers<TimedQuote>();
  const load = vi.fn(async (symbol: string, _signal: AbortSignal) => result(symbol, 120));
  load.mockImplementationOnce(() => gate.promise);
  const cache = new QuoteCache(load);
  const a = new AbortController();
  const b = new AbortController();
  const first = cache.get("NVDA", a.signal);
  const second = cache.get("NVDA", b.signal);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(load.mock.calls[0][1].aborted, false);
  b.abort();
  await assert.rejects(second, { name: "AbortError" });
  assert.equal(load.mock.calls[0][1].aborted, true);
  const replacement = await cache.get("NVDA", signal);
  gate.resolve(result("NVDA", 90));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await cache.get("NVDA", signal), replacement);
  assert.equal(load.mock.calls.length, 2);
});

test("a cancelled caller does not affect the response to a second caller; failures can retry", async () => {
  const load = vi.fn(async (symbol: string) => result(symbol));
  const cache = new QuoteCache(load);
  const a = new AbortController();
  const first = cache.get("NVDA", a.signal);
  const second = cache.get("NVDA", signal);
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await second).quote.price, 110);
  load.mockRejectedValueOnce(new Error("unavailable"));
  await assert.rejects(cache.get("SPY", signal), /unavailable/);
  await cache.get("SPY", signal);
  assert.equal(load.mock.calls.length, 3);
});
