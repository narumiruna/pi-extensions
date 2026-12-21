# ADR: Bound Git command output by the query and reject incomplete records

## Status

Accepted.

## Context

Worktree and GitHub PR commands have different output sizes. A metadata
request may return one path, ref, object ID, boolean, or commit summary.
Status and inventory can include every path in a repository. A pull request
can have many checks and reviews even when the separate count query only
returns two numbers. Progress and hook diagnostics also consume buffer space.

## Decision

Set the combined stdout and stderr budget per operation. Use smaller limits
for metadata and counts, larger limits for record lists and PR details, and
a distinct budget for mutation diagnostics. Do not parse mutation progress
as an inventory.

Check for truncation even with an injected executor. Discard incomplete data
before parsing it or interpreting a nonzero exit as a supported fallback.
For example, a partial list must not authorize worktree removal.

Worktree's [sparse-checkout check](../../packages/pi-worktree/src/git.ts)
needs NUL-delimited paths on stdin, which Pi's executor cannot supply.
Spawn Git directly with separate arguments and a pipe. Apply the same
output checks before falling back on an older Git without `check-rules`.
On a nonzero exit, retain every flag rather than guessing which paths
Git manages. [#2354](https://github.com/narumiruna/pi-extensions/issues/2354)
tracks the executor requirement.

## Consequences

Very large queries can fail or leave status unavailable instead of displaying
partial results. See the [Worktree executor tests](../../packages/pi-worktree/test/git-exec.test.ts),
[status tests](../../packages/pi-worktree/test/status.test.ts) and
[PR query tests](../../packages/pi-github-pr/test/exec-output.test.ts).
