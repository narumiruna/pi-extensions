# Replace the local Z.AI virtual-model check when Pi exposes one

Pi 1.12.0 does not export its virtual-model predicate from the public
package entrypoint. [Usage](../../packages/pi-usage/src/query.ts) checks
the `pi-virtual` API marker and an empty model URL for Z.AI. It validates
the listing provider's origin and credentials, not those of a routed model.

Use a public predicate when all supported Pi versions provide one.
Do not relax the URL or registration checks if the predicate only tests
the API marker. Verify both regions, nonempty URLs, registration changes
and provider-only auth with the
[virtual model tests](../../packages/pi-usage/test/zai-virtual-models.test.ts).
