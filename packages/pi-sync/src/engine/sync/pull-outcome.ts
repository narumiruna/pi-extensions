export type PullOutcome = "not-applied" | "applied" | "unknown";

export class PullOutcomeError extends Error {
  constructor(
    readonly outcome: PullOutcome,
    detail: string,
    cause: unknown,
  ) {
    const summary: Record<PullOutcome, string> = {
      "not-applied": "Pull stopped before applying local files.",
      applied: "Local snapshot was applied, but final bookkeeping failed.",
      unknown: "Local apply did not finish; its outcome is not verified. Keep the journal and backups.",
    };
    super(`${summary[outcome]} ${detail}`.trimEnd(), { cause });
  }
}
