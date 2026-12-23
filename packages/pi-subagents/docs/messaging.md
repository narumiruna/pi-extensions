# Pi Subagents messaging and lifecycle

Main and child processes have separate `subagent_send` definitions. The main agent starts a request with an active job ID as `recipient` and answers a child request with its `requestId`. A child omits `requestId` to ask the main agent a question and provides it to answer a pending main-agent request. See [Tools](./tools.md) for the parameter schemas.

## Delivery and waiting

Child requests, responses, and terminal completions use Pi steering while the main agent is running. If it is idle, they start a new model turn. A completion does not require a pending `subagent_wait` call.

A main-originated request to a queued job waits for the child RPC prompt to be accepted, then uses Pi steering to reach the running child. After RPC accepts steering, the runtime interrupts active child response waits without consuming their original requests. The child may retry `subagent_wait` for a response it still needs.

Caller cancellation before RPC delivery starts rolls the request back. Once delivery starts, cancellation stops only the caller's wait: the request may still arrive and remains answerable until delivery fails or the job terminates. A wait timeout likewise stops only that wait, not the job or the underlying message request.

A child response arrives asynchronously in the main session and interrupts the next active main-agent `subagent_wait`, including when the response arrived immediately before the wait started. The first accepted response wins; repeated responses acknowledge the existing response without replacing it.

Each job may have up to four unresolved or answered-but-not-consumed requests across both directions. Requests and responses are limited to 48 KiB and 1,992 lines so their envelopes fit Pi's model-text bounds. Terminal jobs, unknown requests, cross-job responses, responses from the request originator, and stale session identities throw. Successful sends and responses return `{ requestId, accepted, duplicate }`.

## Job lifecycle

A job starts `queued`, becomes `running`, and reaches exactly one terminal state: `completed`, `partial`, `failed`, `timed_out`, or `cancelled`. Job execution timeouts start after Pi accepts the RPC prompt. The runtime retains up to 32 recent terminal records for up to 24 hours in the current extension session; inspection reports removed records through `omitted.jobs`.

When a job is cancelled or ends, the parent revokes its messaging access and rejects pending child waits. Session replacement and shutdown cancel active work, suppress stale completions, and close the messaging channels and any TCP listener.

## Transport selection

The parent selects one transport before launch. It does not retry a failed IPC launch or message over TCP.

- **Standard Node.js launching its own Pi CLI:** The executable name in `process.execPath` must be `node` or `node.exe` (case-insensitive). The runtime must confirm that it is not a single executable application. Each child uses a private Chord IPC channel. The parent binds the channel to the job and session generation. The child cannot select another job by sending an ID. No messaging listener or bearer token is needed. The parent requires a successful handshake before it sends the task. A missing or disconnected channel fails the job.
- **Renamed Node.js executables such as `node-custom`, explicit `piExecutablePath`, Bun, standalone Pi, or an unrecognized runtime:** The first such launch starts a shared TCP listener on `127.0.0.1` with an ephemeral port. Each job receives a random token bound to its job and session generation through a private pipe, not the command line or initial environment. Each call opens its own connection. A wait uses abortable long polling.

Both transports keep Pi RPC on standard input and output for prompts and steering. File descriptor 3 carries bootstrap data and descriptor 4 reports child readiness. Node IPC uses a separate channel.

A reply to the child keeps its request slot until the child confirms receipt over IPC or the TCP response is flushed. Cancellation stops the wait even if the child is waiting for the parent to acknowledge receipt. If the parent already accepted the receipt, cancellation does not undo it. An undelivered reply keeps its slot. The parent keeps up to four consumed replies per active job for replay.

For authorization boundaries and credential exposure, see [Security and privacy](../README.md#-security-and-privacy).

## Verifying other launchers

Launcher fixtures check arguments, descriptor layout, and token handling. They do not prove native Bun or pi-rust process behavior. Before changing TCP support, test each native launcher in an isolated Pi directory with a local provider. Exchange a question and reply in each direction, cancel a pending wait, retry it, and exit the session. Verify that messaging uses authenticated loopback TCP without Node IPC and that the child and listener both stop.
