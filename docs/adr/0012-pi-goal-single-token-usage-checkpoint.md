# ADR: Keep one token usage checkpoint per Pi Goal session manager

## Status

Accepted and implemented in commit `7c23a35b`.

## Context

Pi Goal reads cumulative assistant token usage to enforce its budget. The
original implementation scanned the full active branch at each tool completion,
even when only a few entries had been added. This made routine bookkeeping more
expensive as sessions grew.

The first optimization cached the cumulative total at each visited entry. This
avoided repeated scans, including when revisiting cached history, but retained
cache state in proportion to the number of entries visited. The goal was to make
routine appends cheaper without keeping a second index of session history or
changing token totals, budget enforcement, or when Goal state is saved.

## Decision

Keep only the latest processed entry and its cumulative token total for each
session manager. Pi's public session API treats entries as append-only. When the
branch extends the checkpoint, sum only the new entries. Match the checkpoint by
entry object, not by ID alone, because a reload can reuse entry IDs.

If the checkpoint is not on the active branch, recount that branch and replace
it. Keep the full recount for hosts that only provide branch access. Sum entries
from root to leaf to preserve rounding and safe-integer saturation.

## Alternatives

- **Always recount the full branch.** This needs no cache, but repeats work on
  routine appends in long sessions. Keep it as the reference and fallback.
- **Cache a cumulative total per entry.** This makes revisits to cached entries
  cheaper, but retained cache state grows with session history. The chosen
  design trades faster branch revisits for constant retained cache state per
  session manager while keeping ordinary appends incremental.

## Verification

The [accounting tests](../../packages/pi-goal/test/accounting.test.ts) check that
append work depends on new entries rather than branch length. They also compare
totals with the full recount across branch changes and check that reused entry
IDs after a reload do not produce stale totals.
