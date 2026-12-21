# ADR: Separate Chrome tool policy from active tool names

## Status

Accepted.

## Context

Codemode can expose a capability without declaring it to the model. Pi does
not report who activated a name. Reload replaces the extension API but can
retain active names and the session manager. Tree navigation can also change
the branch without changing that manager.

## Decision

Track [activation ownership](../../packages/pi-chrome-devtools/src/lazy-tools.ts)
by session manager and restore it from the current branch. Discard inherited
policy if the branch has no valid record. A repeated selection of an owned
name is not observable. Treat a missing explicit selection as withdrawn only
if the extension did not suppress it in its last publication.

Both Chrome DevTools and [Firecrawl](../../packages/pi-firecrawl/src/lazy-tools.ts)
require native mid-conversation system updates as well as provider support
for deferred tools. Otherwise Pi folds later additions into the leading
request and invalidates the cached prefix.

The previous loader always activated itself but recorded no ownership. Keep
it registered through reload so Pi does not drop it before startup. Without
a record, treat capabilities carried with that loader as extension-owned and
capabilities carried alone as explicit selections.

Capture the previous catalog and mode before initialization. If the user file
is invalid, preserve that policy or fall back to active names, even when
project browser settings loaded successfully. Project settings cannot grant
tool access.

For a [catalog save](../../packages/pi-chrome-devtools/src/settings.ts), keep
runtime publication and recovery in the settings queue. Accepted writes can
outlive a session. Compare pending reviews with the policy the replacement
will load, but never publish through a retired API. Capture host state after
the write so rollback preserves unrelated changes and ordering. If publication
fails, restore only the tool fields unless a newer edit conflicts. Abort
WebMCP work only after an effective gateway change succeeds: abort cannot be
undone. Read status from one settled document before sampling the live runtime.

## Consequences

A failed settings write leaves the runtime alone. In contrast, lifecycle
setup and additive loading can succeed before the ownership append fails.
Warn and retry the record rather than reversing activation. Pi can advance
the in-memory branch before disk failure, so even an identical restored
record must retain its pending retry.

See the [withdrawal](../../packages/pi-chrome-devtools/test/withdrawn-activation-runtime.test.ts),
[recovery](../../packages/pi-chrome-devtools/test/application-recovery.test.ts)
and [loader retry](../../packages/pi-chrome-devtools/test/loader-provenance.test.ts) tests.
