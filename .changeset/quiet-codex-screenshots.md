---
"@narumitw/pi-codex-compact": minor
---

Prepare Remote V2 checkpoints over a separate WebSocket when async compaction is enabled and the built-in ChatGPT Codex model compresses tool images. Estimate later tool images as images instead of base64 text so they do not cause unnecessary foreground compaction. A failed or unused background request can still consume quota.
