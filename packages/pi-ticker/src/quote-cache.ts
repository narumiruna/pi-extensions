import { fetchQuote, QuoteRequestTimeoutError, type QuoteSource, type TimedQuote } from "./quotes.js";

export const POLL_INTERVAL_MS = 30_000;
export const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ENTRIES = 256;

interface Flight {
  controller: AbortController;
  promise: Promise<TimedQuote>;
  waiters: number;
}

export function isFresh(fetchedAt: number, now: number): boolean {
  return fetchedAt <= now && now - fetchedAt < POLL_INTERVAL_MS;
}

export class QuoteCache implements QuoteSource {
  private readonly entries = new Map<string, TimedQuote>();
  private readonly pending = new Map<string, Flight>();

  constructor(private readonly load = fetchQuote) {}

  get(symbol: string, signal: AbortSignal, force = false): Promise<TimedQuote> {
    signal.throwIfAborted();
    const entry = this.entries.get(symbol);
    if (!force && entry && isFresh(entry.fetchedAt, Date.now())) return Promise.resolve(entry);

    const flight = this.pending.get(symbol) ?? this.start(symbol);
    flight.waiters++;
    return new Promise((resolve, reject) => {
      const abort = () => {
        if (--flight.waiters === 0 && this.pending.get(symbol) === flight) {
          this.pending.delete(symbol);
          flight.controller.abort(signal.reason);
        }
        reject(signal.reason);
      };
      signal.addEventListener("abort", abort, { once: true });
      flight.promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  close(): void {
    for (const flight of this.pending.values()) flight.controller.abort();
    this.pending.clear();
    this.entries.clear();
  }

  private start(symbol: string): Flight {
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const promise = this.load(symbol, signal)
      .then((result) => {
        signal.throwIfAborted();
        const now = Date.now();
        for (const [key, value] of this.entries) {
          if (!isFresh(value.fetchedAt, now)) this.entries.delete(key);
        }
        this.entries.delete(symbol);
        if (this.entries.size >= MAX_ENTRIES) {
          const oldest = this.entries.keys().next();
          if (!oldest.done) this.entries.delete(oldest.value);
        }
        this.entries.set(symbol, result);
        return result;
      })
      .catch((error) => {
        if (timeout.aborted) throw new QuoteRequestTimeoutError();
        throw error;
      })
      .finally(() => {
        if (this.pending.get(symbol)?.controller === controller) this.pending.delete(symbol);
      });
    const flight = { controller, promise, waiters: 0 };
    this.pending.set(symbol, flight);
    return flight;
  }
}
