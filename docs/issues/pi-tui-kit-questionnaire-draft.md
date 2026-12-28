# Remove the default questionnaire editor's draft snapshot when Pi supports exact submission

Pi TUI 1.12.0's `Editor.submitValue()` expands paste markers, trims the
result and clears the editor before calling `onSubmit`. The
[questionnaire adapter](../../packages/pi-tui-kit/src/components/questionnaire-editor.ts)
captures the expanded draft before dispatch so answers and notes can keep
their outer whitespace. A custom editor can trim deliberately. Its submitted
value wins even if it equals the trimmed draft.

Remove the snapshot comparison only when all supported default editors
can return the untrimmed expanded text. Check [raw paste and validation](../../packages/pi-tui-kit/test/questionnaire.test.ts),
[undo](../../packages/pi-tui-kit/test/questionnaire-editor.test.ts) and
[synchronous and asynchronous custom submissions](../../packages/pi-tui-kit/test/questionnaire-review.test.ts)
for both answers and notes.
