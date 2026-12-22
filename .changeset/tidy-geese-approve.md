---
"@narumitw/pi-accounts": patch
---

Preserve all provider model fields when a pi-accounts account activates its runtime provider overlay. Previously `readProviderModels` rebuilt each model from a fixed field set, so activating an account dropped `promptCache`, `inputLimits`, `samplingParams`, `samplingParamsByThinkingLevel`, `rank`, `label`, and decision-model (classifier) definitions. The overlay now re-registers models with their full definitions intact.
