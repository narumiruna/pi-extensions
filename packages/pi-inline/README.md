# 🔖 pi-inline — Inline Badges and File Previews for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-inline)](https://www.npmjs.com/package/@narumitw/pi-inline) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Style badges and preview local file citations in Pi's terminal transcript without changing stored messages.
`pi-inline` is inspired by [pi-emphasis](https://github.com/johnlindquist/pi-emphasis).

![Pi transcript showing a Default badge, a Bash copy button, and a hover preview of src/cache.ts lines 3–8](https://github.com/user-attachments/assets/641ddf21-a63d-4f75-8215-74e39a182682)

## ✨ Features

- Display decorative badges, linked badges, and local Markdown links in user and assistant messages.
- Hover over a file link in fullscreen mode to preview local text files, including files outside the workspace, or workspace images.
- Copy local Markdown destinations and whole code blocks with fullscreen copy buttons.
- Drag to copy quoted text with or without Markdown quote markers in fullscreen mode.
- Drag to select a rectangle of Markdown table cells in fullscreen mode.
- Turn on filename lookup for wikilinks in the current session.
- Edit or turn off the system prompt hint for badges and file citations.

## 📦 Install

Pi extensions run with your user permissions. Load only code you trust.

Install from npm or try it for one Pi session:

```bash
pi install npm:@narumitw/pi-inline
pi -e npm:@narumitw/pi-inline
```

From the repository root, install dependencies and build Inline before loading
its package directory:

```bash
npm install
npm --workspace @narumitw/pi-inline run build
pi -e ./packages/pi-inline
```

To keep the built checkout installed, run `pi install ./packages/pi-inline`.
For source development, use `pi -e ./packages/pi-inline/src/index.ts`.

### Migrate from pi-inline-markup

`pi update` does not switch to the new npm name. Run
`pi remove npm:@narumitw/pi-inline-markup` in the original scope, then run
`pi install npm:@narumitw/pi-inline` in the same scope. Add `-l` to both commands
for a project install.

If you load the old checkout path, replace it with `./packages/pi-inline`.
Remove any explicit entry for the former `.pi/extensions/pi-inline-markup/`
extension. Do not load both copies.

## 🚀 Quick start

Start Pi in a directory with a `README.md` file. Send a message containing
`[README](./README.md)` to see a file icon next to the label. In fullscreen mode,
hover over the link to preview the file. Absolute and relative paths outside the
workspace also work for text previews without any setup. If Pi detects Kitty
graphics support, hover over a workspace image link such as
`[Cat Photo](./cat.png)` to see the image.

In fullscreen mode, click **📄** or **🖼️** before a styled file link or linked
badge to copy its Markdown destination, including percent escapes and fragments
such as `#L12`. This does not open or read the file. Click the label or badge
to open the link, or hover over it to preview supported files. Click **📋**
below a fenced code block to copy the source without fences or display wrapping.

In fullscreen mode, where you start a drag inside a blockquote determines what
you copy. Drag from **text** for plain text, or from any **│** border to keep
the Markdown quote levels. For example, dragging across the words in
`│ │ Use WASD` copies `Use WASD`. Dragging from either border to the final
letter copies `> > Use WASD`. Drag vertically along the border to include both
the first and last rows. Both directions work. Inline keeps paragraph breaks
and joins lines wrapped to fit the terminal. It copies displayed text, not
the Markdown source of links or emphasis.

Drag from one cell to another inside the same table to select whole cells.
The clipboard contains one line per selected table row and a tab between
columns, without grid lines or display wrapping.

Both quote and table selections use Pi's normal highlight. When **Copy on
select** (`fullscreenCopyOnSelect`) is on, releasing the mouse copies the
selection and shows `Copied!` on success. When it is off, releasing keeps the
highlight for manual copying. Redrawing an unchanged quote or table keeps
the selection.

## 💬 Commands

Run `/inline` with no arguments in the terminal UI to open the settings menu.
If you used `/inline-markup`, switch to `/inline`; the old command was removed.

- **Wikilinks** changes filename lookup immediately for the current session.
  It starts Off in each new session and after `/reload`. Turning it Off stops
  file indexing and closes any open preview.
- **Prompt Hint** turns system prompt guidance On or Off. Turning it Off keeps
  the saved text.
- **Edit Prompt Hint…** opens a multiline editor with the saved text, even if
  the hint is Off.
- **Code Block Copy** saves and applies immediately, without a reload.
  **Copy button** (default) adds a button below each block. **Click block**
  hides the button and copies about half a second after a single click, leaving
  double-clicking and dragging to Pi. Moving the pointer alone after release
  does not cancel copying. **Off** disables block copying, not file path
  copying. Pi's native selection and `/copy` command still work.
- **Copy Button Position** aligns the code block button **Left** (default) or
  **Right**. It saves and applies immediately.

After a prompt hint change is saved, Pi asks whether to reload. Choose No to
keep the saved change without applying it to the current session. Apply it later
with `/reload` or by starting another session. Cancelling an edit or submitting
an unchanged value does not save or ask for reload. While a save is pending,
Escape does not close the menu, but Ctrl+C closes it immediately. If the save
still goes through, Pi tells you to run `/reload`.

## 🔗 Link and badge syntax

```markdown
[[README]]
[[[README](./README.md)]]
[[[README]]](./README.md)
[`runTests()`](./scripts/run-tests.mjs#L12-L20)
[rename plan](/home/alex/.agents/plans/rename%20plan.md#L2-L5)
```

- `[[label]]` is decorative unless you enable wikilinks. With wikilinks off, the
  badge does not look up, open, or preview a file.
- The two linked badge forms are equivalent. Both use standard local Markdown
  destinations and support hover previews whether or not wikilinks are enabled.
- Ordinary Markdown file links use an image icon (🖼️) for PNG, JPEG, GIF, and
  WebP paths and a file icon (📄) for other paths. Use a plain-text or inline-code
  label with an absolute path or a path relative to Pi's working directory.
  Paths can point outside that directory, including with `../`. Encode spaces
  as `%20` and `#` in a filename as `%23`. The icon does not indicate that a
  file exists or has a preview.
- **Click the label or badge:** For a styled local path with a non-empty `#`
  anchor and no query, the extension sends a `file://` URL without the anchor.
  It does not ask the terminal or editor to jump to a line or heading.
- **Hover over the label or badge:** Use `#L12` for one source line or `#L12-L20`
  (also `#L12-20`) for an inclusive range. These previews show literal source.
  A Markdown heading anchor previews the file without selecting the heading.

When wikilinks are on, `[[README]]` looks up files under Pi's working directory,
`[[README.md|Guide]]` sets a custom label, and `[[./README.md]]` selects an exact
path. If a bare filename matches several Markdown files, the badge previews up
to three. Clicking opens the file at the working directory root if present, or
the only match if the filename is unique. If there is no root match and several
files match, the badge previews files but is not clickable. Unresolved names
also stay non-clickable. The index skips hidden paths, starts on first lookup,
and refreshes five seconds after each scan.

## ⚙️ Settings

User settings use `pi-inline.json` in Pi's agent directory (by default
`~/.pi/agent/`). Project settings are ignored. Use a regular file, not a
symbolic link. If its content is invalid, repair it before saving through the
menu. Settings writes are ordered within one Pi process, not between processes.
Finish saving before editing the file by hand or from another Pi process.
The former `externalPreviewRoots` and `copyButtonStyle` fields are ignored.
Copy buttons now use icons only, even if the saved style was `"text"`.

`codeBlockCopyMode` accepts `"button"` (the default), `"click"`, and `"off"`.
`codeBlockCopyButtonPosition` accepts `"left"` (the default) and `"right"`.
An invalid mode disables block copying. An invalid position uses the default.
Invalid settings block saves until you repair the file. If you edit the file by
hand, reload Pi to apply it.

`promptHintEnabled` accepts a boolean and defaults to `true`. `promptHintText`
accepts a non-blank string, including multiple lines. Line endings are saved as
LF. Do not include terminal or bidirectional controls. Remove both keys and
reload to restore the default:

```text
Use [[label]] for badges.
Use Markdown links with workspace-relative paths for file citations, for example [file](./path/to/file#L12-L20).
```

## 🔒 Security and privacy

Hovering over a local Markdown link can display a file Pi can read, even outside
the workspace. This includes hidden files and files that contain secrets. Avoid
hovering over untrusted links, especially when sharing your screen. Previews
exclude `node_modules` and symbolic links. External PNG, JPEG, GIF, and WebP
links can be opened but not previewed. The extension does not add preview
contents to model context or stored messages.

In the terminal UI, Pi sends the enabled prompt hint to the model provider and
can retain it in session history. Do not put secrets in the hint. Editing or
turning it off does not remove text from earlier requests or stored history.

## 🚧 Limitations

- Rounded badges require a font with Powerline glyphs.
- Copy buttons and **Click block** require fullscreen SGR mouse reporting
  and apply to finished user and assistant messages. In regular mode or when
  Pi does not expose fullscreen viewport and selection information, the
  extension leaves native selection unchanged and retains the saved settings.
- Quote selection requires fullscreen mouse reporting. Keep the drag inside
  one top-level blockquote in a finished user or assistant message. Nested
  quotes and paragraphs are supported. Other blocks inside a quote (such as
  lists, tables or code), layouts that cannot be matched to the rendered
  message, and drags outside the quote use Pi's native selection.
- Table selection applies to top-level Markdown tables in finished user and
  assistant messages. Drag from inside one cell to a cell in the same table.
  Drags across tables or outside the table, unrendered grids, and unsupported
  Pi fullscreen renderers use native text selection instead. Table selection
  requires fullscreen SGR mouse reporting. It was tested with Pi 1.8.0 and
  1.9.1. Regular mode is unchanged. If you switch to fullscreen during a
  session, run `/reload` to enable quote and table selection on the new renderer.
- Block copying applies to complete, nonempty fenced blocks at the top level.
  If decoration would change the original rendering, the extension leaves the
  code block unchanged. Buttons need enough room for their label.
- Hover previews require fullscreen mode, OSC 8 hyperlinks, and mouse movement
  reports without a button press. Pi does not request these reports in tmux,
  Zellij, or GNU Screen.
- Opening a `file://` link depends on your terminal. If Pi and the terminal
  viewer run on different hosts, the URL can resolve on the wrong host. Do not
  rely on these links to open remote files.
- Text previews show up to 16 KiB of a regular UTF-8 file. For a line-anchored
  preview, the first requested line must start within the first 256 KiB.
- Image previews require Kitty graphics and display a static PNG, JPEG, GIF, or
  WebP image. The preview keeps the original pixel dimensions when the image fits
  above or below its link. Otherwise, it scales down without changing the aspect
  ratio. The extension has no fixed source size limit, but the image decoder
  and available memory still set practical limits. If a preview is unavailable,
  you can still open the link.

## 🔎 Keywords

Pi extension, terminal Markdown, inline badges, wikilinks, file citations, hover previews.

## 📄 License

MIT. See [`LICENSE`](./LICENSE).
