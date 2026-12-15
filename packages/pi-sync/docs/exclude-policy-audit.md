# Exclude policy safety audit

Pi Sync owns one include-minus-exclude policy; transports validate its versioned representation but do not choose sync scope. See the [user reference](../skills/configure-pi-sync/references/configuration.md#excluded-paths) for configuration and recovery.

## Matcher choice

Pi's public root exports provided no suitable matcher, so Pi Sync declared `minimatch` directly. The Linux platform setting avoids differences in how Windows interprets roots and pattern syntax.

## Semantic audit checklist

Review the complete diff against `docs/extension-conventions.md`, `docs/extension-settings.md`, and `docs/readme-conventions.md`. Preserve no-exclude wire formats and legacy identities; inspect every settings/snapshot version branch and constructor. Check exclusion-only differences in direct guidance, attention, adoption, startup, and shutdown. Audit settings read/write ordering, malformed-file protection, unknown fields, and failure rollback together. Audit cancellation, disposal, session replacement and shutdown, including revalidation after awaited reads and dialogs.

Excluded content is absent from future portable publications, not erased from history/backups. Pi session-root configuration resolution remains separate from collection. Locks do not prevent arbitrary external editors from racing filesystem writes; existing preimage/journal safeguards remain in force. Production backend credentials/services and physical-terminal subjective acceptance are not verified by local/mock tests. No package publication, tags, or release workflow dispatch is part of this change.

## Execution evidence

- `npm run format` and `npm run check`: passed, including builds, Biome, package boundaries and all workspace typechecks.
- `npm test`: 22,957 passed, 18 existing platform/conditional skips, 1,005 passing files and one skipped macOS-only file; no failed tests or unhandled errors.
- Shared backend contracts: version-4 snapshot/head round trips and excluded-payload rejection passed for S3, WebDAV, and both Git publication paths.
- Actual base-client smoke at `ff7d07be`: archived original settings validation, object codec and Git manifest reader all refused the new formats before apply.
- Package build and `npm run package:pack -- sync`: passed. A real temporary tarball declared the matcher dependency and contained its entrypoint, notices, docs and skill; all relative imports in 83 generated modules resolved.
- Controlled `pi --no-extensions -e <package> --mode rpc` smokes: both the repository package and extracted tarball registered `/sync`, exercised lazy `/sync files` with an exclude summary, and shut down cleanly. Deadlines started after readiness; no model request or backend transfer ran.
- Fenced-code-aware README foundation/heading/order audit: 37 active packages passed.
- `npm run changeset:status`: only Pi Sync has a minor release entry; no versions, tags, publications or release workflows were created.
- Complete-diff semantic review: settings ordering/failure/atomicity, full-policy freshness, legacy formats and identities, all transfer/recovery directions, field/partial/model composition, terminal sanitization, cancellation/disposal/session replacement/shutdown, and generated package boundaries checked against the guides above. No essential acceptance criteria were waived.

The review caught and corrected a mismatch between whole-session exclusions and the legacy shutdown push. A legacy state without an explicit include list retains its original refresh behavior.

## Review follow-up

The [review ledger](./exclude-review-ledger.md) records each review item, its evidence and its final outcome.

## External handoff

Maintainer, optional live-service acceptance: after separately authorizing disposable backend writes and configuring credentials outside chat, exercise the existing Git/S3/WebDAV workflows against that service and retain concurrency/recovery evidence. Expected result is the same exclusion policy and local-file protection as the deterministic contracts. Real credentials, provider-specific service behavior, and native Windows/macOS filesystem behavior remain unverified here; do not describe this PR as a live-service or native-platform acceptance run. No publication or release operation is authorized by the implementation plan.
