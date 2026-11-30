import { AsyncRefreshController } from "./refresh-controller.js";

const POLL_INTERVAL_MS = 60_000;
const MAX_TIMER_DELAY_MS = 2_147_483_647;

interface ReviewRefreshOptions<Input, Snapshot> {
  read(input: Input, signal: AbortSignal): Promise<Snapshot | undefined>;
  equal(left: Snapshot | undefined, right: Snapshot | undefined): boolean;
  onChange(): void;
}

export class ReviewRefresh<Input extends object, Snapshot extends { readonly expiresAt?: number }> {
  private readonly controller: AsyncRefreshController<Input, Snapshot | undefined>;
  private input: Input | undefined;
  private generation = 0;
  private poll: ReturnType<typeof setInterval> | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private snapshot: Snapshot | undefined;

  constructor(options: ReviewRefreshOptions<Input, Snapshot>) {
    this.controller = new AsyncRefreshController({
      read: options.read,
      equal: options.equal,
      publish: (snapshot) => {
        this.snapshot = snapshot;
        this.scheduleExpiry(snapshot, options.onChange);
        options.onChange();
      },
    });
  }

  get current(): Snapshot | undefined {
    return this.snapshot;
  }

  start(input: Input | undefined): void {
    this.stop();
    if (!input) return;
    this.input = input;
    const generation = this.generation;
    this.controller.start(generation);
    this.poll = setInterval(() => {
      if (this.generation === generation) this.request();
    }, POLL_INTERVAL_MS);
    this.poll.unref();
  }

  request(): void {
    if (this.input) this.controller.request(this.input);
  }

  stop(): void {
    ++this.generation;
    this.input = undefined;
    this.controller.stop();
    clearInterval(this.poll);
    clearTimeout(this.expiry);
    this.poll = undefined;
    this.expiry = undefined;
    this.snapshot = undefined;
  }

  private scheduleExpiry(snapshot: Snapshot | undefined, onChange: () => void): void {
    clearTimeout(this.expiry);
    this.expiry = undefined;
    if (snapshot?.expiresAt === undefined) return;
    const delay = snapshot.expiresAt - Date.now();
    if (delay <= 0) {
      this.snapshot = undefined;
      this.controller.clear();
      return;
    }
    const generation = this.generation;
    this.expiry = setTimeout(
      () => {
        if (this.generation !== generation || this.snapshot !== snapshot) return;
        this.scheduleExpiry(snapshot, onChange);
        if (this.snapshot === undefined) onChange();
      },
      Math.min(delay, MAX_TIMER_DELAY_MS),
    );
    this.expiry.unref();
  }
}
