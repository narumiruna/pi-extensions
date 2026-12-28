# ADR: Verify the exact child model before sending a subagent task

## Status

Accepted.

## Context

Pi's CLI matches model patterns, but a subagent request specifies literal
IDs. The parent cannot validate the pair against its own catalog: an attached
extension can register a model in the child. A cached list of chat models
can also outlive credentials or filters.

## Decision

Read the parent model once after asynchronous attachment checks. Fill each
omitted ID from that pair and send the resolved selection through the private
bootstrap, not CLI model flags. Treat the child's initial model as provisional.

Refresh the provider offline before looking up the exact registration.
Pi's public model setter checks a configured-auth snapshot before fresh
authentication, and refresh can rebuild registered model objects. Check
current chat availability for that provider. Bind the registration if the
initial pair or definition differs.

Model selection applies defaults and waits for `model_select` hooks. Verify
the result before restoring the requested thinking level, which Pi limits
to the selected model's capabilities. Recheck the selection and availability
before reporting readiness: selection hooks can change credentials or filters
without changing the registration.

## Consequences

An admitted job can fail before any model receives its task. The parent
enforces a startup deadline because `setModel` does not accept an abort
signal. Readiness covers synchronous thinking hooks, not later asynchronous
work that Pi does not await.

See the [child probe](../../packages/pi-subagents/src/child-readiness-probe.ts),
[selection tests](../../packages/pi-subagents/test/child-readiness.test.ts)
and [bootstrap tests](../../packages/pi-subagents/test/process-model.test.ts).

## Attachment and bootstrap limits

Bound the scan of declared resource trees before Pi resolves manifest
overrides. Check project trust for the resulting enabled resources, not
every match in the declarations. An override can exclude a match before
the child loads it.

Reject a provider or model ID that alone exceeds the shared bootstrap
byte limit before scanning its characters or sanitizing it. Such an ID
cannot fit even if all other fields are empty.
