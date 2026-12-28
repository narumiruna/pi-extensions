# Recheck the run abort after switching away from a questionnaire

A question result with `terminate` cannot stop a mixed parallel batch or
force a nested caller to propagate termination. After the matching tool
finishes, the [interaction coordinator](../../packages/pi-plan-mode/src/interaction-coordinator.ts)
also aborts the current run, but only if the question still belongs to it.

Remove the abort only if supported Pi versions stop the run in all three
cases: standalone, mixed parallel and nested. Verify there is no further
live provider request, the new mode survives, and queued input is not lost
in the [runtime tests](../../packages/pi-plan-mode/test/discussion-runtime.test.ts).
