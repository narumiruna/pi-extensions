# ADR: Keep Mistral allowance reads optional in Pi Usage

## Status

Accepted and implemented in [PR #2040](https://github.com/narumiruna/pi-extensions/pull/2040). This record moves the rationale out of source comments without changing behavior.

## Context

The [Mistral Vibe billing client](https://github.com/mistralai/mistral-vibe/blob/e76235b203b8965af584e88e69284bc704c31a1f/vibe/app_server/_billing.py) reads separate subscription and budget routes. The standard-key evidence in the [Mistral provider guide](../../packages/pi-usage/docs/providers/mistral.md#contract-evidence) distinguishes those routes from daily billing usage and the Enterprise Admin API. A member may be able to read the subscription but lack permission to see the budget; a platform may not serve budget data at all.

## Decision

- Require a subscription result. Unlike the Vibe client, Pi Usage does not report a failed subscription read as an empty success.
- Keep the budget optional so limited permissions, an absent route, or a timeout do not discard valid plan details. Reserve time for final request validation; cancellation and stale-context errors still propagate.
- Normalize percentages to avoid floating-point noise in the report; display rounding is a separate choice.

## Alternatives

- **Require both billing requests to succeed.** This loses valid plan details when a member lacks permission to see the budget or when the optional request takes too long.
- **Use daily billing usage or the Admin API.** These routes do not provide the same standard-key access and monthly Vibe allowance semantics.

## Verification

The [Mistral query tests](../../packages/pi-usage/test/mistral.test.ts) cover the official origin, route selection, permission failure, required subscription failure, and cancellation. The [adapter tests](../../packages/pi-usage/test/adapters.test.ts) cover normalization, pay-as-you-go precedence, and the terminal display.
