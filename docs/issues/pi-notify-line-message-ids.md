# Check LINE's push response ID type before narrowing the validator

The [LINE push reference](https://developers.line.biz/en/reference/messaging-api/#send-push-message-response)
has described `sentMessages[].id` as a number while its example and
[LINE OpenAPI](https://github.com/line/line-openapi/blob/main/messaging-api.yml)
use a string. [Notify](../../packages/pi-notify/src/providers/line.ts)
accepts a nonnegative integer or a nonempty string. Rejecting either can
report a valid request as failed.

Narrow the accepted types only if the reference, schema and supported
responses agree. Check both forms and malformed IDs in the
[provider tests](../../packages/pi-notify/test/line.test.ts), and keep
the [documented acceptance rules](../../packages/pi-notify/docs/settings.md#line)
in sync.
