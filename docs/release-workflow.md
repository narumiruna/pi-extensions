# Release workflow

Require successful PR checks before merging. Direct pushes and manual release runs have no CI gate in the [publish workflow](publish-workflow.md), which owns the job graph and Version PR guard.

Merging a Version PR consumes its versioned changesets and updates manifests, changelogs, and the lockfile. The next main push selects `publish` if no pending changesets remain and unpublished package versions exist. Empty-only changesets or no unpublished versions select `none`.

## Permissions and authentication

Versioning uses `PAT_TOKEN` so the generated PR triggers CI. Keep npm trusted-publisher bindings pointed at this repository's `publish.yml`. See the [publish workflow](../.github/workflows/publish.yml) for job permissions and the [pack job guidance](publish-workflow.md#jobs) for the build rationale.

## Changelog credits

The [Changesets formatter](../.github/scripts/changelog.mjs) uses the `GITHUB_TOKEN` supplied by the
version action to find the merged PR for each commit that added a changeset. GitHub Releases use
the same entries as the package changelogs. Versioning does not rewrite existing entries.

- Each summary links to its PR and the GitHub accounts of its non-merge commit authors, including
  `Co-authored-by` contributors. Reviews alone do not count. The formatter skips unlinked identities,
  accounts ending in `[bot]`, `Copilot`, and `claude`.
  - With no token, a failed query, or no unique merged PR targeting `main`, the formatter links to
    the commit instead. Uncommitted changesets have no link. A PR without a known contributor has no byline.
- An `Updated dependencies` entry links to each internal dependency's new version in that dependency's
  changelog. Its PR links and bylines stay with the changes they describe.

## Failures and recovery

The [packed guard](coordinated-releases.md#publication) stops on artifact-verification or native-publication failure. The Changesets Action processes publication events even if the native command fails. If tag pushes or GitHub Release creation fail, inspect the Action logs: the summary may be empty even when packages reached npm.

| Failure | Recovery |
| --- | --- |
| `verify-registry` times out waiting for exact metadata or a tarball | Inspect the exact version and error. Use **Re-run failed jobs** on the same run if the artifact is retained. This reruns the gate and its dependent publish job, not the successful `pack` or `publish-prerequisites` jobs. Do not bypass the gate. |
| Authentication, invalid metadata, or integrity failure | Stop and investigate the immutable plan, npm version state, tags, and GitHub Releases before retrying. Do not change bytes under an existing version. |
| Native publication, tag, or release failure | Inspect npm versions, tags, releases, and logs before deciding whether to replay. A replay can submit already-published versions; it cannot overwrite them and does not repair missing tags or releases. |
| Packed artifact missing, expired, or mismatched | Stop. Never fall back to a different artifact. If publication is still intended, an approved fresh run can recompute the plan from current npm state and repack pending versions. |

A fresh run does not repair missing tags or releases for versions that already reached npm. Inspect and repair them separately with explicit approval. Do not dispatch a release run or merge this release-tooling change just to validate it; either action can publish packages.

For the official architecture and APIs, see [Automating Changesets](https://changesets.dev/guide/automating) and [Changesets GitHub Action](https://github.com/changesets/action).
