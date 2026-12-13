# 🕒 pi-stamp — Add Timestamps and Timing to Pi's Transcript

[![npm](https://img.shields.io/npm/v/@narumitw/pi-stamp)](https://www.npmjs.com/package/@narumitw/pi-stamp) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Add a quiet, right-aligned timestamp after each user and assistant message in Pi's interactive transcript.

![Pi transcript with right-aligned timestamps and the time to first content and total response time](https://github.com/user-attachments/assets/42e899b6-efa4-4cd3-b731-be4a0ef4e93f)

## ✨ Features

- Choose how to display local time, dates, and time zones.
- Compare response timing, output throughput, and tool duration.
- Check model provenance, token usage, and estimated cost without adding stamps to model context.

## 📦 Install

Install from npm:

```bash
pi install npm:@narumitw/pi-stamp
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-stamp
```

Try this package from a local checkout:

```bash
npm --workspace @narumitw/pi-stamp run build
pi --no-extensions -e ./packages/pi-stamp
```

The isolated local command avoids loading an installed copy at the same time.
Install only from sources you trust because Pi extensions run with Pi's permissions.

## 🚀 Quick start

Load the extension and use Pi normally.

```text
Your message
                                 14:32:08

Assistant reply
                                 14:32:11
```

Run `/stamp` → **Presets**. In the TUI, move through the list to preview metadata on the original assistant rows, then confirm to save. Use **Settings** for individual fields, timing, or tool stamps. Settings edits save immediately.

In RPC, use `/stamp` to configure the extension without previews or transcript entries.

## ⚙️ Settings

The canonical user file is:

```text
~/.pi/agent/pi-stamp.json
```

Pi's configured agent directory replaces `~/.pi/agent` when applicable.
To show Taipei time with only the requested model and reported call cost, use:

```json
{
  "timeZone": "Asia/Taipei",
  "showRequestedModel": true,
  "showCallCost": true
}
```

After manual edits, run `/reload`. If the file is invalid, fix it before saving through `/stamp`; the running process keeps its last valid settings.

Read the [settings reference](./docs/settings.md) for all fields, preset contents, legacy-setting compatibility, precedence, and persistence guarantees.

## 🕰️ Timestamp and response timing

The clock shows message creation time, not completion. Use `responseTiming: "detailed"` to compare the wait for first content with the total response time:

```text
14:32:08 · first 0.8s · total 3.2s
```

First content can be text, thinking, or a tool-call update. These times are local observations, not provider latency or guaranteed time to first token. Response timing excludes tool execution even when the stamp appears after the tool block.

Use Pi's transcript expansion action (`app.tools.expand`, `Ctrl+O` by default) to inspect exact UTC and Unix millisecond times. Older stamps can show only the observations they retained.
Relative labels such as `3m ago` remain unavailable because they would require periodic background refresh and lifecycle cleanup.

### Output throughput

Enable **Show output throughput** in `/stamp` Settings (`showOutputThroughput: true`) to add an average rate to the timing row:

```text
14:32:08 · first 0.8s · total 3.2s · 42 tok/s
```

This average includes waiting and reasoning time but excludes tool execution. It is **not server generation speed**.

### Time since user

Use `showTimeSinceUser` with `responseTiming: "duration"` to compare one response with the whole wait since the latest user message:

```text
14:32:08 · response 3.2s · since user 1m 24s
```

Time since user includes tool calls, retries, pauses, and even idle time before resuming. Steering or a queued follow-up resets it when it becomes a new user message.

## 🧾 Assistant provenance and usage

A compact stamp can look like:

```text
14:32:08 · 3.2s
claude-sonnet-4-6 · thinking high · 842 tok · est $0.018
```

With both model fields enabled, compact layout keeps distinct requested and response models:

```text
requested-alias → provider-response-model · 842 tok
```

Thinking level is Pi's effective turn setting, not evidence of how the provider reasoned. Provider support varies. The `est` label marks Pi's cost estimate, not a bill.

### Cost since user

Enable `showCostSinceUser` to compare the final call's estimated cost with the total since the latest user message. The total can also include reported costs for intermediate calls, tools, retries, and cache warming:

```text
claude-sonnet-4-6 · thinking high · 842 tok · est $0.009 · since user $0.039
```

Missing costs can leave the total incomplete.

## 🛠️ Tool timing

Enable `toolStamps` to see local duration and outcome after the complete tool block:

```text
tool read · 1.3s · success
tool bash · 2.5s · error
```

## 🔒 Security and privacy

Stamps are Pi custom session entries that appear in the interactive transcript but stay outside model context.
Tool arguments, output, result details, and IDs are not shown in tool stamps.
Response IDs and diagnostic summaries can be sensitive. Check `showResponseId` and `showDiagnostics` before expanding the transcript, especially after upgrading from legacy settings. Hiding recorded fields does not erase them.

## 💾 Persistence and compatibility

Changing settings does not rewrite session history. Older stamps remain readable after `/reload` or resume.
Messages and tools created before `pi-stamp` observed them are not backfilled because Pi cannot insert a new custom entry at an older session-tree position.

## 🚧 Limitations

- Pi does not expose a public decorator for built-in message rows, so message stamps appear separately.
- In short regular-mode terminals, the Presets menu can push changed Stamp rows into scrollback; enlarge the terminal to see them while selecting.
- Another extension can append transcript entries at the same lifecycle boundary, so strict visual adjacency between independently loaded extensions is not guaranteed.

## 🔎 Keywords

Pi extension, Pi coding agent, message timestamps, assistant provenance, token usage, tool timing, transcript metadata, TUI metadata, TypeScript Pi package.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
