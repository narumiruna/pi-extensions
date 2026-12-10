# Publication registry diagnostics

See the [packed publication guard](../.github/scripts/publish-packed-packages.mjs) for diagnostic fields, time limits, and retry classes.

## Readiness budget

In [run 45010061190, attempt 1](https://github.com/narumiruna/pi-extensions/actions/runs/45010061190/job/137170534598#step:6:1), Kit published but exact metadata returned E404 until the 30-second deadline. Five minutes is a bounded policy, not a registry propagation guarantee. If the gate expires on a temporary failure, [rerun the failed jobs](release-workflow.md#failures-and-recovery) with the original packed artifact rather than replaying successful prerequisite publication.

## Cleanup and limits

The readiness budget is not a hard limit on total job runtime. Process closure and OS scheduling can add cleanup time, budgets apply per dependency, and native Changesets publication is not timed by the guard. SIGKILL or other hard termination cannot run JavaScript cleanup.

npm `view` already requests fresh metadata in the installed implementation. Its internal network retries remain subject to the guard's subprocess cancellation; they do not create another readiness budget.

## Historical diagnostic gap

The first attempt of [run 41465301437](https://github.com/narumiruna/pi-extensions/actions/runs/41465301437/attempts/1) did not retain its npm error code, so its precise cause cannot be reconstructed. Attempt 2 succeeded at the same main commit without either proposed retry fix. These records do not prove which registry or cache layer caused the original failure.

## Verification and release restriction

The repository maintainer must approve live publication, a merge that starts release work, or a release workflow dispatch. Hosted same-run artifact reuse across attempts, production npm propagation, OIDC provenance, and real GitHub tag/release writes remain unverified locally. On the next approved release, if the gate fails temporarily, confirm that **Re-run failed jobs** reuses the original artifact ID and does not repeat `pack` or `publish-prerequisites`. POSIX process-group tests run locally on Linux; Windows descendant cleanup is not verified.
