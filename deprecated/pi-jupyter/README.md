# 📓 pi-jupyter — Deprecated Jupyter notebook preview for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-jupyter)](https://www.npmjs.com/package/@narumitw/pi-jupyter)
[![Pi Extension](https://img.shields.io/badge/Pi-extension-blue)](https://github.com/earendil-works/pi)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> [!WARNING]
> `@narumitw/pi-jupyter` is deprecated with no replacement, kept under `deprecated/` for
> reference, and no longer part of the active workspace package set. To remove it from Pi:
>
> ```bash
> pi uninstall npm:@narumitw/pi-jupyter
> ```

`@narumitw/pi-jupyter` previewed a Jupyter notebook (`.ipynb`) in a terminal-native panel beside Pi's editor. The panel rendered the notebook saved on disk; it did not run a Jupyter kernel or open a browser webview.

## ✨ Features

- Exposes one `/jupyter` current-state menu for choosing, opening, focusing, refreshing, switching, or closing a preview.
- Opens a non-capturing right-side preview while the normal Pi editor remains usable.
- Detects notebooks used by successful Pi file tools and refreshes after matching tool results.
- Watches the selected notebook's parent directory so ordinary and atomic external saves refresh the panel.
- Loads notebook changes atomically and preserves the last valid preview after cancellation, partial saves, or parse failures.
- Renders markdown and code cells, execution counts, bounded text/error output, and inline image output.
- Displays PNG output as truecolor ANSI half-block thumbnails; other image formats use Pi TUI terminal-image support when available.
- Supports keyboard scrolling, focused scrolling, and mouse resizing from the panel's left border.
- Auto-hides the overlay when the terminal is narrower than 90 columns.

## 📦 Archived reference

To inspect the deprecated package from this repository without installing it:

```bash
pi -e ./deprecated/pi-jupyter
```

## 🚀 Quick start

1. Start Pi in a directory containing a notebook.
2. Run `/jupyter` and choose a notebook. The picker lists top-level `.ipynb` files and also accepts an explicit path.
3. Keep editing normally while the preview follows valid saved changes.
4. Press `Shift+F8` to focus the panel for scrolling, then `Escape` or `F8` to return to the editor.
5. Press `F8` or choose **Close preview** from `/jupyter` when finished.

## 💬 Command

Pi-jupyter registers only `/jupyter`, and it requires Pi's interactive TUI mode. With no arguments
it opens a standard shallow current-state menu. The menu shows the selected filename, open/closed
state, cell count, load time, stale errors, and the fixed 90-column auto-hide threshold.

Primary menu actions depend on the current state:

- **Choose a notebook…** opens a standard dynamic picker for top-level notebooks or an explicit path;
  Escape returns without changing the preview and Ctrl+C closes the flow.
- **Open / Focus preview** performs the most relevant next viewing action.
- **Refresh from disk** keeps the last valid version when a save is incomplete or invalid.
- **Switch notebook…** commits the new path and watcher only after the candidate loads successfully.
- **Close preview** closes the panel and watcher but retains the selection for a later reopen.
- **Controls and shortcuts** opens a standard Back-navigable detail screen.

Loading from the menu is cancellable with Escape. A cancelled or failed load leaves the previous path, content, watcher, scroll position, and panel state unchanged.

### Advanced direct routes

Known actions and nested scroll controls complete after `/jupyter `. Unknown actions, invalid counts, and trailing arguments are rejected.

| Route | Effect |
| --- | --- |
| `/jupyter open [path]` | Open a path, the current selection, or the first discovered top-level notebook. |
| `/jupyter toggle [path]` | Toggle the current preview, or open a supplied path. |
| `/jupyter focus` | Focus the open panel for keyboard scrolling. |
| `/jupyter refresh` | Reload the current selection while preserving the last valid version on failure. |
| `/jupyter close` | Close the panel and watcher. |
| `/jupyter scroll up [lines]` / `down [lines]` | Scroll by a positive line count; defaults to 3. |
| `/jupyter scroll page-up` / `page-down` | Scroll by 12 lines. |
| `/jupyter scroll top` | Return to the first rendered line. |

### Migration from preview commands

The experimental package no longer registers the old slash names. Equivalent routes are:

| Previous command | Replacement |
| --- | --- |
| `/jupyter-preview [path]` | `/jupyter open [path]` |
| `/jupyter-preview-toggle [path]` | `/jupyter toggle [path]` |
| `/jupyter-preview-focus` | `/jupyter focus` |
| `/jupyter-preview-refresh` | `/jupyter refresh` |
| `/jupyter-preview-close` | `/jupyter close` |
| `/jupyter-preview-up [lines]` / `-down [lines]` | `/jupyter scroll up [lines]` / `down [lines]` |
| `/jupyter-preview-page-up` / `-page-down` | `/jupyter scroll page-up` / `page-down` |
| `/jupyter-preview-top` | `/jupyter scroll top` |

## ⌨️ Shortcuts

| Shortcut | Action |
| --- | --- |
| `F8` | Toggle the preview. |
| `Shift+F8` | Focus the preview. |
| `Ctrl+Alt+J` / `Ctrl+Alt+K` | Scroll down/up without focusing. |
| `Ctrl+Alt+D` / `Ctrl+Alt+U` | Page down/up without focusing. |
| Drag the left border | Resize the panel. |

While focused, use `Up`, `Down`, `PgUp`, `PgDn`, `Home`, or `j`, `k`, `u`, `d`, `g`. Use `Escape` or `F8` to release focus.

## 🔒 Security and limits

- Pi extensions run with your full user permissions; install only trusted code.
- An explicitly supplied notebook path may point outside the current project. The extension only reads and watches the selected file; review the path before opening it.
- Notebook previews are limited to regular files no larger than 10 MB.
- Source display is limited to 12 lines per cell and rendered output to 24 lines per code cell.
- PNG decoding accepts non-interlaced 8-bit images and rejects decoded images above 16 million pixels.
- Notebook text, paths, errors, and output are escaped before terminal rendering to prevent embedded terminal controls.
- The extension does not execute notebook code, contact a Jupyter server, or send notebook contents to a separate service.

## 🧪 Limitations

- Preview rendering is intentionally static and does not provide notebook editing or kernel execution.
- Notebook discovery scans only files directly inside Pi's current working directory.
- Rich HTML, JavaScript, widgets, LaTeX, and most MIME-specific output are not rendered.
- Long cells and outputs are summarized rather than interactively expanded.
- An open overlay is hidden below 90 terminal columns and reappears when the terminal is widened; `/jupyter` reports this hidden state.
- Mouse resizing depends on terminal SGR mouse reporting and may require the terminal's selection modifier for text selection.

## 🔎 Keywords

Pi extension, Jupyter notebook, ipynb preview, terminal UI, notebook side panel.

## 📄 License

[MIT](LICENSE)
