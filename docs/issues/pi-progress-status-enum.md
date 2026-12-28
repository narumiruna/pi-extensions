# Remove the Progress status type adapter when both Pi imports infer the enum

Pi AI 1.12.0 exposes `StringEnum` as a Pi schema on direct import. Pi's
Jiti compatibility view exposes a TypeBox `TUnsafe` instead. The
[Progress schema](../../packages/pi-progress/src/progress-state.ts) uses
`Type.Unsafe<ProgressStatus>` so both paths preserve the status union.

Remove the wrapper when both imports infer the same union inside
`Type.Object` without it. Check the package types, the [Jiti build](../../packages/pi-progress/test/build-runtime.test.ts)
and the [step contract](../../packages/pi-progress/test/progress-step-contract.test.ts).
Keep the provider-visible string enum and rejection of invalid statuses.
