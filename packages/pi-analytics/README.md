# 📈 pi-analytics — Understand Pi Activity Without Sending Data Away

[![npm](https://img.shields.io/npm/v/@narumitw/pi-analytics)](https://www.npmjs.com/package/@narumitw/pi-analytics) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Measure local model, skill, tool, and provider reliability activity without storing conversation or tool content or sending analytics elsewhere.

## ✨ Features

- Compare model calls, skill use, and tool performance over time.
- Distinguish recovered provider errors from terminal failures.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-analytics
```

Try the published package without installing:

```bash
pi -e npm:@narumitw/pi-analytics
```

Build and try a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-analytics run build
pi -e ./packages/pi-analytics
```

Pi extensions run with the Pi process's user permissions, so install only trusted packages.

## 🚀 Quick start

Complete at least one Pi response, then run:

```text
/analytics
```

Choose a time range. Large all-time histories can be slow to open because the dashboard scans local records.

Open **Response cycles** to compare requested models with the IDs providers reported. A routed alias can resolve to different models across calls. **Not reported** does not identify the underlying model or its price.

## 📐 Metric definitions

### Response cycles and LLM calls

A **response cycle** can include retries, compaction recovery, tool follow-ups, and queued continuations before Pi settles. Active work is not part of the dashboard.

An **LLM call** is a logical generation, not an HTTP attempt. If Pi reports `429 → 429 → 200` and the generation succeeds, Analytics counts one LLM call, three observed HTTP responses, and two recovered provider errors.
Cache-warming requests lack an assistant lifecycle and are excluded from these counts. Measuring them separately would require Pi to identify the request kind and signal completion.

### Skills

Pi does not expose a first-class skill-invocation event or tell input observers whether later handlers accepted a command.
Treat **User initiated** as evidence of a `/skill:<name>` input and **Model initiated** as evidence of a successful built-in `read` of the discovered `SKILL.md`. Other ways of loading a skill, such as `bash` plus `cat SKILL.md`, are not visible to this metric.

### Tools

Pi does not expose enough information to distinguish a call blocked by another extension from other tool errors, so both count as errors.

### Provider reliability

Some adapters omit HTTP responses, so **observed provider errors** may undercount failures.
An HTTP 200 alone does not prove recovery: the stream can still fail. A successful generation in the same cycle can show recovery even if Pi does not report a 200.

## 🔒 Security and privacy

Analytics stay in `<pi-agent-directory>/pi-analytics/` until cleared. The records include model IDs, tool and skill names, timing, and error categories.
The extension does **not** store prompts, responses, thinking content, tool arguments or results, raw error messages, HTTP headers, cwd/project/file paths, session names or IDs, or credentials.

A failed or interrupted write can leave gaps in the metrics. Node filesystem cancellation is best-effort, so an operating-system request that has begun may still finish.

### Clear analytics data

Choose **Data & privacy → Clear analytics data…** and confirm. A concurrent write can land before or after the clear.
If physical cleanup is incomplete, the logical clear still stands. Stop other Pi processes and clear again to retry cleanup.
File deletion does not guarantee secure erasure from the storage medium.

## 🧭 Legacy SQLite data

Versions that used Turso/SQLite stored data in:

```text
<pi-agent-directory>/pi-analytics.db
<pi-agent-directory>/pi-analytics.db-wal
```

The JSONL version does not open, import, migrate, delete, or rewrite these files.
New analytics start empty.

If legacy history matters, stop every old Pi process first and preserve both files together.
If it does not matter, stop every old Pi process before deleting both files manually.
Never copy or remove only the main DB while an old process may still own its WAL.

## 🔎 Keywords

Pi extension, Pi coding agent, local analytics, agent skills, tool usage, model calls, provider reliability, JSON Lines, content-free metrics.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
