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

[ADRs 0014–0044](./adr/) record the design decisions. [#2305](https://github.com/narumiruna/pi-extensions/issues/2305)
tracks why Kit and Notes still position the cursor explicitly on older Pi TUI
versions. The baseline records which comments remain, not why they remain.
