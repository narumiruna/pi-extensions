# Replace Files field adapters when Pi can separate displayed and stored values

- [Scope input](../../packages/pi-files/src/scope/input.ts) temporarily
  replaces the native `Input` value because Pi has no display-only value.
  Rendering and mouse placement must measure the same masked text. Keep
  the UTF-16 length so offsets still point into the raw draft. Remove the
  private field access when both operations accept a display transform
  without changing the draft or undo history or resetting the cursor.
  Check [input tests](../../packages/pi-files/test/input.test.ts)
  with controls, joined emoji, scrolling and mouse failure.
- [Files settings](../../packages/pi-files/src/files-settings.ts) resets
  the displayed toggle because `SettingsList` changes it before the save
  callback runs. Track requested values separately until Pi supports
  asynchronous saves that display only committed values and preserve rapid
  toggles in order. Check [settings tests](../../packages/pi-files/test/files-settings.test.ts)
  with a delayed first save, a second toggle, a failure and a retry.
