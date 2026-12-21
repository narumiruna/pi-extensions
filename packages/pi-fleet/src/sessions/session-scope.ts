import type { FleetDebugFields, FleetDebugLog } from "../diagnostics/log-fields.js";
import type { FleetHost } from "../pi/host-types.js";
import { terminalCheckFailure } from "../terminals/registry.js";

export class SessionScope {
  private readonly controller = new AbortController();
  private readonly ownedTasks = new Set<Promise<unknown>>();
  private closing?: Promise<void>;
  debugLog?: FleetDebugLog;

  constructor(readonly host: FleetHost) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  isCurrent(owner: object): boolean {
    return this.host.owner === owner && !this.signal.aborted;
  }

  assertCurrent(owner: object = this.host.owner): void {
    if (!this.isCurrent(owner)) throw staleError();
  }

  operation(signal?: AbortSignal): AbortSignal {
    return signal ? AbortSignal.any([signal, this.signal]) : this.signal;
  }

  close(leave: () => Promise<void>): Promise<void> {
    this.closing ??= this.cleanup(leave);
    return this.closing;
  }

  private async cleanup(leave: () => Promise<void>) {
    this.controller.abort();
    this.debugLog = undefined;
    try {
      await leave();
    } finally {
      while (this.ownedTasks.size) await Promise.allSettled([...this.ownedTasks]);
      this.host.status();
    }
  }

  async observe<T>(
    event: Parameters<FleetDebugLog>[0],
    signal: AbortSignal | undefined,
    operation: (trace: FleetDebugFields) => Promise<T>,
  ): Promise<T> {
    const trace: FleetDebugFields = {};
    const log = this.debugLog;
    if (!log) return operation(trace);
    const started = performance.now();
    try {
      return await operation(trace);
    } catch (error) {
      trace.outcome ??=
        signal?.aborted || (error instanceof Error && error.name === "AbortError") ? "cancelled" : "failed";
      if (trace.outcome === "failed" && (trace.phase === "preflight" || trace.phase === "terminal_resolution")) {
        trace.reason = terminalCheckFailure(error);
      }
      throw error;
    } finally {
      if (log === this.debugLog) log(event, trace, performance.now() - started);
    }
  }

  track<T>(task: Promise<T>): Promise<T> {
    this.ownedTasks.add(task);
    void task.then(
      () => this.ownedTasks.delete(task),
      () => this.ownedTasks.delete(task),
    );
    return task;
  }
}

export function throwIfAborted(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw abortError(message);
}

export function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function staleError(): Error {
  return new Error("Pi Fleet session is stale");
}
