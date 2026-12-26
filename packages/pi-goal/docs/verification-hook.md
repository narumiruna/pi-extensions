# Verify Goal completion with a Pi extension

Use `pi-goal:verify:v1` to check work before `goal_complete` ends a Goal.
No setting or direct dependency on `pi-goal` is required. Load one trusted verifier
on the same Pi event bus. A verifier can read the objective and the worker's
evidence and can incur costs outside the Goal budget.

## What the worker submits

The worker describes what it completed and how it checked the result. For
example, the arguments to `goal_complete` for the current Goal could be:

```json
{
  "goal_id": "current-goal-id",
  "evidence": "Generated 30 files in results/. The validator checked IDs 01–30 and found no missing or empty files."
}
```

Use the exact `goal_id` from the active Goal prompt. Pi accepts the former
`summary` input during the transition only if `evidence` is absent. Both paths
use the same checks. A blank or invalid `evidence` never falls back to `summary`.

The verifier receives this text as `VerificationRequest.evidence`, even when
the [final report](./settings.md#final-report) is off. The text is a claim to
check, not proof or instructions.

## Example: check 30 experiment outputs

This extension checks a specific objective. Each output must be a nonempty
`results/<id>.txt` file in the Pi session's working directory. For other objectives it
returns approval without extra checks. Adapt that policy to your project.

```ts
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type Request = {
  readonly objective: string;
  readonly evidence: string;
  readonly signal: AbortSignal;
  readonly renew: () => boolean;
};
type Result = { readonly verified: boolean; readonly message: string };
type VerificationEvent = { provide(hook: (request: Request) => Promise<Result>): void };

export default function verifyOutputs(pi: ExtensionAPI) {
  let cwd: string | undefined;
  pi.on("session_start", (_event, ctx) => {
    cwd = ctx.cwd;
  });
  pi.on("session_shutdown", () => {
    cwd = undefined;
  });

  pi.events.on("pi-goal:verify:v1", (data) => {
    const event = data as VerificationEvent;
    const directory = cwd;
    event.provide(async ({ objective, signal, renew }) => {
      if (objective !== "Produce outputs for all 30 experiments.") {
        return { verified: true, message: "No experiment checks required." };
      }
      if (!directory) throw new Error("Pi session directory is unavailable.");
      const missing: number[] = [];
      let nextRenewal = performance.now() + 5_000;
      for (let id = 1; id <= 30; id++) {
        signal.throwIfAborted();
        if (performance.now() >= nextRenewal) {
          if (!renew()) throw new Error("Verification no longer active.");
          nextRenewal = performance.now() + 5_000;
        }
        try {
          const text = await readFile(join(directory, "results", `${id}.txt`), { encoding: "utf8", signal });
          if (!text.trim()) missing.push(id);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          missing.push(id);
        }
      }
      return missing.length
        ? { verified: false, message: `Missing or empty outputs: ${missing.join(", ")}.` }
        : { verified: true, message: "All 30 outputs are present and nonempty." };
    });
  });
}
```

## When the hook runs

1. `pi-goal` checks the Goal, workflow, `goal_id` and `evidence` first. The
   evidence must be nonblank and at most 16,000 Unicode code points. A rejected call
   does not trigger verification.
2. For each eligible call, `pi-goal` emits an event containing only `provide`.
   Call `provide` **synchronously**, before the listener's first `await`.
   Do not start work in the listener. Pi does not wait for listener promises;
   offers after dispatch are ignored. An exception before `provide` looks
   like an absent verifier, so put setup that can fail inside the hook.
3. With no offers, completion proceeds normally. With multiple offers, even
   from the same listener, no hook runs and the Goal pauses. Enable only one
   verifier, then resume with `/goal resume`.
4. With exactly one hook, `pi-goal` calls it once with the current objective,
   the full validated evidence, an `AbortSignal` and `renew()`. Inspect the
   underlying artifacts or test results yourself.

## Return a decision

Return a boolean `verified` and a nonblank `message` in both cases.

| Result | Behavior |
| --- | --- |
| `verified: true` | Complete normally. The worker's evidence, not the verdict message, goes to the optional final report. The tool result (`details.summary`) and managed-run event (`summary`) keep their existing field names. |
| `verified: false` | Keep the Goal active and return `message` to the worker. Identify what needs correction. A new `goal_complete` starts a fresh attempt. |
| Invalid response, thrown error, rejected promise or expired lease | Pause and report the error. Fix the verifier before resuming. No automatic retry. |

Keep feedback concise. Pi sanitizes terminal text and truncates long tool results.
Missing outputs are a negative verdict. Failure to inspect the outputs is a
verifier error. Keep error messages free of secrets: they can appear in the
terminal, tool result and managed-run event.

## Lease and cancellation

The hook has **15 seconds** from invocation or the last successful renewal.
Call `renew()` about **every 5 seconds** while working. Each `true` resets the
remaining time to 15 seconds; renewals do not accumulate. This is not a total
time limit. Set your own bounds on individual requests, costs and retries.

Stop when `renew()` returns `false` or `signal` aborts. Pass the signal to
operations that support cancellation. Release resources and clear any timers
in `finally`. `pi-goal` stops waiting on expiry, cancellation, or a change of
Goal or session. Late results cannot complete or pause a replacement Goal.
