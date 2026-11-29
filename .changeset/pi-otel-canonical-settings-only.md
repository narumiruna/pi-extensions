---
"@narumitw/pi-otel": minor
---

**Breaking change:** `pi-otel` no longer reads `pi-langfuse.json`. Tracing stays disabled until `pi-otel.json` contains valid settings.

If you switch from `pi-langfuse`, rename the old file to `pi-otel.json` without overwriting an existing file, then restart Pi. No settings fields need to change. If you stay on `pi-langfuse`, keep your existing file. The Langfuse backend in `pi-otel` is still supported.
