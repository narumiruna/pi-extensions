---
"@narumitw/pi-inline": patch
---

Reduce startup time by loading the settings UI on the first `/inline` command and shipping a generated Pi runtime. Build Inline before loading its package directory from a local checkout; the source entry remains available for development.
