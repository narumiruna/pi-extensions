---
"@narumitw/pi-fleet": minor
---

Add a Herdr terminal backend: `herdr` is now a `terminal` value, a Settings choice, and an automatic candidate when `HERDR_ENV=1` and `HERDR_PANE_ID` identify the current pane.

Splits use `herdr pane split --current` with the cwd and `--no-focus`. Left and up use a native split followed by a pane swap. Pi Fleet submits a quoted launcher path and keeps launch variables in the private self-deleting launcher, not in the pane shell. Herdr 0.9.5 is the minimum.
