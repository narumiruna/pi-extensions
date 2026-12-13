# 🪢 pi-otel — Export Pi Traces with OpenTelemetry

[![npm](https://img.shields.io/npm/v/@narumitw/pi-otel)](https://www.npmjs.com/package/@narumitw/pi-otel) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Export Pi coding-agent and durable conversation traces to an OpenTelemetry collector or [Langfuse](https://langfuse.com/).

## ✨ Features

- Follow a Pi run across retries, model calls, tool use, and compaction.
- Track usage and costs without exporting prompts or replies.
- Embed tracing in a multi-session host or opt into the experimental durable conversation adapter.

## 📦 Install

Install from npm:

```bash
pi install npm:@narumitw/pi-otel
```

Try the published package without installing it:

```bash
pi -e npm:@narumitw/pi-otel
```

Build and load a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-otel run build
pi -e ./packages/pi-otel
```

Supported Pi runtimes require Node.js >=22.19.0.
The durable adapter targets experimental Pi durable APIs within the peer ranges in [`package.json`](./package.json); review its [compatibility and upgrade checks](./docs/durable.md#compatibility) before enabling or upgrading it.
Pi extensions run with your user permissions. Review the [data-export behavior](#-security-and-privacy) before enabling tracing.

If you switch from `pi-langfuse`, uninstall it before loading `pi-otel` to avoid duplicate tracing and slash commands, then follow the [settings migration instructions](#settings).
If you stay on `pi-langfuse`, keep your existing settings unchanged. Host applications switching to `@narumitw/pi-otel` or `@narumitw/pi-otel/durable` can keep their Langfuse factory names.

## 🚀 Quick start

Start an OpenTelemetry Collector with the OTLP HTTP receiver enabled. Save this as `~/.pi/agent/pi-otel.json`:

```json
{
  "backend": "otlp",
  "endpoint": "http://localhost:4318/v1/traces"
}
```

Restart Pi, run a prompt, then use `/otel` → **Flush completed traces for this session** to send completed traces to the collector. Model and tool metadata are exported; prompts, replies, and tool contents stay local by default.

For Langfuse instead, use `/otel` → **Set up Langfuse for this Pi agent directory** and restart Pi.

## 🧩 Host application embedding

A host that manages multiple Pi sessions can share one process-level runtime and create one tracing controller for each session:

```ts
import { DefaultResourceLoader, createAgentSession } from "@earendil-works/pi-coding-agent";
import {
  createLangfuseRuntime,
  createPiLangfuseSession,
} from "@narumitw/pi-otel";

const runtime = await createLangfuseRuntime({
  config: { environment: "production" },
  // publicKey, secretKey, baseUrl, and release may come from standard Langfuse env vars.
});

const tracing = createPiLangfuseSession(runtime, {
  traceName: "support-agent",
  sessionId: hostSessionId,
  userId: accountId,
  tags: ["support"],
  metadata: { tenant: tenantId },
  captureContent: false,
  onTraceId: (traceId) => correlateTrace(hostSessionId, traceId),
});

const resourceLoader = new DefaultResourceLoader({
  ...hostResourceOptions,
  noExtensions: true, // Keep auto-discovered extensions out of this controlled host session.
  extensionFactories: [{ name: "langfuse", factory: tracing.extension }],
});
await resourceLoader.reload();
const { session } = await createAgentSession({
  ...hostSessionOptions,
  resourceLoader,
});
await session.bindExtensions({});

tracing.setRequestId(incomingRequestId); // Applies to the next root trace only.
await session.prompt(userPrompt);

// When this session ends:
await tracing.dispose();
session.dispose();

// Once, after every hosted session has been disposed:
await runtime.shutdown();
```

Create the runtime once per process, create a separate controller per Pi `AgentSession`, and explicitly dispose the controller because `AgentSession.dispose()` does not emit Pi's `session_shutdown` event.
The controller's extension factory may be reused when that session's resource loader reloads, but it must not be attached to another active `AgentSession`.

Do not also auto-load this package's default extension into a session that uses `tracing.extension`, or that session will be traced twice.
Restart the process to switch export connections.

For a generic OTLP receiver, import `createOtelRuntime` from the same package (or from `/durable` for a durable host) and call it with `{ endpoint, headers, serviceName }`.
Pass that runtime to the same session or durable observer factory. Only `endpoint` is required; use explicit options, not environment variables, to configure the OTLP connection.
Set `captureContent: false` on embedded observers for metadata-only tracing; the default extension's JSON settings do not configure those observers.

For embedded Langfuse sessions, pass `env: false` to disable environment lookups. The default extension uses its settings file instead.

Use metadata rather than tags for IDs with many distinct values. Even with content capture disabled, custom metadata leaves the host.
Treat custom metadata, tags, session IDs, user IDs, request IDs, and trace names as exported data.

## 🧱 Durable host applications

**Experimental:** Install compatible Pi durable, Chord, and Pi AI dependencies explicitly. Check the [peer ranges](./package.json) before upgrading.

```ts
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createLangfuseRuntime,
  createPiLangfuseDurableConversation,
} from "@narumitw/pi-otel/durable";

const runtime = await createLangfuseRuntime(); // Standard Langfuse credentials/environment.
const tracing = await createPiLangfuseDurableConversation(runtime, {
  harness, // Existing, authorized host-owned Harness.
  conversationId: conversation.id,
  context: BACKGROUND_CONTEXT,
  sessionId: hostConversationId,
  userId: accountId,
  applicationId: "support-service",
  captureContent: false,
});
const submission = await conversation.submit({
  type: "input", content: userPrompt, requestId: incomingRequestId,
}, executionContext);
const result = await submission.wait(executionContext); // Host execution responsibility.
await tracing.observeSubmission(submission.id); // Optional committed-status reconciliation.
await tracing.dispose(); // Observation only; does not abort work or close the Harness.
// After every controller using this shared runtime has ended:
await runtime.shutdown();
```

Create one observer per conversation and retain submission IDs for explicit reconciliation after gaps.
Late attachment and overflow provide snapshots, not complete event replay. Do not rely on tracing to resume paused recovery.
See the installed [durable API guide](./docs/durable.md) for the compatibility matrix, ownership, per-request correlation, privacy projections, recovery semantics and limitations.
The host remains responsible for authorization, storage, execution cancellation/recovery, callback-owned work and shared-runtime shutdown.

<a id="settings"></a>

## ⚙️ Settings

Settings apply to the Pi agent directory, not a project or an individual conversation. Edit `<getAgentDir()>/pi-otel.json` (normally `~/.pi/agent/pi-otel.json`).

`pi-otel` no longer reads `pi-langfuse.json`. To switch from `pi-langfuse` and keep your Langfuse settings, rename that file to `pi-otel.json` in the same directory without changing its contents. Do not overwrite an existing `pi-otel.json`.

Keep the file private (`chmod 600 ~/.pi/agent/pi-otel.json`). Restart each Pi process to change the backend, endpoint, credentials, or service name; `/reload` cannot replace the process-owned exporter.

### OTLP collector

Use `"backend": "otlp"` with the full HTTP or HTTPS traces URL, including the receiver path (usually `/v1/traces`).
The exporter sends OTLP/HTTP protobuf, not gRPC. The URL must not contain credentials, a query, or a fragment.
For authentication, supply literal headers, for example `"headers": {"Authorization": "Bearer YOUR_TOKEN"}`. Use HTTPS. If a local HTTP collector needs headers, use a loopback IP such as `127.0.0.1` or `[::1]` instead of `localhost`.

### Langfuse

Use `"backend": "langfuse"` or omit `backend` as in existing settings. Choose the Langfuse setup action in `/otel`, or save the literal keys manually:

```json
{
  "publicKey": "pk-lf-...",
  "secretKey": "sk-lf-...",
  "baseUrl": "https://us.cloud.langfuse.com",
  "captureContent": false
}
```

Set `baseUrl` for your region or self-hosted instance. Restart Pi after changing `environment` or `release`. For compatibility, Langfuse captures content by default; set `captureContent` to `false` to keep raw content local.

During setup, leave a key field empty to keep the saved key. A blank base URL selects the default.

Use Langfuse Cloud or self-hosted Langfuse >=4.59.0 for [v4 OTLP ingestion](https://langfuse.com/integrations/native/opentelemetry).

## 🔭 What is traced

For coding-agent runs, distinguish the outcome of the whole run from individual attempts. A failed attempt can be followed by a successful retry. Likewise, an HTTP sequence such as `429 -> 200` does not by itself indicate a failed generation.

Provider request snapshots reflect what this extension sees, not necessarily what goes over the wire. Later extensions can replace the payload. Cache warming is excluded because Pi does not expose a reliable request-kind and completion signal.

When analyzing costs, do not add reasoning or long-cache token subsets to totals or substitute estimated component sums for provider totals. A missing cost can mean unknown pricing, not free usage. See the [durable API guide](./docs/durable.md) for the separate durable trace format.

## 💬 Commands

Use `/otel` to check tracing status and find the settings file. The old `/langfuse` command is deprecated, not the Langfuse backend or its settings.

## 🔒 Security and privacy

With content capture enabled, traces can contain user prompts, model responses, tool arguments, and tool results.
These may include source code, file contents, shell output, or other sensitive project data.
Review the destination's retention and access controls before enabling the extension. Use HTTPS for remote receivers because HTTP does not encrypt credentials or trace data.

Metadata includes Git branch names, commit ids, working directory, session and leaf ids, the configured `userId`, model identity, usage, cost, aggregate counts, and allowlisted response-header values.
This metadata remains exported when `captureContent` is `false`.
Branch names and diagnostic header values can contain operational details.
A `userId` can identify you if you set it to an email address or real name.
Choose a pseudonymous value when that matters, or leave `userId` unset to export no user at all.

The built-in mask protects configured export credentials but is not a general secret scanner.
Set `"captureContent": false` when prompts, provider-request snapshots, responses, tool content, and free-form provider error messages must stay local. Turn it on only for trusted receivers.

## 🔎 Keywords

Pi extension, Pi coding agent, Langfuse, LLM observability, OpenTelemetry, tracing, generations, tool spans, token usage, AI agent monitoring.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
