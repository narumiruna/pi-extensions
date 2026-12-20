---
"@narumitw/pi-tui-kit": minor
"@narumitw/pi-codex-voice": minor
"@narumitw/pi-codex-imagegen": minor
"@narumitw/pi-fleet": minor
"@narumitw/pi-goal": patch
"@narumitw/pi-starship": patch
"@narumitw/pi-statusline": patch
---

Add Pi TUI Kit's `runEditor()` multiline dialog. If an external edit is canceled, the dialog stops the editor and its child processes, then restores input to a live terminal without applying the draft. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits.
