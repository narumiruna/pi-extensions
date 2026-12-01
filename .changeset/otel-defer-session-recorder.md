---
"@narumitw/pi-otel": patch
---

Skip loading the trace recorder when tracing is unconfigured. Configured sessions still record and flush from the first event.
