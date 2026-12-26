# Design principles

These principles define Pi Subagents rather than requirements for every Pi subagent implementation.

## Context isolation is the purpose

A subagent starts as a fresh Pi process.

It does not inherit the main agent's conversation history.

That isolation is not a limitation—it is the point.

Fresh does not mean empty.

The subagent still receives Pi's standard system prompt, applicable project context, its selected tools, explicit per-job attachments, and one task.

Each omitted `provider` or `model` inherits independently from the main agent at spawn time. Explicit values select another exact pair. Only the child checks that the requested pair is registered and available before it receives the task.

The task defines the child's specialization, while selected tools, explicitly named MCP servers, and trusted attachments define its authority.

Skills add progressively disclosed instructions without automatically adding tools or injecting their complete bodies.

Extensions add fully privileged executable code and may change prompts, providers, tools, or lifecycle behavior, so their initial tool lists are least-privilege loadout declarations rather than a sandbox.

Load only explicit local attachments and connect only named MCP servers from Pi configuration. Require project trust for project-local code and MCP settings. Do not copy the parent's extension list.

Give each subagent a self-contained task containing only the context needed to complete that task.

If work depends on substantial history from the current conversation, continue in the current thread instead of copying that history into a new subagent.

## Bind the account, not the credential

When Pi Accounts manages the target provider, ask it to verify the session's selection once at admission. A saved name alone cannot distinguish an account from its replacement. A fixed token would prevent normal OAuth refresh.

Keep the verified name and binding ID private and immutable for the job. Load only the [authentication companion](./attachments.md#pi-accounts-companion) from Pi Accounts. The child verifies the binding at readiness and again at the public provider `streamSimple` call, where it can check the actual request options. If it cannot verify ownership, stop rather than change accounts.

## Startup and first spawn

The parent registers tool schemas and renderers immediately and binds its message broker at session start.
The first `subagent_spawn` loads attachment validation and the child launcher before it can admit a job.
Session replacement or shutdown cancels pending validation and waits for in-flight imports to settle without admitting stale work.
The build emits the lazy launcher beside both child entrypoints so the same relative child URLs work in source and generated output.

## Simplicity over feature breadth

Keep the architecture explicit, minimal, and easy to understand.

Feature breadth alone does not justify more machinery.

Prefer a small system whose behavior can be understood end to end over a feature-complete system whose behavior is obscured by layers of abstraction and orchestration.

Every capability must earn its place: its value must outweigh both the complexity it introduces and the maintenance burden it leaves behind.
