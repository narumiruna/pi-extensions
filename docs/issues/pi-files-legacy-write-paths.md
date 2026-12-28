# Recheck Files path conversion when support for Pi before 1.11 ends

Older Pi tools strip one leading `@` and replace some Unicode spaces in
raw input. [Scope](../../packages/pi-files/src/scope/paths.ts) must match
that behavior for tool arguments, but not reinterpret paths from discovery
or saved selections. The [picker](../../packages/pi-files/src/scope/menu.ts)
passes those paths as file URLs so validation does not select a different
file.

When all supported Pi versions preserve the literal spelling, check whether
the legacy normalization branch and internal URL conversion are still
necessary. Verify [native tool conformance](../../packages/pi-files/test/paths.test.ts)
and [picker validation](../../packages/pi-files/test/menu.test.ts) with
Unicode spaces, literal `@` and existing reservations. Do not rewrite
[saved scope notices](../adr/0025-pi-files-scope-notice-recovery.md).
