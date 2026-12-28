# Recheck native input ownership in Starship configuration screens

- Kit action headers cannot scroll. The [Configuration menu](../../packages/pi-starship/src/command-configuration-menu.ts)
  therefore places a summary viewport above a native selection list.
  Use a shared header once it can scroll all warnings without moving action
  focus. Check [small terminals and resize](../../packages/pi-starship/test/command-menu.test.ts).
- Native dialogs can restore focus synchronously on cancellation.
  [Profile dialogs](../../packages/pi-starship/src/command-profiles.ts)
  defer abort until input dispatch ends so the triggering Ctrl+C cannot
  reach Pi's editor. Remove the delay only if the host keeps that key
  with the dialog. Check [dialog cancellation](../../packages/pi-starship/test/command-profiles.test.ts).
- Pi TUI 1.12.0 installs the viewport listener through `addInputListener`
  in the base constructor. [Fullscreen chat](../../packages/pi-starship/src/settings-chat-fullscreen.ts)
  overrides this public method to register its guard first. Replace that
  adapter when a supported public hook can run before viewport handling
  without accessing the listener set. Check [paste and hard cancellation](../../packages/pi-starship/test/settings-chat-fullscreen.test.ts)
  with and without a nested overlay.
