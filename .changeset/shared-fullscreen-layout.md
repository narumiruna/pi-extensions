---
"@narumitw/pi-tui-kit": minor
"@narumitw/pi-btw": patch
"@narumitw/pi-plan-mode": patch
---

Add `mountFullscreenLayout()` to Pi TUI Kit for temporary layouts on the current fullscreen renderer. BTW and Plan Mode now restore the last active layout when panes close out of order. A Plan pane requested while BTW is open appears when the main layout returns, and a removed plan stays closed.
