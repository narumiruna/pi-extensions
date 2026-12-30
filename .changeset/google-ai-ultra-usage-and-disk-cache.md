---
"@narumitw/pi-usage": minor
---

Add usage quota support for the built-in `google-ai-ultra` OAuth provider, including statusline countdowns and per-model usage breakdown in `/usage`.

Persist validated five-minute usage reports on disk under `~/.pi/agent/cache/usage` (overridable via `PI_USAGE_CACHE_DIR`, otherwise respecting `PI_CODING_AGENT_DIR`) so restarts and concurrent sessions reuse fresh data without immediate duplicate requests. Disk cache entries are stored per provider with private permissions and keyed with HMAC-SHA256 digests so raw credentials never touch disk. Antigravity CLI reports remain memory-only.
