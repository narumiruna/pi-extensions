export class DeferredTurns {
  constructor(private readonly ttlMs: number) {}

  private readonly deferredTurns = new Set<string>();
  private preparingTurn = false;
  private deferredIdleSince?: number;

  queued(id: string, now: number): void {
    if (this.preparingTurn) this.deferredTurns.clear();
    this.preparingTurn = false;
    this.deferredIdleSince = now;
    this.deferredTurns.add(id);
  }

  beforeAgentStart(details?: unknown): void {
    if (!this.deferredTurns.size) return;
    if (isRecord(details) && isRecord(details.message) && typeof details.message.id === "string") {
      this.deferredTurns.delete(details.message.id);
    }
    this.preparingTurn = this.deferredTurns.size > 0;
  }

  agentStart(): void {
    this.preparingTurn = false;
    this.deferredIdleSince = undefined;
  }

  isIdle(idle: boolean, now: number): boolean {
    if (!idle) {
      this.deferredIdleSince = undefined;
      return false;
    }
    if (!this.deferredTurns.size) return true;
    this.deferredIdleSince ??= now;
    if (!this.preparingTurn && now - this.deferredIdleSince < this.ttlMs) return false;
    this.deferredTurns.clear();
    this.preparingTurn = false;
    return true;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
