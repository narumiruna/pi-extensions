# @narumitw/pi-subagents

## 4.5.1

### Patch Changes

- [#2449](https://github.com/narumiruna/pi-extensions/pull/2449) [`913a6d2`](https://github.com/narumiruna/pi-extensions/commit/913a6d2db0a4ff3e5cd46d6df778031d840b021e) Thanks [@narumiruna](https://github.com/narumiruna)! - Show a short status for subagent messages and replies instead of labeling them as questions and answers. Replies quote the original message on one line when available. Expand an entry to see the direction and full details.
- Updated dependencies [[`a071dad`](https://github.com/narumiruna/pi-extensions/commit/a071dade1708934ecba24b1f9cd080da6806b42c)]:
  - @narumitw/pi-tui-kit@0.81.0

## 4.5.0

### Minor Changes

- [#2432](https://github.com/narumiruna/pi-extensions/pull/2432) [`3e9dba1`](https://github.com/narumiruna/pi-extensions/commit/3e9dba13b21c337cb003f247bcbaa9426e071937) Thanks [@narumiruna](https://github.com/narumiruna)! - Add an optional `label` to `subagent_spawn` so users can recognize jobs without expanding IDs. Show wait and job durations, result previews, and matching questions on replies. Prioritize exceptions and long-running jobs in Inspect, with separate counts for hidden and removed jobs.

## 4.4.0

### Minor Changes

- [#2397](https://github.com/narumiruna/pi-extensions/pull/2397) [`82eb3d1`](https://github.com/narumiruna/pi-extensions/commit/82eb3d1d33cdd8cda9d6f6a5fce530ad783403cc) Thanks [@narumiruna](https://github.com/narumiruna)! - Bind each subagent's chat requests to the verified Pi Accounts selection for its provider at spawn time. Parent switches and normal OAuth refresh do not redirect the job. Removing or replacing the account blocks the next request instead of switching logins. Upgrade both packages to use this feature.

## 4.3.5

### Patch Changes

- [#2382](https://github.com/narumiruna/pi-extensions/pull/2382) [`d75c3f9`](https://github.com/narumiruna/pi-extensions/commit/d75c3f952e807ae90bf85b8cabb7403b25560881) Thanks [@narumiruna](https://github.com/narumiruna)! - Use Pi's text extraction helper in Codex Compact, Codex Voice, Illustrate, and Starship without changing separators. Files uses Pi's page navigation when available and keeps the same keybindings and page size on older hosts. Subagents uses Pi's RPC types and model output limits.
- Updated dependencies [[`f830362`](https://github.com/narumiruna/pi-extensions/commit/f830362deb079215b7b76ec9835ff57c738f9119), [`cabdf09`](https://github.com/narumiruna/pi-extensions/commit/cabdf098c0ed3ac21f61016a2e56575bc8dbf295)]:
  - @narumitw/pi-tui-kit@0.80.1

## 4.3.4

### Patch Changes

- [#2346](https://github.com/narumiruna/pi-extensions/pull/2346) [`4b6d41a`](https://github.com/narumiruna/pi-extensions/commit/4b6d41a843f584deac1556be0fedc0712111a04e) Thanks [@narumiruna](https://github.com/narumiruna)! - Remove dedicated Help actions from slash command menus and submenus. Existing direct `help` subcommands and Status actions remain available.
- Updated dependencies [[`f8b1bfa`](https://github.com/narumiruna/pi-extensions/commit/f8b1bfa6179e624e61380beeb490cd43129edc1f)]:
  - @narumitw/pi-tui-kit@0.80.0

## 4.3.3

### Patch Changes

- Update the runtime dependencies for Pi AgentFS (`just-bash` 3.6.4), Pi Inspect (`@radix-ui/react-collapsible` 1.2.4), Pi Starship (`re2js` ^2.11.0), Pi Subagents (`ignore` ^7.0.18), Pi Sync (`minimatch` ^11.0.13), and Pi TUI Kit (`highlight.js` 11.13.0). ([#2318](https://github.com/narumiruna/pi-extensions/pull/2318) by [@narumiruna](https://github.com/narumiruna))
- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.1](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0791)

## 4.3.2

### Patch Changes

- Updated dependencies
  - [@narumitw/pi-tui-kit@0.79.0](https://github.com/narumiruna/pi-extensions/blob/main/packages/pi-tui-kit/CHANGELOG.md#0790)

## 4.3.1

### Patch Changes

- ac1b1ba: Let editor status views observe the command's idle transition when a run is unconfirmed. Progress and Subagents now count the first successful reply to a queued user message after manual compaction or tree navigation, while excluding runs already in preparation. When widget content is unchanged, replies on the new branch count even if they start or finish before navigation handlers return.
- Updated dependencies [ac1b1ba]
  - @narumitw/pi-tui-kit@0.78.0

## 4.3.0

### Minor Changes

- 9474638: Set `piExecutablePath` per platform in your user `pi-subagents.json` to run a Pi-compatible executable such as pi-rust without a core `package.json`. Unconfigured platforms still use the loaded Pi core.

## 4.2.1

### Patch Changes

- Updated dependencies [08f5831]
- Updated dependencies [d8cb72e]
- Updated dependencies [328daff]
- Updated dependencies [2e8e72e]
  - @narumitw/pi-tui-kit@0.77.0

## 4.2.0

### Minor Changes

- 4abf9ed: Set **Max active jobs** in `/subagents settings` to an integer from 1 to 32. The default is 8. The setting applies immediately, persists across sessions, and counts queued and running jobs. Lowering the limit does not cancel existing jobs.

### Patch Changes

- Updated dependencies [cd4e332]
  - @narumitw/pi-tui-kit@0.76.0

## 4.1.5

### Patch Changes

- aede3f3: Defer attachment validation and child launcher loading until the first spawn, while keeping tools and messaging ready at session start.

## 4.1.4

### Patch Changes

- Updated dependencies [bb17df4]
  - @narumitw/pi-tui-kit@0.75.0

## 4.1.3

### Patch Changes

- Updated dependencies [802416f]
  - @narumitw/pi-tui-kit@0.74.0

## 4.1.2

### Patch Changes

- Updated dependencies [3cbbbc5]
  - @narumitw/pi-tui-kit@0.73.0

## 4.1.1

### Patch Changes

- Updated dependencies [1d22c5f]
  - @narumitw/pi-tui-kit@0.72.0

## 4.1.0

### Minor Changes

- 23b8aaf: Let each subagent opt in to specific Pi MCP servers with `mcpServers`. Jobs without a server selection do not connect to MCP servers.

## 4.0.2

### Patch Changes

- 20a3fae: Show a read-only sample widget preview above the Settings options. A divider separates the preview from the Saved preferences and This session groups.
- Updated dependencies [1cbb470]
  - @narumitw/pi-tui-kit@0.71.0

## 4.0.1

### Patch Changes

- fa94ceb: Move session-only widget controls into `/subagents settings` and add a live preview with sample jobs. Display preferences still save immediately, while view, pin, and automatic switching remain session-only.

## 4.0.0

### Major Changes

- d2546c0: Select subagent work tools by exact name. The child Pi validates requested core tools before it receives the task and does not inherit the parent's tool catalog. Neither the core nor the extension tool list accepts CLI patterns or modifiers.
  
  Omitting `tools` now selects no core work tools, just like `tools: []`. To keep the previous read-only default, pass `tools: ["read", "grep", "find", "ls"]` explicitly. Communication tools remain available automatically.

## 3.4.6

### Patch Changes

- 25eef0a: Update the runtime libraries for AgentFS shell execution, Langfuse trace export, Starship pattern matching, subagent ignore rules, and sync daemon XML parsing and glob matching.

## 3.4.5

### Patch Changes

- b216ebc: Preserve complete tool arguments in expanded HTML exports and show pending progress during main-session tool execution without changing final tool results.

## 3.4.4

### Patch Changes

- 49c68d4: Show readable tool summaries and job notifications in the conversation. Keep job identity, state, and message direction visible when collapsed, and render expanded subagent results as Markdown without changing model data or widget behavior.

## 3.4.3

### Patch Changes

- cf7b63d: Put editor widget names and short current count/state summaries in their divider lines. Remove duplicate body titles while retaining safety text, detail rows, privacy modes, and standalone RPC/tool output. In fullscreen Pi, click anywhere in a widget to collapse it to one named line, then click that line to restore the latest content. Preserve independent, session-local disclosure through updates without taking editor focus, changing domain data, or stopping background work. Existing owner controls provide keyboard restoration; regular-mode mouse input remains terminal-owned.
  
  The Kit minor release supplies the named widget state and publisher disclosure APIs. Changesets raises all adopting consumers' Kit dependency floors in the same Version PR. Publish and verify the exact Kit artifact before its consumers.
- Updated dependencies [cf7b63d]
  - @narumitw/pi-tui-kit@0.70.0

## 3.4.2

### Patch Changes

- 54f2700: Preserve fullscreen viewport capture through custom list wrappers so default and configured paging keys reach the focused list. Keep native transcript search, unrelated overlays, free-text modes, paste, and hard cancellation unchanged. Filter Kit key hints according to each screen's capture policy.
  
  Update Recall and File Context to the current Kit dependency range. The selected consumer releases require the fixed Kit patch through Changesets dependency-floor updates.
- e484010: Include the existing package-root CHANGELOG.md in extension tarballs so Pi can show native update notices. Keep Changesets version headings and Pi's first-observation and collapseChangelog behavior unchanged.
- 5120d4d: Preserve TypeBox enum inference for direct imports and Pi's extension loader without changing provider-visible schemas or validation rules. Import Notes schemas from TypeBox, declare its host-provided peer, and complete Worktree's command result contract for the updated Pi APIs.
- 51e74e1: Use the host-injected key formatter for completion and broker-message expansion hints. Omit hints when the action is unbound or the host does not supply renderer key formatting, while preserving expanded content and terminal sanitization.
- Updated dependencies [54f2700]
- Updated dependencies [6c76ef1]
  - @narumitw/pi-tui-kit@0.69.0

## 3.4.1

### Patch Changes

- 5803891: Wake an idle main agent when a subagent job reaches a terminal state. Keep steering delivery for a running main agent and suppress stale completions after session replacement or shutdown.

## 3.4.0

### Minor Changes

- a21d39b: Add opt-in editor status presentation helpers for stable snapshot publication, session-local view controls, and bounded whole-snapshot collections. Keep the existing EditorStatusWidget API unchanged.
  
  Retain visible Progress, Subagents, and Herdr widgets during updates. Add bounded summaries, manual view and item controls, and explicit one-shot compaction policies to Progress and Subagents without changing task state or persistent defaults. Preserve Progress completion retention and keep Herdr observation policies local. Keep tree navigation and manual context compaction separate from response-cycle tracking.
- 106ef89: Add optional `provider` and `model` parameters to `subagent_spawn`. Each omitted value inherits independently from the effective parent model at spawn time. Explicit IDs use exact matching without fallback, including listed case-distinct and provider-prefixed IDs. Only the child checks model registration and current availability. The requested pair bypasses CLI pattern matching and is bound exactly before the child receives its task. A missing or unavailable model fails the job after `subagent_spawn` returns its `jobId`.
  
  Unlisted custom model IDs previously accepted through Pi's CLI now fail, including inherited IDs. Register each exact model in Pi's `models.json` or attach a trusted extension that registers it in the child. Parent-only providers, runtime API keys, and virtual routing state are not forwarded. Reload or replace the session after upgrading to load the new tool schema.
  
  Reject oversized provider and model IDs before character validation. Schema bounds and runtime byte checks use the existing shared 16 KiB child-bootstrap limit without adding a shorter naming limit.

### Patch Changes

- 1e33872: Use task-first widget rows and hide job IDs and tool names by default while preserving saved preferences. Show thinking only when it differs from the main agent's level captured at spawn. Omit redundant running labels and unset timeout text; show elapsed time for running jobs and queued status for waiting jobs.
- 99b7c92: Show provider and model IDs in expanded widget rows only when they differ from the main agent's effective values captured at spawn, matching thinking-level display. Keep inherited and explicit-equal values hidden, and preserve each job's comparison after parent model changes.
- Updated dependencies [a21d39b]
- Updated dependencies [f68aa54]
- Updated dependencies [b062d21]
  - @narumitw/pi-tui-kit@0.68.0

## 3.3.3

### Patch Changes

- Updated dependencies [57eeae7]
  - @narumitw/pi-tui-kit@0.67.0

## 3.3.2

### Patch Changes

- 168248c: Reuse published TUI Kit frame metadata, masked input, configured-key syntax, and interaction ownership while retaining extension-owned settings and cancellation policy. Keep malformed Ticker key strings from suppressing valid reorder shortcuts, and drain Usage settings saves after cancellation.

## 3.3.1

### Patch Changes

- 9edf94b: Show each active job’s spawn-time thinking level in the above-editor widget.

## 3.3.0

### Minor Changes

- 53730f9: Add the `/subagents` job manager and `/subagents settings` route. Support confirmed active-job cancellation and persistent widget, job ID, tool, and timing display preferences without changing model tools or job execution.

### Patch Changes

- 9f80b89: Reuse published Kit interaction ownership for native Progress and Subagents settings while preserving ordered saves, rollback, and durable-save recovery after the screen closes.
  
  Share passive widget framing in Subagents, Tool, Plan Mode, and Cache Hit Monitor. Keep domain rendering and lifecycle ownership local, bound narrow and invalid widths, and retain lazy loading of Kit menus and other interactive APIs.
- 3dd82ec: Add transcript expansion and collapse for child requests and responses using Pi's configured tool-output expansion key.
- Updated dependencies [077137a]
- Updated dependencies [9f80b89]
- Updated dependencies [efc474c]
  - @narumitw/pi-tui-kit@0.66.0

## 3.2.1

### Patch Changes

- dfc020b: Show a sanitized, shortened preview of each active subagent's existing task in the TUI widget without changing the spawn schema or inspection metadata.

## 3.2.0

### Minor Changes

- ca27497: Allow subagent jobs to select Pi's native codemode tool explicitly, with startup readiness verification and unchanged default tools.

## 3.1.1

### Patch Changes

- 68c4b95: Update runtime dependencies and preserve Pi tool-context types through the LSP session lifecycle guard for compatibility with current Pi releases.

## 3.1.0

### Minor Changes

- aec9773: Allow each subagent job to attach validated local skills and trusted extensions with an attested initial tool allowlist.

## 3.0.2

### Patch Changes

- 8abd5b7: Keep generated extension runtime graphs inside Pi's Jiti-loaded TypeScript path to avoid duplicate peer-runtime evaluation during startup. Add measured generated runtimes for Context Management, Herdr, and TypeSafe Search.

## 3.0.1

### Patch Changes

- 99f0bcc: Start subagent jobs from Pi's bundled executable when the package manifest points to a source-only CLI path.

## 3.0.0

### Major Changes

- 99c304e: Replace the legacy orchestration runtime with subagent jobs and authenticated main-agent messaging.
  
  Remove `/subagents`, extension settings, persisted and retained agents, the previous blocking orchestration interfaces, custom agent catalogs, advanced orchestration, alternate transports, trust-aware cwd policy, and extension-owned worktrees.
  
  Use `subagent_spawn`, `subagent_inspect`, `subagent_cancel`, `subagent_wait`, and the context-specific main-agent and child `subagent_send` contracts directly or through a user-designed skill after upgrading, and start a fresh Pi session so stored calls do not request removed tool names or the legacy `subagent_send` schema.
  
  Main agents can send requests to queued or running jobs, and children can send requests to main, while either side answers with the same request ID through `subagent_send`.
  
  A queued main-agent request interrupts active child response waits without consuming the original child requests, so RPC steering can proceed and those waits can be retried.
  
  The package no longer registers or publishes a delegation skill, while the repository keeps `using-pi-subagents` as an example for designing one.
  
  Completion messages follow Pi's global tool-output expansion state and configured `app.tools.expand` binding.

### Patch Changes

- e55825e: Update the repository-only example skill to require independent work or a concrete context-isolation benefit before delegating to a subagent.
