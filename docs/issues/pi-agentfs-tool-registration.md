# Remove the type assertion for mixed AgentFS tool definitions

[Tool registration](../../packages/pi-agentfs/src/tools.ts) collects
different schemas and renderers. Their `ToolDefinition` types are invariant,
so the list uses a double assertion. It does not change any definition:
Pi must still validate each tool's arguments against its own schema before
execution.

Remove the assertion when the registration path accepts all four concrete
definitions without widening their input types. Type-check the package,
verify the same four tools in the SDK and CLI and check that invalid
arguments never reach a tool's implementation.
