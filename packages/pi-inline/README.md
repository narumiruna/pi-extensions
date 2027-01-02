# 🔖 pi-inline — Inline Badges and File Previews for Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-inline)](https://www.npmjs.com/package/@narumitw/pi-inline) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Style badges and preview local file citations in Pi's terminal transcript without changing stored messages.
`pi-inline` is inspired by [pi-emphasis](https://github.com/johnlindquist/pi-emphasis).

![Pi transcript showing a Default badge, a Bash copy button, and a hover preview of src/cache.ts lines 3–8](https://github.com/user-attachments/assets/641ddf21-a63d-4f75-8215-74e39a182682)

## ✨ Features

- Use decorative badges, linked badges, or session-only wikilinks in messages.
- Hover over file citations to preview text or workspace images.
- With Pi Files, open project text files in a searchable window from **📄**.
- Copy file destinations, code blocks, quotes, and table cells in fullscreen mode.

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
`[README](./README.md)` and hover over the link in fullscreen mode. With Kitty
graphics support, try a workspace image link such as `[Cat Photo](./cat.png)`.

In fullscreen mode, click the **label or badge** to let Pi open the link.
Left-click **📄** before it to copy the original Markdown destination. You
can press on either cell and release on the other. If you drag outside the
icon, Pi handles text selection instead, even if you return to the icon.

With a compatible
[`@narumitw/pi-files`](https://www.npmjs.com/package/@narumitw/pi-files)
loaded, **📄** offers two actions for project files:

- **Copy path** copies the original destination, including escapes and fragments such as `#L12`.
- **Open in window** shows the whole file in Pi Files without adding it to a prompt.

Click an action or use Up/Down and Enter. Press Escape or click outside to
cancel. If no viewer is available, **📄** still copies immediately. This also
applies to external paths and links with queries. **🖼️** always copies the
image destination. If an icon wraps to the next line, click either cell of the
icon to copy the path or open the action menu.

Links and badges inside fenced code blocks stay literal, including when Pi
expands a leading tab before the fence. Click **📋** below a code block to copy
the source with its original tabs.

In fullscreen mode, where you start a drag inside a blockquote determines what
you copy. Drag from **text** for plain text, or from any **│** border to keep
the Markdown quote levels. For example, dragging across the words in
`│ │ Use WASD` copies `Use WASD`. Dragging from either border to the final
letter copies `> > Use WASD`. Drag vertically along the border to include both
the first and last rows.

Drag between cells in one table to copy a rectangle. Paste into a spreadsheet
to use the tabs between columns and line breaks between rows. A single empty
cell does not count as a selection. In a larger rectangle, empty cells keep
their positions.

Turn off Pi's **Copy on select** to keep the highlight and copy manually.

### Ask your agent to use `[[badges]]` (optional)

`pi-inline` displays `[[label]]` as a badge without changing the system prompt.
You can type badges yourself. If you want your agent to use them in replies,
send it a request like this:

```text
Add this rule to APPEND_SYSTEM.md in my Pi agent directory if it isn't already there.
Create the file if needed and keep my existing instructions.

Use [[label]] for short status badges in replies, such as [[Done]] or [[Blocked]].
```

Run `/reload` after the edit. The default file is `~/.pi/agent/APPEND_SYSTEM.md`.
If a trusted project has its own `.pi/APPEND_SYSTEM.md`, Pi uses that file
instead of your personal one.

## 💬 Commands

Run `/inline` with no arguments in the terminal UI to open the settings menu.
If you used `/inline-markup`, switch to `/inline`; the old command was removed.

Enable **Wikilinks** for filename lookup in this session. For code blocks,
choose **Click block** if you prefer a single click instead of a copy button.

## 🔗 Link and badge syntax

```markdown
[[README]]
[[[README](./README.md)]]
[[[README]]](./README.md)
[`runTests()`](./scripts/run-tests.mjs#L12-L20)
[rename plan](/home/alex/.agents/plans/rename%20plan.md#L2-L5)
[build log](file:///tmp/build%20log.txt#L12-L20)
```

- `[[label]]` is decorative unless you enable wikilinks. Use either linked
  badge form above to specify a file without enabling wikilinks.
- Use a path relative to Pi's working directory, an absolute path, or a local
  file URL (`file:///…` or `file://localhost/…`). Other hosts are not supported.
  Encode spaces as `%20` and `#` in a filename as `%23`. If a path contains a
  tab, pi-inline does not add a file action. A file icon does not prove that
  a file exists.
- A link immediately after inline code keeps its file action. Badge syntax
  does not extend a Markdown link beyond its closing parenthesis.
- Use `#L12` or `#L12-L20` (also `#L12-20`) to preview literal source lines.
  Clicking the link opens the file, not the line or heading.

With wikilinks on, use `[[README]]` for filename lookup and
`[[README.md|Guide]]` for a custom label. If several files share a name,
use an exact path such as `[[./README.md]]` to avoid ambiguity.

## ⚙️ Settings

To edit settings by hand, use a regular file, not a symbolic link, at
`pi-inline.json` in Pi's agent directory (normally `~/.pi/agent/`). Finish
saving before editing the file by hand or from another Pi process. Repair
invalid settings before saving through the menu.

Run `/reload` after manual edits. Opening `/inline` alone does not apply
changes to `codeBlockCopyMode`.

The extension ignores the former `promptHintEnabled`, `promptHintText`,
`externalPreviewRoots`, and `copyButtonStyle` fields. Saving other settings
leaves these fields unchanged.

## 🔒 Security and privacy

Hovering over a local Markdown link can display a file Pi can read, even outside
the workspace. This includes hidden files and files that contain secrets. Avoid
hovering over untrusted links, especially when sharing your screen. Previews
exclude `node_modules` and symbolic links. External PNG, JPEG, GIF, and WebP
links can be opened but not previewed. The extension does not add preview
contents to model context or stored messages.

Updating the extension does not remove formatting hints from earlier requests
or stored session history.

## 🚧 Limitations

- Rounded badges require a font with Powerline glyphs.
- File actions, copy buttons, **Click block**, and quote and table selection require
  fullscreen SGR mouse reporting and finished user or assistant messages.
  Keep drags within one top-level quote or table. After switching to fullscreen
  during a session, run `/reload` to enable clicks across both cells of **📄**
  and quote and table selection.
  Table selection was tested with Pi 1.8.0 and 1.9.1.
- Hover previews require fullscreen mode, OSC 8 hyperlinks, and mouse movement
  reports without a button press. Pi does not request these reports in tmux,
  Zellij, or GNU Screen.
- Opening a `file://` link depends on your terminal. If Pi and the terminal
  viewer run on different hosts, the URL can resolve on the wrong host. Do not
  rely on these links to open remote files.
- Image previews require Kitty graphics. The image decoder and available
  memory can limit which images you can preview.

## 🔎 Keywords

Pi extension, terminal Markdown, inline badges, wikilinks, file citations, hover previews.

## 📄 License

MIT. See [`LICENSE`](./LICENSE).
