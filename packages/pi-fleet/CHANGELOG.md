# @narumitw/pi-fleet

## 0.8.1

### Patch Changes

- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 0.8.0

### Minor Changes

- [#2361](https://github.com/narumiruna/pi-extensions/pull/2361) [`2d72560`](https://github.com/narumiruna/pi-extensions/commit/2d725602aca2c5d92b7b6d98d93baeeafcf9425c) Thanks [@narumiruna](https://github.com/narumiruna)! - Launch a detached zmx session from `/fleet` or `fleet_new` and reconnect with the returned attach command. Pi Fleet can detect zmx automatically or use it as the default terminal.

### Patch Changes

- [#2362](https://github.com/narumiruna/pi-extensions/pull/2362) [`4e1ba58`](https://github.com/narumiruna/pi-extensions/commit/4e1ba58f408a808440fb506ced14d300f4c08f0d) Thanks [@narumiruna](https://github.com/narumiruna)! - Keep pending launches tied to the group that started them. Leaving that group during launcher preparation prevents the child from starting. Overlapping session changes now wait for cleanup and keep the newest session active.

## 0.7.0

### Minor Changes

- [#2345](https://github.com/narumiruna/pi-extensions/pull/2345) [`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f) Thanks [@narumiruna](https://github.com/narumiruna)! - Add Pi TUI Kit's `runEditor()` multiline dialog. On cancellation, the dialog checks child process identities during Unix cleanup and restores input only to a live terminal, even when shutdown events overlap. Use an editor command that waits until you finish editing. On Windows, use an `.exe` instead of a batch wrapper. Voice and Imagegen prompts and Fleet tasks and messages now support external editing without submitting. Fleet warns about partial launches and keeps a completed launch when cancellation arrives during cleanup. Goal, Starship, and Statusline use the same Pi-style dialog to prevent narrow-window crashes and preserve long pastes across external edits. Goal can recover from a failed prompt after the menu closes without overwriting a newer Goal.

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 0.6.0

### Minor Changes

- [#2324](https://github.com/narumiruna/pi-extensions/pull/2324) [`53853f8`](https://github.com/narumiruna/pi-extensions/commit/53853f8437febc29146be8dc8d3f6a2f752b0e51) Thanks [@narumiruna](https://github.com/narumiruna)! - Replace `session_spawn` with `fleet_new` and `session_bus` with `fleet_list` and `fleet_send`. Use `sessionId` instead of `targetSessionId`, omit `action`, and pass `replyTo` for replies. Rename the opt-in `pi_fleet_debug` tool to `fleet_debug`. Update tool allowlists and codemode calls.
  
  Use `fleet_wait` to wait for a peer to become idle and `fleet_kill` to request shutdown of a direct child. Upgrade and reload all peers together: the new tools use socket protocol version 3, which rejects earlier versions. Close children before upgrading from or rolling back to version 2. Relaunch them on version 3 to enable parent shutdown control.

## 0.5.4

### Patch Changes

- Accept tmux development versions such as `next-3.9` when launching sessions and checking terminal availability. ([#2315](https://github.com/narumiruna/pi-extensions/pull/2315) by [@narumiruna](https://github.com/narumiruna))
- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.1](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0791)

## 0.5.3

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 0.5.2

### Patch Changes

- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 0.5.1

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 0.5.0

### Minor Changes

- 88e9f31: Add an opt-in Debug mode to `/fleet` Settings. When enabled at session start, it records sanitized events in `pi-fleet.log` and makes `pi_fleet_debug` available for live terminal preflight and local group diagnostics.
- be8af9b: Add Superlogical Rex as a terminal backend on macOS and Linux. Pi Fleet can detect the current Rex pane automatically or select it with `terminal: "rex"`. Rex 1.0.1 or newer is required. Splits preserve focus and report success only after the child Pi authenticates.

## 0.4.0

### Minor Changes

- 506a34b: Add a `launchTimeoutMs` setting for the child readiness deadline, which was fixed at 15 seconds.
  
  A Pi process that loads a large extension set can take longer than 15 seconds to start in a new pane, and the parent then reported a readiness timeout for a child that was already running. The deadline now reads from `pi-fleet.json` (1000 to 600000 ms, default unchanged) and the timeout error names the value that applied.
- e62b374: Add a Herdr terminal backend: `herdr` is now a `terminal` value, a Settings choice, and an automatic candidate when `HERDR_ENV=1` and `HERDR_PANE_ID` identify the current pane.
  
  Splits use `herdr pane split --current` with the cwd and `--no-focus`. Left and up use a native split followed by a pane swap. Pi Fleet submits a quoted launcher path and keeps launch variables in the private self-deleting launcher, not in the pane shell. Herdr 0.9.5 is the minimum.

## 0.3.18

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 0.3.17

### Patch Changes

- 184aba7: Keep the parent's selected Pi profile when Fleet starts a child in a terminal split, even if the terminal does not inherit the profile override.

## 0.3.16

### Patch Changes

- aede3f3: Load terminal adapters and launcher code on the first valid spawn instead of at startup. Keep settings, child admission, and reload rejoin ready at session start.

## 0.3.15

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 0.3.14

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 0.3.13

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 0.3.12

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 0.3.11

### Patch Changes

- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 0.3.10

### Patch Changes

- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 0.3.9

### Patch Changes

- 0339567: Bound terminal command output and reject truncated versions and pane identities. Report output overflow without misclassifying it as a timeout, and retain partial-launch cleanup information.
- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- 5120d4d: Preserve TypeBox enum inference for direct imports and Pi's extension loader without changing provider-visible schemas or validation rules. Import Notes schemas from TypeBox, declare its host-provided peer, and complete Worktree's command result contract for the updated Pi APIs.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 0.3.8

### Patch Changes

- 9d3e0d7: Allow Pi to exit while inactivity reminders, early Chat discovery refreshes, acknowledged Herdr subscriptions, or Fleet listeners are idle. Preserve active request sockets, message delivery, cancellation, and cleanup.
- Updated dependencies [9d3e0d7]
  - @narumitw/pi-tui-kit@0.68.1

## 0.3.7

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 0.3.6

### Patch Changes

- 5333554: Promote the extensions to the stable lifecycle and remove their experimental warnings.
  
  Pi Fleet no longer asks for separate experimental consent before its existing launch and join confirmations.

## 0.3.5

### Patch Changes

- Updated dependencies [40182e5]
  - @narumitw/pi-tui-kit@0.59.0

## 0.3.4

### Patch Changes

- 3346683: Publish generated lazy chunks at the JavaScript paths referenced by each extension runtime so deferred menus and implementations load correctly through Pi's Jiti loader.
- Updated dependencies [b9eba3a]
  - @narumitw/pi-tui-kit@0.58.0

## 0.3.3

### Patch Changes

- Updated dependencies [6574232]
- Updated dependencies [cddc265]
  - @narumitw/pi-tui-kit@0.57.0

## 0.3.2

### Patch Changes

- 30bc076: Load each extension from a generated TypeScript runtime to reduce Jiti package startup work while preserving existing first-use boundaries.

## 0.3.1

### Patch Changes

- Updated dependencies [8bead31]
  - @narumitw/pi-tui-kit@0.56.0

## 0.3.0

### Minor Changes

- 984b554: Select the current tmux, Zellij, or Ghostty context automatically by default while keeping pinned and explicit backend choices strict.

### Patch Changes

- Updated dependencies [3176172]
  - @narumitw/pi-tui-kit@0.55.0

## 0.2.0

### Minor Changes

- ea5423c: Default session spawning to tmux 3.2 or newer, preserve Ghostty and add Zellij 0.44 or newer as configurable backends, and add persistent launch confirmation settings shared by menu and tool launches.

## 0.1.0

### Minor Changes

- de82445: Add an experimental extension that launches authenticated local Pi sessions in Ghostty splits with parent-only kickoff capabilities and supports endpoint-bound, deadline-bounded version-2 Unix-socket messaging.
