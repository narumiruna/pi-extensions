import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { processLock, processLockState } from "@earendil-works/chord/workers/child";
import { afterEach, test, vi } from "vitest";
import { QuoteCache } from "../src/quote-cache.js";
import { quoteEndpoint, SharedQuotes } from "../src/quote-ipc.js";
import { fetchQuotes, QuoteRequestTimeoutError } from "../src/quotes.js";

const ipc = test.runIf((process.platform === "darwin" || process.platform === "linux") && process.getuid !== undefined);
const signal = new AbortController().signal;
const cleanup: Array<() => Promise<unknown>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  vi.unstubAllGlobals();
});

function yahoo(price = 110) {
  return Response.json({ chart: { result: [{ meta: { regularMarketPrice: price, previousClose: 100 } }] } });
}

test.for(["win32", "freebsd"])("%s uses direct requests even if a UID is available", async (platform) => {
  const agent = join(tmpdir(), randomUUID());
  const fetchMock = vi.fn(async () => yahoo());
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("process", { ...process, platform, getuid: () => 1000 });
  assert.equal(quoteEndpoint(agent), undefined);
  const source = new SharedQuotes(agent);
  cleanup.push(() => source.close());
  for (let i = 0; i < 2; i++) assert.equal((await source.get("NVDA", signal)).quote.price, 110);
  assert.equal(fetchMock.mock.calls.length, 2);
});

function fixture() {
  const agent = join(tmpdir(), randomUUID());
  const path = quoteEndpoint(agent);
  assert.ok(path);
  const leader = new SharedQuotes(agent);
  const client = new SharedQuotes(agent);
  const fetchMock = vi.fn<typeof fetch>(async () => yahoo());
  vi.stubGlobal("fetch", fetchMock);
  cleanup.push(
    () => leader.close(),
    () => client.close(),
  );
  return { path, leader, client, fetchMock };
}

async function listen(path: string, handle: (socket: Socket) => void) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const server = createServer(handle);
  server.listen(path);
  await once(server, "listening");
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
}

ipc("agent directories are isolated and normal reads do not need Chord's lock", async () => {
  const { path, leader, client, fetchMock } = fixture();
  const other = new SharedQuotes(join(tmpdir(), randomUUID()));
  cleanup.push(() => other.close());
  const initial = await leader.get("BTC-USD", signal);
  assert.equal(await processLockState(path, BACKGROUND_CONTEXT), "free");
  assert.equal((await lstat(dirname(path))).mode & 0o077, 0);
  const lock = await processLock(path, BACKGROUND_CONTEXT);
  try {
    assert.deepEqual(await client.get("BTC-USD", signal), initial);
    assert.equal(fetchMock.mock.calls.length, 1);
    await other.get("BTC-USD", signal);
    assert.equal(fetchMock.mock.calls.length, 2);
    fetchMock.mockImplementationOnce(async () => yahoo(115));
    const forced = await client.get("BTC-USD", signal, true);
    assert.equal(forced.quote.price, 115);
    assert.deepEqual(await leader.get("BTC-USD", signal), forced);
    assert.equal(fetchMock.mock.calls.length, 3);
  } finally {
    await lock.release();
  }
});

ipc("never treats a Yahoo failure as a transport failure or caches it", async () => {
  const { leader, client, fetchMock } = fixture();
  await leader.get("NVDA", signal);
  fetchMock.mockImplementationOnce(async () => new Response(null, { status: 503 }));
  const results = await fetchQuotes(["MSFT", "NVDA"], signal, client);
  assert.match(results[0].error ?? "", /unavailable/i);
  assert.equal(results[1].quote?.price, 110);
  assert.equal(fetchMock.mock.calls.length, 2);
  assert.equal((await client.get("MSFT", signal)).quote.price, 110);
  assert.equal(fetchMock.mock.calls.length, 3);
});

ipc("client disconnect aborts only its own wait and releases the last outstanding fetch", async () => {
  const { leader, client, fetchMock } = fixture();
  await leader.get("NVDA", signal);
  const pending = Promise.withResolvers<Response>();
  fetchMock.mockImplementationOnce(() => pending.promise);
  const controller = new AbortController();
  const remote = client.get("AAPL", controller.signal);
  await vi.waitFor(() => assert.equal(fetchMock.mock.calls.length, 2));
  const local = leader.get("AAPL", signal);
  controller.abort();
  await assert.rejects(remote, { name: "AbortError" });
  pending.resolve(yahoo());
  assert.equal((await local).quote.price, 110);
  assert.equal(fetchMock.mock.calls.length, 2);

  const timeout = new AbortController();
  fetchMock.mockImplementationOnce(
    (_input, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }),
  );
  const reading = fetchQuotes(["MSFT"], timeout.signal, client);
  await vi.waitFor(() => assert.equal(fetchMock.mock.calls.length, 3));
  timeout.abort(new QuoteRequestTimeoutError());
  assert.equal((await reading)[0].error, "Quote request timed out.");
  await vi.waitFor(() => assert.ok(fetchMock.mock.calls[2][1]?.signal?.aborted));
  assert.equal(fetchMock.mock.calls.length, 3);
});

ipc("a leader shutting down during a fetch lets the client finish with one direct request", async () => {
  const { leader, client, fetchMock } = fixture();
  await leader.get("NVDA", signal);
  fetchMock.mockImplementationOnce(
    (_input, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      }),
  );
  const reading = client.get("AAPL", AbortSignal.timeout(3000));
  await vi.waitFor(() => assert.equal(fetchMock.mock.calls.length, 2));
  await leader.close();
  assert.equal((await reading).quote.price, 110);
  assert.equal(fetchMock.mock.calls[1][1]?.signal?.aborted, true);
  assert.equal(fetchMock.mock.calls.length, 3);
});

