import { createHash } from "node:crypto";
import { lstat, mkdir, unlink } from "node:fs/promises";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { dirname, join, resolve } from "node:path";
import { isFresh, QuoteCache, REQUEST_TIMEOUT_MS } from "./quote-cache.js";
import { fetchQuote, QuoteRequestTimeoutError, type QuoteSource, type TimedQuote } from "./quotes.js";
import { normalizeSymbols } from "./settings.js";

const VERSION = 1;
const SETUP_TIMEOUT_MS = 1_000;
const DIRECT_FALLBACK_RESERVE_MS = 2_000;
const MAX_FRAME_BYTES = 2048;

export function quoteEndpoint(agentDir: string): string | undefined {
  if (process.platform !== "darwin" && process.platform !== "linux") return undefined;
  const uid = process.getuid?.();
  if (uid === undefined) return undefined;
  const key = createHash("sha256").update(resolve(agentDir)).digest("hex").slice(0, 32);
  return join("/tmp", `pi-ticker-${uid}`, `v${VERSION}-${key}.sock`);
}

async function inspect(path: string) {
  const directory = await lstat(dirname(path));
  if (!directory.isDirectory() || directory.uid !== process.getuid?.() || (directory.mode & 0o077) !== 0) {
    throw new Error("Unsafe ticker directory");
  }
  const info = await lstat(path, { bigint: true }).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (info && (!info.isSocket() || Number(info.uid) !== process.getuid?.())) throw new Error("Unsafe ticker socket");
  return info;
}

function connect(path: string, signal: AbortSignal): Promise<Socket | undefined> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const socket = createConnection(path).unref();
    const abort = () => socket.destroy(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    socket.once("connect", () => {
      signal.removeEventListener("abort", abort);
      resolve(socket);
    });
    socket.once("error", (error: NodeJS.ErrnoException) => {
      signal.removeEventListener("abort", abort);
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(undefined);
      else reject(error);
    });
  });
}

function readFrame(socket: Socket, signal: AbortSignal): Promise<unknown> {
  signal.throwIfAborted();
  if (socket.destroyed) throw new Error("Ticker socket closed");
  return new Promise((resolve, reject) => {
    let data = Buffer.alloc(0);
    const abort = () => finish(signal.reason);
    const close = () => finish(new Error("Ticker disconnected"));
    const receive = (chunk: Buffer) => {
      if (data.length + chunk.length > MAX_FRAME_BYTES) return finish(new Error("Oversized ticker frame"));
      data = Buffer.concat([data, chunk]);
      if (data.includes(10)) finish(data.indexOf(10) === data.length - 1 ? undefined : new Error("Extra ticker data"));
    };
    function finish(error?: unknown) {
      signal.removeEventListener("abort", abort);
      socket.off("data", receive);
      socket.off("close", close);
      if (error) return reject(error);
      try {
        resolve(JSON.parse(data.toString("utf8")));
      } catch (cause) {
        reject(cause);
      }
    }
    signal.addEventListener("abort", abort, { once: true });
    socket.once("close", close);
    socket.on("data", receive);
  });
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid ticker frame");
  return value as Record<string, unknown>;
}

class Unavailable extends Error {}

function response(value: unknown, symbol: string): TimedQuote {
  const frame = record(value);
  if (frame.version !== VERSION || frame.symbol !== symbol) throw new Error("Mismatched ticker response");
  if (frame.unavailable === true) throw new Unavailable("Quote unavailable");
  const quote = record(frame.quote);
  const { fetchedAt } = frame;
  const { price, previousClose, currency, marketTime, change, changePercent } = quote;
  if (
    typeof fetchedAt !== "number" ||
    !Number.isSafeInteger(fetchedAt) ||
    !isFresh(fetchedAt, Date.now()) ||
    quote.symbol !== symbol ||
    typeof price !== "number" ||
    !Number.isFinite(price) ||
    typeof previousClose !== "number" ||
    !Number.isFinite(previousClose) ||
    previousClose === 0 ||
    change !== price - previousClose ||
    !Number.isFinite(change) ||
    changePercent !== (change / previousClose) * 100 ||
    !Number.isFinite(changePercent) ||
    (currency !== undefined && (typeof currency !== "string" || !/^(?:[A-Z]{3}|GBp)$/.test(currency))) ||
    (marketTime !== undefined && !Number.isSafeInteger(marketTime))
  )
    throw new Error("Invalid ticker response");
  return {
    fetchedAt,
    quote: {
      symbol,
      price,
      previousClose,
      change,
      changePercent,
      ...(currency ? { currency } : {}),
      ...(typeof marketTime === "number" ? { marketTime } : {}),
    },
  };
}

