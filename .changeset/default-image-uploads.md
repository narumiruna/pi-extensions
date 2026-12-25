---
"@narumitw/pi-codex-imagegen": minor
---

Enable **Image uploads** by default, including on upgrades where `allowImageUploads` is unset. The model can upload local or recent conversation images to ChatGPT for edits without asking each time. To block edits, turn off **Image uploads** in `/codex-imagegen` → Settings. Existing `allowImageUploads: false` and Pi's `images.blockImages` still block uploads.
