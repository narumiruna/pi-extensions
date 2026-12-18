# ADR: Preserve AgentFS virtual file identity through execution and display

## Status

Accepted.

## Context

Pi can normalize Unicode spaces, file URLs, and Windows paths for the host.
A host spelling can identify a different virtual file. Injecting filesystem
operations alone is not sufficient: Pi's reader probes the host before it calls
those operations, and the default edit preview can read a host file.

## Decision

Resolve a tool path in the virtual namespace. Bind the
[file operations](../../packages/pi-agentfs/src/tools.ts) to that path instead
of using a host path supplied by Pi. Use a text-only reader and render
supplied text and completed diffs without host hyperlinks or speculative reads.

Sanitize terminal controls in the
[renderers](../../packages/pi-agentfs/src/renderers.ts), not in stored names or
tool payloads. Word wrapping can trim significant spaces or hide whitespace-only
text. Wrap sanitized text by display cells, then apply theme styles to each row.

## Consequences

The terminal can show a different spelling from the stored name. Display text
must not be used to select a file. This decision covers the replacement tools,
not other SDK routes that can access the host.

See the [integration guide](../../packages/pi-agentfs/docs/integration.md),
[workspace tests](../../packages/pi-agentfs/test/workspace.test.ts), and
[renderer tests](../../packages/pi-agentfs/test/renderers.test.ts).