for (const force of [false, true]) {
  ipc(`a late joiner can fetch directly when the shared request times out (force=${force})`, async () => {
    const { leader, client, fetchMock } = fixture();
    await leader.get("NVDA", signal);
    const expired = new AbortController();
    const timer = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(expired.signal);
    const reads = vi.spyOn(QuoteCache.prototype, "get");
    try {
      fetchMock.mockImplementationOnce(
        (_input, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), {
              once: true,
            });
          }),
      );
      const original = assert.rejects(leader.get("AAPL", signal), QuoteRequestTimeoutError);
      const deadline = AbortSignal.timeout(1500);
      const late = client.get("AAPL", deadline, force);
      await vi.waitFor(() => assert.equal(reads.mock.calls.length, 2));
      assert.equal(fetchMock.mock.calls.length, 2);
      expired.abort(new DOMException("Timed out", "TimeoutError"));
      await original;
      assert.equal((await late).quote.price, 110);
      assert.equal(fetchMock.mock.calls.length, 3);
      assert.equal(deadline.aborted, false);
    } finally {
      reads.mockRestore();
      timer.mockRestore();
    }
  });

  ipc(`a peer that stalls after the greeting leaves time for a direct read (force=${force})`, async () => {
    const { path, client, fetchMock } = fixture();
    const stalled = new AbortController();
    const deadline = AbortSignal.timeout(1500);
    const timeout = AbortSignal.timeout;
    const timer = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => (ms === 8_000 ? stalled.signal : timeout(ms)));
    try {
      await listen(path, (socket) => {
        socket.write("1\n");
        socket.once("data", () => stalled.abort());
      });
      const result = await client.get("NVDA", deadline, force);
      assert.ok(stalled.signal.aborted);
      assert.equal(result.quote.price, 110);
      assert.equal(fetchMock.mock.calls.length, 1);
      assert.equal(fetchMock.mock.calls[0][1]?.signal?.aborted, false);
      assert.equal(deadline.aborted, false);
    } finally {
      timer.mockRestore();
    }
  });
}

ipc("a contended lock respects cancellation and otherwise falls back within the cycle budget", async () => {
  const { path, client, fetchMock } = fixture();
  const lock = await processLock(path, BACKGROUND_CONTEXT);
  try {
    await assert.rejects(client.get("NVDA", AbortSignal.timeout(25)), { name: "TimeoutError" });
    assert.equal(fetchMock.mock.calls.length, 0);
    const deadline = AbortSignal.timeout(3000);
    assert.equal((await client.get("NVDA", deadline)).quote.price, 110);
    assert.equal(fetchMock.mock.calls.length, 1);
    assert.ok(!deadline.aborted);
    await assert.rejects(lstat(path), { code: "ENOENT" });
  } finally {
    await lock.release();
  }
});

ipc("never removes or writes through a foreign entry at the endpoint", async () => {
  const { path, client, fetchMock } = fixture();
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, "keep", { flag: "wx" });
  cleanup.push(() => rm(path, { force: true }));
  await client.get("NVDA", signal);
  assert.equal(await readFile(path, "utf8"), "keep");
  await rm(path);
  await symlink(`${path}.missing`, path);
  await client.get("NVDA", signal);
  assert.ok((await lstat(path)).isSymbolicLink());
  assert.equal(fetchMock.mock.calls.length, 2);
});

ipc("an unresponsive listener is never unlinked or replaced", async () => {
  const { path, client, fetchMock } = fixture();
  await listen(path, (socket) => socket.resume());
  const before = await lstat(path);
  assert.equal((await client.get("NVDA", signal)).quote.price, 110);
  assert.equal(fetchMock.mock.calls.length, 1);
  assert.equal((await lstat(path)).ino, before.ino);
});

ipc("malformed, oversized, wrong-version, stale and mismatched replies trigger a direct read", async () => {
  const { path, client, fetchMock } = fixture();
  const quote = { symbol: "NVDA", price: 150, previousClose: 100, change: 50, changePercent: 50 };
  const frame = { version: 1, symbol: "NVDA", fetchedAt: Date.now(), quote };
  const replies = [
    "invalid",
    "a".repeat(3000),
    ...[
      { ...frame, version: 2 },
      { ...frame, symbol: "AAPL" },
      { ...frame, quote: { ...quote, symbol: "AAPL" } },
      { ...frame, fetchedAt: Date.now() - 30_000 },
      { ...frame, fetchedAt: Date.now() + 30_000 },
      { ...frame, quote: { ...quote, price: "150" } },
      { ...frame, quote: { ...quote, previousClose: 0 } },
    ].map((reply) => JSON.stringify(reply)),
  ];
  const count = replies.length;
  await listen(path, (socket) => {
    socket.write("1\n");
    socket.once("data", () => socket.end(`${replies.shift()}\n`));
  });
  for (let i = 0; i < count; i++) assert.equal((await client.get("NVDA", signal)).quote.price, 110);
  assert.equal(fetchMock.mock.calls.length, count);
  assert.equal(replies.length, 0);
});

ipc("invalid requests cannot start a Yahoo fetch", async () => {
  const { path, leader, fetchMock } = fixture();
  await leader.get("NVDA", signal);
  for (const request of [
    { version: 2, symbol: "AAPL", force: true },
    { version: 1, symbol: "../SPY", force: false },
    { version: 1, symbol: "AAPL MSFT", force: false },
    { version: 1, symbol: "AAPL", force: 1 },
    { version: 1, symbol: "A".repeat(3000), force: true },
  ]) {
    const socket = createConnection(path);
    await once(socket, "data");
    socket.write(`${JSON.stringify(request)}\n`);
    await once(socket, "close");
  }
  assert.equal(fetchMock.mock.calls.length, 1);
});
