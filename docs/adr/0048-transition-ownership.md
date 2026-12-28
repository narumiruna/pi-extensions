# ADR: Keep coupled transitions under one owner

## Status

Accepted.

## Context

Splitting a command by screen or operation can give two components authority
over the same transition. Cancellation or a callback can then expose a
partly updated state.

## Decision

Keep operations that must agree on one state change together. Inject
dependencies for testing rather than giving each dependency its own state.

- [BTW](../../packages/pi-btw/src/btw.ts) coordinates menu, request, resume
  and delivery against one thread. Settings, key policy, terminal ownership
  and rendering stay separate.
- The [Chrome browser manager](../../packages/pi-chrome-devtools/src/browser-manager.ts)
  owns attachment, managed launch, port publication and shutdown. A probe
  can reach a launch after cleanup cleared the active promise. Observe the
  latest attempt as well as any active launch.
- [Files](../../packages/pi-files/src/files.ts) shares a single UI across
  context and edit scope, not permission state. Register enforcement before
  awaiting preferences. Cancel old UI before service restoration. The
  [explorer](../../packages/pi-files/src/file-context-explorer.ts) keeps mode
  and request generations together so cancellation invalidates both.
- [Plan mode](../../packages/pi-plan-mode/src/plan-mode.ts) commits session
  state, persistence, tool selection, thinking and mutex ownership in one
  closure. Its interaction coordinator handles questionnaire cancellation
  and interaction changes, not workflow admission.

Goal and Plan answer [workflow mutex requests](../api/workflow-mutex-v1.md#listener-behavior)
synchronously on the same event bus. A payload can throw on property access
or assignment. Ignore malformed attempts locally so one listener cannot
interrupt the others. If emission itself fails, the requester must not
assume it acquired the group.

## Consequences

The coordinators retain multiple entry points. Extracting a helper must not
give it an independent way to publish state. For example, Files drains
service work on shutdown but cannot wait for the menu that requested reload:
reload itself waits for shutdown. See the [Files lifecycle tests](../../packages/pi-files/test/file-context-lifecycle.test.ts)
and [Plan interaction tests](../../packages/pi-plan-mode/test/interaction-coordinator.test.ts).
