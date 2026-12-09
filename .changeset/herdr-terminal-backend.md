---
"@narumitw/pi-fleet": minor
---

Add a Herdr terminal backend: `herdr` is now a `terminal` value, a Settings choice, and an automatic candidate when `HERDR_ENV=1` and `HERDR_PANE_ID` identify the current pane.

Splits use `herdr pane split --current` with the cwd, one `--env` per launch variable, and `--no-focus`; left and up fall back to Herdr's native right/down split plus a neighbour swap, matching the Zellij placement contract. Herdr 0.9.5 is the minimum.
