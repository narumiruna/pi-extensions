# Coordinated Kit and consumer releases

A Kit API and the consumers that adopt it can ship in one Version PR and one release workflow run. Packages keep independent versions. npm publication is not atomic: Kit can remain published if a later consumer fails.

## Versioning

Add a Changeset for Kit and each consumer that adopts the API. The consumer must have a dependency floor that supplies every API it uses. Changesets updates ordinary SemVer ranges and automatically patches consumers whose ranges exclude a new internal version. A compatible Kit patch does not automatically release unselected consumers. Keep `fixed` and `linked` empty.

Run the existing `version-packages` command only in the normal versioning workflow or a disposable fixture. It changes versions, changelogs, and the lockfile. The lockfile command resolves an unpublished Kit through its local workspace, not the registry.

### Pi Sync

Keep Kit-first publication when both packages ship together. Verify the exact Kit registry artifact before publishing Pi Sync even when Kit was already published.

## Publication

A successful publish exit is not evidence of artifact availability. The publishing stages check registry availability again so direct invocations and final-job-only reruns do not rely on stale results. No check guarantees registry propagation. The registry tarball must be readable without credentials.

See the [packed publication guard](../.github/scripts/publish-packed-packages.mjs) for stage selection and exact-artifact checks, [registry diagnostics](publish-registry-diagnostics.md) for cleanup limits, and the [dependency installation policy](dependency-installation.md#release-age-and-lockfile-maintenance) for the Kit release-age exception.

## Failure and recovery

Changesets can finish concurrent peers in a reached chunk before reporting failure.

For a temporary gate failure, **Re-run failed jobs** reuses the original packed artifact without republishing successful prerequisites. After a native publication failure, inspect registry versions and the failed step before replaying the job. A replay can submit already-published versions from its immutable plan; it cannot overwrite them. An approved fresh run normally omits versions already visible in registry metadata and still checks required artifacts. See the [release recovery matrix](release-workflow.md#failures-and-recovery).

Native Action recovery has limits. Existing local or remote tags do not emit new publication events, so replay does not repair a missing GitHub release for an existing tag. GitHub tag-push failures can produce warnings, and GitHub release-creation errors can prevent Action outputs and the summary from being set even when npm publication succeeded. Inspect registry versions, tags, GitHub releases, and logs before recovery; an empty summary is not proof that nothing was published. Repair external tags or releases only with explicit approval.

## Verification

Run the focused tests, then both repository gates:

```bash
npm exec -- vitest run test/changesets-{release,versioning}.test.ts \
  test/publish-{workflow,command}.test.ts test/packed-publish-{guard,stages,deadline,native}.test.ts \
  test/{dependency-installation,install-policy-wiring}.test.ts
actionlint .github/workflows/publish.yml
npm run check
npm test
```

Hosted reuse of the original packed artifact across attempts, production npm propagation, OIDC provenance, and GitHub tag/release writes remain unverified until a separately approved live release. Do not dispatch a release workflow to validate a tooling pull request.
