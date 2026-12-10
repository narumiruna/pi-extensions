# Publish workflow

The [publish workflow](../.github/workflows/publish.yml) relies on successful PR checks before merge. Direct pushes and manual release runs do not have a CI gate in this workflow.

## Jobs

The [version-plan guard](../.github/scripts/check-version-plan.mjs) prevents empty release PRs when pending changesets target only private or ignored packages that Changesets will not version.

Keep lifecycle scripts disabled in the pack step only. Changesets can pack dependencies and consumers concurrently; a second Kit build can delete `dist` while a consumer compiles against it.

## Publication and failures

See [coordinated releases](coordinated-releases.md) for publication safeguards and [registry diagnostics](publish-registry-diagnostics.md) for cleanup limits. Publication is not atomic, and an empty summary does not prove that nothing reached npm.

If the gate fails on temporary registry availability, use **Re-run failed jobs** on the same run while the packed artifact is retained. GitHub keeps the original commit and successful job outputs; `pack` and `publish-prerequisites` do not rerun for this failure. For other failures, see the [recovery matrix](release-workflow.md#failures-and-recovery).
