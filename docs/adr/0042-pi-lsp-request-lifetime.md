# ADR: Scope Pi LSP capabilities and diagnostics to one invocation

## Status

Accepted.

## Context

Each invocation starts a client rather than sharing a long-lived server
connection. The client cannot maintain a registry of dynamic capabilities.
A server can publish diagnostics while the client is still making requests,
and it can use a different spelling of the same file URI.

## Decision

Advertise static capabilities. Include literal code actions as well as resolve
support because some servers require both to offer deferred edits. Resolve
only actions that need an edit and only when the server advertises resolution.
A rejected advertised request is an error, not evidence of missing support.

Match file publications by normalized local path, folding case on Windows.
For example, Marksman can send `file:///c%3A/dir/a.md` for
`file:///C:/dir/a.md`. Normalize repeated separators but keep non-file
identifiers such as `untitled:` and `jdt:` opaque. For adapters with an
empty-pull grace period, retain nonempty diagnostics already received before
the pull. Do not let a provisional empty publication end the wait.

Guard lazy UI getters during shutdown. Publish the closing promise before
aborting any invocation because abort callbacks can reenter the session.
Drain all siblings. Try graceful shutdown first, then close and, if necessary,
kill a process that did not exit. A shutdown error can fail a successful
operation but must not replace an earlier operation error.

On Windows, only treat `.com`, `.exe`, `.cmd` and `.bat` as explicit
executable suffixes. A dotted npm command such as `server.v2` can still
need a `.cmd` shim. Node cannot launch batch files directly, so use
`cross-spawn` to quote the command and arguments for `ComSpec`. Launch
native executables directly.

## Consequences

The client can reuse information from the same invocation without carrying
capability or diagnostic state across sessions. The grace period adds bounded
latency on affected servers. See the [client tests](../../packages/pi-lsp/test/lsp-client.test.ts),
[session tests](../../packages/pi-lsp/test/session-lifecycle.test.ts) and
[runner tests](../../packages/pi-lsp/test/runner-lifecycle.test.ts).
