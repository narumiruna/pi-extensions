# Usage queries and provider targets

[Back to README](../README.md#-commands)

## Choose a provider target

A target is the provider-owned account, organization, project, team, or workspace used for one usage query.
Providers without target discovery query immediately; a single returned target is selected automatically without saving settings.
When several targets exist, `/usage` remembers an explicit selection by provider and reuses it only while it remains in a fresh listing.
A missing remembered target reports **Selection required** instead of querying another target silently.
Use **Select <target>…** for the current provider or **Change <target>…** for a ready current or individually viewed provider.

Viewing another provider may open one target prompt after that provider is queried lazily.
Cancelling changes nothing.
Authentication and target membership are revalidated before saving an explicit selection, then resolved again before billing is queried.
**View all configured providers…** never opens nested target prompts; view an unresolved provider individually to select its target.
Background refresh also remains non-interactive and reports `selection required` until `/usage` completes the choice.

For credentials, endpoints, and provider-specific meanings, see the [provider guides](./providers/README.md).
For selection storage, see [Settings](../README.md#-settings); the [Fireworks guide](./providers/fireworks.md#account-selection-and-migration) covers its legacy-field migration.

## Check Codex usage history

Choose **/usage → Usage history** with the current built-in Codex login. See [report availability and units](./providers/openai-codex.md#usage-history). In TUI, Escape goes back or cancels a pending read. In RPC, select **Back** to return.

- If the account cannot be verified or sign-in expires, check the active account and `/login openai-codex`, then reopen `/usage`. Do not use a Codex CLI token as a fallback.
- If the plan is unknown, use **Try again** after the account is available. A denied or unavailable report can indicate restricted access or an endpoint that is not deployed. Choose **Back** for another report.
- After a timeout or rate limit, wait before retrying. If a breakdown is missing, try another grouping. A malformed or oversized report is not a zero balance. Account discovery is limited to 64 KiB and individual reports to 512 KiB.
- If results look stale, return to **Usage history** and select **Refresh history**. Check the reported update time, coverage and UTC range. Daily dates are inclusive. Unreported items are not evidence of zero usage.

### Optional live comparison for account owners

Only use a separate authorized test environment. No live comparison is required for the offline tests. These reports follow [Codex's backend client](https://github.com/openai/codex/tree/bfefb0f2f158c0e5e0ba4d7a20a23c41ac74432c/codex-rs/backend-client/src/client); live login acceptance, endpoint rollout, payload sizes and numerical agreement are unverified. Do not assume live parity from offline tests. Publishing, tagging, changes to npm visibility and release dispatch require separate maintainer approval.

1. Confirm Pi and Codex use the same user and workspace. Compare reports with the same dates, snapshot time and units. Do not share tokens, IDs, response bodies or unredacted screenshots.
2. On a personal plan, compare one five-hour and one weekly period, a model breakdown, both daily ranges, signed credit events where available, and turn counts. Allow for reporting delay and displayed precision.
3. On a workspace plan, compare model and token-type totals separately from credits. For example, `team` uses the workspace token report for credit fields, while `business` uses a separate credit report. Check top plugin and skill counts for each available account.
4. If a report is denied, confirm you can still see current limits and open another eligible report. Record only the report name, account family, range and redacted differences.

Synthetic examples from the menu tests (32-column TUI and RPC excerpts):

```text
Plan history · 7 days
Usage as of 2026-09-02 12:00:00
UTC
Coverage: incomplete. Some
periods may be missing.
Amounts and times are
approximate. Recent usage may be
delayed.

→ 5-hour limits
  Weekly limits
  Back
```

```text
RPC selection: Usage history → Plan history
Report unavailable
Access denied for this report.
Choices: Try again | Back
```

## Codex Fast mode

See [Codex Fast mode](./providers/openai-codex.md#codex-fast-mode) for eligibility, routing, settings, and fallback behavior.

## Redeem a Codex usage reset

See [Codex reset redemption](./providers/openai-codex.md#redeem-a-codex-usage-reset) for confirmation, cancellation, and safe retry behavior.
