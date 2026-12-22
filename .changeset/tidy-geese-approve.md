---
"@narumitw/pi-accounts": patch
---

Keep provider model definitions intact when a pi-accounts account activates its runtime provider overlay. The overlay now reads chat, image and decision (classifier) models from the registry and keeps every field, so `promptCache`, `inputLimits`, `samplingParams`, `samplingParamsByThinkingLevel`, `rank` and `label` survive and the account's decision models stay available. Decision models are filtered by the credential's `availableClassifierModelIds` when it is present, as Pi's built-in GitHub Copilot provider does.
