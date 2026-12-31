# @narumitw/pi-notify

## 0.4.15

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.4.14

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.4.13

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.4.12

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.4.11

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.4.10

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.4.9

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.4.8

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.4.7

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.4.6

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.4.5

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.4.4

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.4.3

### Patch Changes

- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.4.2

### Patch Changes

- 9d3e0d7: Allow Pi to exit while inactivity reminders, early Chat discovery refreshes, acknowledged Herdr subscriptions, or Fleet listeners are idle. Preserve active request sockets, message delivery, cancellation, and cleanup.
- Updated dependencies [9d3e0d7]
  - @narumitw/pi-tui-kit@0.68.1

## 0.4.1

### Patch Changes

- 57cf529: Prebuild the package-owned TypeScript into a split Jiti runtime to reduce package loading work while preserving lazy menu loading and notification behavior. Local package-directory loading now requires a build; published packages include the generated runtime.

## 0.4.0

### Minor Changes

- 515841d: Add LINE Messaging API destinations with masked token and recipient setup, confirmed tests, Unicode-safe text limits, and bounded one-attempt delivery. Preserve private User settings and existing provider behavior.
- bf9de4f: Add Microsoft Teams Workflows destinations with masked signed-URL setup, confirmed tests, literal Adaptive Card text, a local encoded-payload budget, and bounded one-attempt delivery. Support commercial Anyone-authenticated triggers under an explicit local URL policy; only HTTP 202 counts as trigger acceptance, not a Teams post or receipt. Live interoperability remains unverified. Preserve private User settings and existing provider behavior.

## 0.3.0

### Minor Changes

- 57a285f: Add Gotify destinations with application-token authentication, server URLs, optional priority, masked setup, and confirmed test delivery alongside Telegram.
- 2442572: Add ntfy, Pushover, Discord webhook, Bark, and Generic webhook destinations with masked setup, confirmed tests, and bounded one-attempt delivery. Keep credentials in private User settings and preserve existing Telegram, Gotify, and Slack behavior.
- 11949a2: Add Slack Incoming Webhook destinations alongside Telegram and Gotify. Configure and test fixed-channel Slack notifications through `/notify`, with User-only webhook secrets, redacted reviews, plain-text metadata, bounded delivery, and no automatic retries. Existing destinations and notification timing are unchanged.

### Patch Changes

- 49abb15: Use bold Telegram titles and repository names, with inline monospace branches, paths, and session IDs. Preserve literal punctuation, plain-text confirmation previews, and notification timing.

## 0.2.0

### Minor Changes

- 2d53961: Add Telegram settlement notifications, a provider delivery boundary, and a menu with inactivity reminders and private settings.

### Patch Changes

- c79a679: Require only a bot token and chat ID during Telegram setup. Generate labels automatically and keep labels and forum topics editable from review. Offer Save and use or Save only at confirmation, selecting new chats atomically when requested, for User notifications and enable automatic notifications by default, preserving explicit Off settings and Project selections. Clarify the automatic-notification switch with On/Off values.
