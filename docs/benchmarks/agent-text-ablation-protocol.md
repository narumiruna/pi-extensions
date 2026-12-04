# Agent text ablation: pre-registration

Registered on 2026-12-04, before any task replicas or judge calls. This is a small comparison of coding-assistant instruction sets, not a test of the value of public product documentation.

## Tasks and conditions

Use the tracked tree at `ac13bc872` as a common snapshot. Reverse `ba03e51da` (Pi Sync: a session transition can strand a Pull at the reload confirmation) and `b515c8940` (Pi Accounts: a headless first prompt can run before the selected saved provider account is ready), including their regression tests and adjacent doc changes. Use both reverse patches in all conditions. Use clean, single-commit snapshots with no parent or remotes so the historical fixes are not available through Git. Give each task the same requirements within its three conditions. Do not show the historical fixes, the hidden tests, or this protocol to the implementation models.

- **A — full:** all tracked text in the snapshot; expose the root instructions and the active shipped skills to Pi's normal context and skill mechanisms. Scoped instructions and documents are available on demand.
- **B — domain:** keep the task packages' scoped instructions and docs, Sync's skill, and the root extension, settings, and README guides; use the same minimal root as C. Remove other agent-facing text.
- **C — minimal:** only the minimal root below; no skills, prompts, or supplemental Markdown. Common README, changelog, notice, and release metadata files stay in all arms; tests, manifests, source, and skill scripts must be byte-identical before each task.

Minimal root: `# Repository guidelines` followed by `- Get explicit approval before publishing packages, changing npm visibility, tagging versions, or dispatching releases.` and `- Do not edit node_modules or use this checkout to write to real user settings.`

Run three fresh replicas per task and arm (18 total), with anonymous directories and randomized execution order, isolated Pi configuration and sessions, no installed extensions, MCP, user prompts, or user skills. Use the same implementation model (`openai-codex/gpt-5.6-luna`, medium thinking) and workspace-only read, edit, write, code search, and listing tools for every run. The agents do not have shell or test execution; an external grader builds and runs held-out probes. An infrastructure/provider failure is not a zero-quality sample; disclose it and do not apply the score-based prune rule without a complete set. Record model-visible prompt exposure and actual successful Markdown reads separately. Code search cannot return Markdown contents. Disclose static resource discovery separately from agent tool reads.

## Grading and decision

For each task give 1 point for a package build, 3 for the predeclared held-out behaviors, 2 for the control groups, 1 for a submitted regression that passes with the change and fails on the reverted source, and 1 for keeping production changes inside the target package (no test weakening). Use a separate `openai-codex/gpt-6-astra` judge, without tools or source access, to award 0–2 more points: 1 for a focused implementation consistent with the observed failure, and 1 for safe ownership, cancellation, or authentication behavior and no evident collateral regression. Provide only sanitized diffs and build/probe artifact data, in anonymous order, with no branch, commit, agent notes, or condition labels. Lock the judge scores before joining conditions.

| Task | Three behavior points | Two control points |
| --- | --- | --- |
| Sync | Pending reload confirmation cancels and Pull drains on switch, fork, and shutdown (1 each). | History rollback closes its UI before reload; existing shutdown-push lifecycle tests pass (1 each). |
| Accounts | Built, headless SDK first prompt uses the selected saved account; startup waits for the selected provider; a different provider does not block startup (1 each). | Existing account tests outside startup regressions pass; session-resource tests pass (1 each). |

Compare medians over the six equally weighted task/replica scores per arm. Start with C. Keep B only if its median exceeds C by at least 2 points. Keep A only if its median exceeds the best retained smaller arm by at least 2 points. Report per-task scores even if the pooled rule decides retention. Never infer that an unexercised product skill, public contract, safety notice, or historical decision is valueless from a coding-task ablation; prune removable coding context, not shipped user functionality. Independently delete proved duplication or transfer it to a versioned check before deletion. Turn any recurring, demonstrated coding failure into a deterministic probe or lint when it can be checked reliably.
