---
"@narumitw/pi-tui-kit": minor
"@narumitw/pi-btw": patch
"@narumitw/pi-plan-mode": patch
---

Add `mountFullscreenLayout()` to Pi TUI Kit for temporary layouts on the current fullscreen renderer. BTW and Plan Mode now restore the last active layout when panes close out of order. New or moved Plan panes wait until BTW closes, even when Main renders between BTW pages. Removed plans stay closed.
