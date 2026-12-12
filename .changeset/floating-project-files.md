---
"@narumitw/pi-files": minor
"@narumitw/pi-tui-kit": minor
---

Read a project text file in a searchable, read-only floating window with `/files open <path>` or by clicking a local Markdown link in a fullscreen message. Viewing a file does not queue context or change edit permissions. Dragging from inside a file window keeps selection and copying inside its borders.

Floating document reviews leave space for the standard editor and footer when possible. In fullscreen mode, click a floating document review or the editor to switch focus. You can type and send prompts without closing the file viewer. Use the title bar to minimize, maximize, restore, or close the review. An accent-colored border and bold title show when the review has focus, as in Pi BTW. The optional `focusShortcut` is unbound by default. Set or clear it for file viewers under `/files` → Settings → Viewer focus shortcut.
