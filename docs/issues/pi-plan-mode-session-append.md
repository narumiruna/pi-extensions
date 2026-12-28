# Recheck the Plan state repair append after raising the Pi minimum

Pi fixed failed writes leaving unwritten entries on the active branch
in 1.5.0 ([upstream #11460](https://github.com/earendil-works/pi/issues/11460)).
[Plan mode](../../packages/pi-plan-mode/README.md) still supports Pi 0.80.6.
After a failed append, [persistence](../../packages/pi-plan-mode/src/state-persistence.ts)
allows an unchanged rollback snapshot through. A failed attempt to consume
one-shot implementation settings must leave the intent pending and block
the prompt, even if restoring the thinking level also fails.

Remove the extra repair append only when every supported SessionManager
restores the previous in-memory branch on failure. Verify rollback, retry
and admission after a failed save in the [state tests](../../packages/pi-plan-mode/test/state-persistence.test.ts)
and [runtime tests](../../packages/pi-plan-mode/test/fresh-implementation-runtime.test.ts).
