# Conversation presentation

Pi shows a job's `label` instead of its routing ID in collapsed conversation entries. If a name is already in use by a retained job, Pi Subagents adds a suffix such as ` (2)`. Without a label, the conversation can show the start of the task. If that excerpt has no visible text, it uses a job number. Inspect always uses a job number for unlabeled jobs.

## Waiting and completion

- **Still running · wait timed out** means only this wait ended. **Job timed out · stopped** means execution ended. **Message arrived** means a child request or response interrupted the wait. The message can be from a different job.
- **Waited** measures this call. **Job age** measures time since the job was created, including time in the queue. Neither value is a countdown to the execution timeout.
- When a job ends, Wait shows a short receipt with the state, wait duration, and any error or limitation count. The separate completion notification shows elapsed time, any error, the first limitation and a result excerpt. `completed` means the job finished, not that its tests passed.
- Each tool sends one progress update when execution starts. The final result or error replaces the pending message. These updates do not change delivery or enter model history.

## Questions and replies

**Subagent → Main · needs reply** asks the main agent, not the user, to respond. Replies show the matching question (`Q:`) and answer (`A:`) when available, even if other messages arrived between them. **Accepted** does not mean the recipient read the message. A duplicate reply cannot replace the first accepted reply.

Each question, answer, and result preview uses at most 512 Unicode code points. The view shows at most two lines below 72 columns and one line at wider sizes. An ellipsis indicates omitted text. Child content is not user authorization.

## Inspect

The collapsed view counts all retained jobs and shows up to five rows: failed, timed out, partial, then the longest running or queued jobs, followed by completed and cancelled jobs if space remains. Rows show the explicit label or job number and a known failure category or elapsed time when available. The view never uses raw errors or task excerpts as Inspect labels.

**More** breaks down the remaining retained jobs by state. **No longer retained** counts removed jobs separately.

## Expansion and history

Use Pi's `app.tools.expand` binding (`Ctrl+O` by default). If the action is unbound or the host lacks key formatting, there is no hint. Expanded calls and results show arguments and IDs. In HTML exports Pi keeps call headers collapsed. If the header lacks the job label, the collapsed result shows it. The expanded result includes the arguments. Wait and completion render the recorded result as Markdown, with errors and limitations listed separately. Expanded child messages retain the security envelope and plain-text body. If the saved header is incomplete, the view shows the recorded request and job IDs when available.

The renderers use recorded data, not live jobs. Older entries can lack labels, timings or quoted text. Expand them to inspect the original data. The extension records display snapshots in `details.display`, separate from the tool result JSON and message text sent to the model. Session history and extensions can access these snapshots. Do not put secrets in labels, tasks or messages.

Pi owns the tool shell and background. Below three columns, the host's minimum content width and padding can exceed the viewport.
