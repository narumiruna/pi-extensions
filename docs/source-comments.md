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

Delete all verified redundant or stale comments. Track confirmed workarounds
in issues and move durable rationale into [ADRs](./adr/). Review notices,
compiler and bundler directives, and published API documentation before
removing them; the check does not decide what is safe to delete. If code needs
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

This review produced [ADRs 0014–0044](./adr/).
[#2305](https://github.com/narumiruna/pi-extensions/issues/2305)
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

This review produced [ADRs 0045–0049](./adr/) and updated earlier decisions.
Two records now combine decisions from both reviews:

- [ADR 0050: TUI input](./adr/0050-reachable-tui-controls.md) combines 0029, 0043 and 0045.
- [ADR 0051: Request history](./adr/0051-model-visible-request-history.md) combines 0024, 0025 and 0047.

The workarounds remain in place. Follow-up issues track
[native settings hints](https://github.com/narumiruna/pi-extensions/issues/2352),
[compact pointer routing](https://github.com/narumiruna/pi-extensions/issues/2353)
and [Git stdin support](https://github.com/narumiruna/pi-extensions/issues/2354).