export class SharedQuotes implements QuoteSource {
  private readonly cache = new QuoteCache();
  private readonly lifetime = new AbortController();
  private readonly sockets = new Set<Socket>();
  private readonly path: string | undefined;
  private server?: Server;
  private starting?: Promise<void>;

  constructor(agentDir: string) {
    this.path = quoteEndpoint(agentDir);
  }

  async get(symbol: string, signal: AbortSignal, force = false): Promise<TimedQuote> {
    const request = AbortSignal.any([signal, this.lifetime.signal]);
    request.throwIfAborted();
    if (!this.path) return fetchQuote(symbol, request);
    if (this.server) return this.cache.get(symbol, request, force);
    let socket: Socket | undefined;
    try {
      const peer = AbortSignal.any([request, AbortSignal.timeout(REQUEST_TIMEOUT_MS - DIRECT_FALLBACK_RESERVE_MS)]);
      const setup = AbortSignal.any([peer, AbortSignal.timeout(SETUP_TIMEOUT_MS)]);
      await mkdir(dirname(this.path), { mode: 0o700, recursive: true });
      if (await inspect(this.path)) socket = await connect(this.path, setup);
      if (!socket) {
        this.starting ??= this.elect(this.path, setup).finally(() => {
          this.starting = undefined;
        });
        await this.starting;
        request.throwIfAborted();
        if (this.server) return this.cache.get(symbol, request, force);
        socket = await connect(this.path, setup);
      }
      if (!socket || (await readFrame(socket, setup)) !== VERSION) throw new Error("No compatible ticker peer");
      socket.write(`${JSON.stringify({ version: VERSION, symbol, force })}\n`);
      return response(await readFrame(socket, peer), symbol);
    } catch (error) {
      request.throwIfAborted();
      if (error instanceof Unavailable) throw error;
      return fetchQuote(symbol, request);
    } finally {
      socket?.destroy();
    }
  }

  private async elect(path: string, signal: AbortSignal): Promise<void> {
    const [{ processLock }, { BACKGROUND_CONTEXT, withAbortSignal }] = await Promise.all([
      import("@earendil-works/chord/workers/child"),
      import("@earendil-works/chord/context"),
    ]);
    const lock = await processLock(path, withAbortSignal(signal, BACKGROUND_CONTEXT));
    try {
      signal.throwIfAborted();
      if (this.server) return;
      const previous = await inspect(path);
      if (previous) {
        const existing = await connect(path, signal);
        if (existing) {
          existing.destroy();
          return;
        }
        const current = await inspect(path);
        if (current) {
          if (previous.ino !== current.ino || previous.dev !== current.dev) throw new Error("Ticker socket changed");
          signal.throwIfAborted();
          await unlink(path);
        }
      }
      signal.throwIfAborted();
      const server = createServer((socket) => void this.serve(socket));
      server.maxConnections = 128;
      try {
        await new Promise<void>((resolve, reject) => {
          server.on("error", reject);
          server.listen(path, resolve);
        });
        signal.throwIfAborted();
        this.server = server.unref();
      } catch (error) {
        server.close();
        throw error;
      }
    } finally {
      await lock.release();
    }
  }

  private async serve(socket: Socket): Promise<void> {
    socket.unref();
    this.sockets.add(socket);
    const peer = new AbortController();
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      this.sockets.delete(socket);
      peer.abort();
    });
    try {
      this.lifetime.signal.throwIfAborted();
      socket.write(`${VERSION}\n`);
      const { version, symbol, force } = record(await readFrame(socket, AbortSignal.timeout(SETUP_TIMEOUT_MS)));
      if (
        version !== VERSION ||
        typeof symbol !== "string" ||
        typeof force !== "boolean" ||
        normalizeSymbols([symbol], false)[0] !== symbol
      ) {
        throw new Error("Invalid ticker request");
      }
      const signal = AbortSignal.any([peer.signal, this.lifetime.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
      const result = await this.cache.get(symbol, signal, force).catch((error) => {
        if (signal.aborted || error instanceof QuoteRequestTimeoutError) throw error;
        return { unavailable: true };
      });
      if (!socket.destroyed) {
        socket.end(`${JSON.stringify({ version: VERSION, symbol, ...result })}\n`, () => socket.destroy());
      }
    } catch {
      socket.destroy();
    }
  }

  async close(): Promise<void> {
    this.lifetime.abort();
    this.cache.close();
    for (const socket of this.sockets) socket.destroy();
    if (this.server) {
      const server = this.server;
      this.server = undefined;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await this.starting?.catch(() => undefined);
  }
}
