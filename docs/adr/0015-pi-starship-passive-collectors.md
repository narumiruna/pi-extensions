# ADR: Keep Starship metadata collection separate from rendering

## Status

Accepted.

## Context

Drawing a footer or preview can happen many times per command. A preview can
also enable commands or network requests that the user has not approved.
Unconditional periodic redraws caused work even on idle sessions ([#1237](https://github.com/narumiruna/pi-extensions/issues/1237)).

## Decision

Only applied settings start collectors. Render previews from available snapshots;
without a custom footer provider, do not start probes to fill missing data.
Allow one active read and keep only the latest pending request per refresh
controller. Publish only current, changed results. A clock or its visibility
range can change without a new snapshot. Reuse the last frame's session data
and request a redraw only if the clock changes the rendered lines.

Bound reads and reject truncated output rather than parse partial Git records
or pull request JSON. Read virtual files through EOF with one overflow byte:
procfs can report zero length and sysfs a nominal page size. For Kubernetes
detection, use the bounded directory listing without following symlinks.
Permission checks already follow links, so a read-only indicator needs no
realpath probe. Unknown permissions do not mean read-only.

Avoid side effects from discovery. Do not infer Nix shells from PATH. Use Go's
local toolchain so a version probe cannot download one selected by the project.
Read Jujutsu's recorded change without snapshotting the working copy or
integrating operations. Key ancestor tables by commit ID to avoid duplicate
TOML keys when selected changes share conflicts or bookmarks.

## Consequences

Some values will be absent or less recent than a shell prompt's. Only probe
bare Git repositories when the branch module requests them. Missing or invalid
version evidence cannot establish that a runtime fails a requirement.

Node's OS API lacks swap data. Use Linux procfs for swap and sysfs for
batteries, not fallback commands. Reject unsafe device names instead of
rewriting paths. Convert charge and voltage to microwatt-hours before combining
battery capacities. Mixed full and empty states remain unknown in the absence
of charging or discharging, regardless of enumeration order.

See [runtime limits](../../packages/pi-starship/skills/configure-pi-starship/references/runtime-and-security.md),
[periodic rendering](../../packages/pi-starship/test/periodic-render.test.ts)
and [system module tests](../../packages/pi-starship/test/system-modules.test.ts).
