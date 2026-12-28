# Use the standard OTLP exporter only if it can ignore ambient headers

OpenTelemetry OTLP 0.303 merges environment headers with explicit headers
in the legacy Node HTTP constructor. A collector selected by Pi could
receive credentials intended for a different endpoint. The [generic OTLP
runtime](../../packages/pi-otel/src/runtime.ts) builds its own HTTP delegate
with explicit headers.

Replace the delegate only when the supported exporter can disable both
`OTEL_EXPORTER_OTLP_HEADERS` and `OTEL_EXPORTER_OTLP_TRACES_HEADERS`.
Verify the exact destination, protobuf payload and absence of ambient
headers in the [export test](../../packages/pi-otel/test/otlp-export.test.ts).
