# Recheck Scope overlays when Pi reports usable height

Pi does not give a custom component the height left in the editor dock
after widgets and the footer render. [Scope](../../packages/pi-files/src/scope/ui.ts)
uses a full-width bottom overlay and terminal dimensions instead. The
three spare rows are visual spacing, not a dock height estimate. Revisit
the overlay when Pi reports the available rows and resizes the component
as other panels change.

Kit's [task loader](../../packages/pi-tui-kit/src/components/task-loader.ts)
adds rules and spacing regardless of height. Scope removes that frame on
overflow and keeps the task label in a bounded frame. Drop this step when
the supported loader keeps the label visible at one row.

Repeat the [overlay tests](../../packages/pi-files/test/ui.test.ts) in
regular and fullscreen modes. Vary the footer height, resize during a task
and cancel it. The selection and task label must stay visible, cancellation
must drain the task and closing Scope must leave other overlays alone.
