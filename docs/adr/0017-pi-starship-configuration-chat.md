# ADR: Give Starship configuration chat temporary control of the terminal

## Status

Accepted.

## Context

The configuration chat needs a scrollable history and a fixed editor with
the footer preview at the bottom. Pi recommends one renderer. The chat uses
a separate native viewport, but never runs it alongside the parent renderer.

## Decision

The parent overlay owns the handoff, not the child layout. Wait for mounting
and the current input callback to finish before switching renderers. Abort
root work immediately even when a nested overlay has focus. Restore terminal
input before waiting for a late stream, and join both terminal cleanup and
agent work before releasing the draft or opening review.

Give native viewport, editor and message actions priority over chat shortcuts.
Search navigation belongs to a focused search overlay. In the parent, match
whole keys so control bytes in a framed paste are not commands. In the child,
route even fragmented pastes to the focused component without interpreting
shortcuts. Native submission clears the editor, so restore input submitted
while cancellation settles.

Use the parent registry for streaming to preserve current credentials, provider
selection and header transforms without a second credential store. Keep the
transcript in memory. Resolve bundled resources from the owning package in both
source and generated builds. Freeze active snapshots at entry. Only the private
draft is editable. Serialize reads, mutations and diagnostics under a directory
key distinct from the core file queue to avoid recursive admission. Validate
and preview synchronously inside the mutation.

## Consequences

- A native edit preview reads before execution, so allow it only for the draft.
  Preserve final diffs rather than reread changed files. Process final tool calls
  even without a streaming update. Sanitize display copies, not agent payloads.
- Track one response identity across partial and final message objects before
  requesting a frame. Anchor against the previous frame and match row content
  after reflow: Markdown decoration changes width independently. A temporary fit
  must not resume automatic scrolling. Keep the preview outside the history.
- Rebuild themed components to discard captured colors. Seed expansion from
  the parent once, then keep chat and per-tool choices local across rebuilds
  and cancelled review.

See the [runtime contract and test evidence](../../packages/pi-starship/docs/configuration-chat-runtime.md)
and [draft isolation tests](../../packages/pi-starship/test/settings-draft.test.ts).

Cleanup ownership changes when the child factory returns. Native layout
can schedule a render before startup, so the factory must stop a child
it fails to return. If Pi rejects the overlay before handing back a
handle, release the host listeners even if Pi skips disposal. External
disposal can also resolve the overlay before terminal restoration ends.
The command must await cleanup and report its failures in either case.

An `agent_end` listener can enqueue messages after the agent's last poll.
After the prompt settles, continue queued work only while the chat is
live and the run has neither failed nor been cancelled.
