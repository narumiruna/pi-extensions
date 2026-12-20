---
"@narumitw/pi-tui-kit": minor
"@narumitw/pi-codex-voice": minor
"@narumitw/pi-codex-imagegen": minor
"@narumitw/pi-fleet": minor
"@narumitw/pi-goal": patch
"@narumitw/pi-starship": patch
"@narumitw/pi-statusline": patch
---

Add Pi TUI Kit's `runEditor()` multiline dialog. On cancellation, the dialog checks child process identities during Unix cleanup and restores input only to a live terminal, even when shutdown events overlap. Use an editor command that waits until you finish editing. On Windows, use an `.exe` instead of a batch wrapper. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Fleet warns about partial launches and keeps a completed launch when cancellation arrives during cleanup. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits. Goal can recover from a failed prompt after the menu closes without overwriting a newer Goal.
