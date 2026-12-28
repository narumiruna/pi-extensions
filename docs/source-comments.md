# Source comment ratchet

Do not add JavaScript, TypeScript, or CSS comments in `packages/*/src/`.
The [source comment check](../scripts/check-source-comments.mjs) runs in local
pre-commit, not CI.

Run these commands from the repository root:

```bash
prek run check-source-comments --all-files
node scripts/check-source-comments.mjs --list packages/pi-ticker/src
node scripts/check-source-comments.mjs --prune
```

Use `--list` to inspect comments before deleting them. Use `--prune` after
removal and stage the baseline with the source changes. For a review against
another commit, run `node scripts/check-source-comments.mjs --base <commit>`.

In a trusted Pi checkout, `/delete-comment [source path]` reviews the entire
scope in one run. For example, `/delete-comment packages/pi-starship/` reviews
all source comments in that package. Without a path, the command covers all
`packages/*/src/` directories.

The [prompt](../.pi/prompts/delete-comment.md) defaults to removal, including
internal JSDoc. Delete stale text and explanations already clear from code or
tests. Normal compatibility handling, defensive checks and possible future
simplifications do not need issues. Track a workaround only when a specific
problem still needs a fix. Reuse an existing issue, group cases that share
a fix, and describe the trigger, impact and verification. Draft locally
only if no issue covers the problem and filing is not authorized.

Check [ADRs](./adr/) for architectural decisions before removing rationale.
Reuse an ADR unchanged if it already explains the decision. Otherwise, add
only the missing rationale. Create a new ADR only for a distinct, durable
decision not yet covered. Use `Supersedes` if it replaces an earlier decision.
Local implementation details do not need an ADR. Keep required
notices, directives, type annotations and irreplaceable public API text.
For uncertain cases, report the specific risk and missing evidence.
The check does not decide what is safe to delete. If code needs
a new directive or notice to work or to meet a legal obligation, raise it for an
explicit policy review rather than removing it or silently expanding the
baseline.

## First batch

| Package | Removed | Disposition |
| --- | ---: | --- |
| Cache Hit Monitor | 4 | Removed redundant rendering wording and preserved lifecycle and display rationale in [its ADR](./adr/0005-pi-cache-hit-monitor-confirmed-usage.md). |
| Ticker | 4 | Dropped the stale parity claim, moved the UI choice to [its ADR](./adr/0006-pi-ticker-mode-specific-reorder.md), and filed [#1983](https://github.com/narumiruna/pi-extensions/issues/1983) for the shortcut workaround. |
| Tool | 3 | Moved exposure, keyboard access, and width rationale to [its ADR](./adr/0007-pi-tool-available-tools-widget.md). |

## Package-wide review

The review covered all 2,104 comments under `packages/*/src/`.
[Starship](https://github.com/narumiruna/pi-extensions/pull/2304) accounted
for 184 removals and the other packages for 773. The 1,147 retained comments
include API contracts, tool directives, safety warnings, and compatibility
notes without a verified replacement.

[ADRs 0014–0044](./adr/) record the design decisions. [#2305](https://github.com/narumiruna/pi-extensions/issues/2305)
tracks why Kit and Notes still position the cursor explicitly on older Pi TUI
versions. The baseline records which comments remain, not why they remain.

## Follow-up review

Starting from `7b45372c2`, the ratchet found 1,124 comments in 311 of
1,113 source files. The review removed 180 comments from 82 files, saving
199 comment-only lines. It retained 944 comments:

| Reason | Comments |
| --- | ---: |
| Biome directives, JavaScript types and API tags | 81 |
| API and implementation documentation | 267 |
| Lifecycle, cancellation and ordering | 207 |
| Platform and provider compatibility, protocol details and sources | 188 |
| Safety, data integrity and resource limits | 160 |
| Input and display constraints | 41 |

[ADRs 0045–0049](./adr/) and updates to earlier decisions preserve the
rationale. The workarounds remain in place. Follow-up issues track
[native settings hints](https://github.com/narumiruna/pi-extensions/issues/2352),
[compact pointer routing](https://github.com/narumiruna/pi-extensions/issues/2353)
and [Git stdin support](https://github.com/narumiruna/pi-extensions/issues/2354).

## Review from `1015d8482`

The ratchet parsed all 1,085 source files. Of 931 comments in 280 files,
the review removed 168 from 58 files: three redundant descriptions, one
stale Inline example and 164 explanations covered by [ADRs](./adr/).
One removal was inline, so comment-only lines fell from 1,009 to 842.

| Reason for retaining comments | Comments |
| --- | ---: |
| API and implementation contracts | 260 |
| Safety, resource limits, lifecycle and ordering | 227 |
| Compatibility, protocols, input and display constraints | 196 |
| Directives, JavaScript types and API tags | 80 |
| **Total** | **763** |

[Issue #2352](https://github.com/narumiruna/pi-extensions/issues/2352)
tracks the Files settings hint workaround. This pass kept the LSP diagnostic
timing and Notes keyboard fallback comments pending issue coverage.

The [next review](./verification/source-comment-review.md) classified both
as compatibility handling, not outstanding defects. It removed 678 of the
remaining 763 comments and lists each retention by file, line and reason.
