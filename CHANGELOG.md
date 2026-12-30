# Changelog

## 1.0.0 — 2026-12-30

Editing a page now covers what people do to one: change words, format them, restyle, duplicate, move and delete elements, undo and redo, next to an agent that works on the same file. The design was settled in two rounds of independent reviews.

**Editing**

- **Text formatting.** Drag over text (no click first) and a bar offers Bold, Italic, Underline, Strikethrough, Inline code and Link, next to AI edit; `⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K` do the same, and with only a caret they apply to what is typed next. The author's own tags, classes and entity spellings stay byte for byte: a format wraps them, and only what must be split is split.
- **Element properties.** The label on the selected element (`Text p.lead ▾`) is a button now. Its panel turns a text block into a paragraph, heading 1–4 or quote, switches a list between bulleted and numbered, sets alignment, text color, background and font size, edits a link's address or an image's source, alt text and size, and edits `class`, `id` and `title`. The path at the top reaches the link inside a paragraph or the section around it. Styles go into the element's `style` attribute, one declaration at a time, and the panel says when the page's CSS overrides one.
- **Duplicate, move, delete.** For any element, from the same panel or by key: `⌘D`, `⌥↑` `⌥↓`, `⌫`. A copy leaves the `id`s behind. Backspace never deletes an element right after typing, nor a container of several blocks.
- **Undo and redo** for finished edits (`⌘Z`, `⇧⌘Z` or `Ctrl+Y`), 50 steps, from the page and from the editor around it. Each message says what changed ("Deleted Text “Numbers are…”").
- `Esc` drops an edit and offers to restore it.
- Fixed `Shift+Enter`: the line break was written as a line feed, which the page collapses to a space once the edit is over. It is a `<br>` now. `⌥Enter` does the same, as in RightMD. Pasted lines keep their breaks too.
- Fixed opening a paragraph whose source is indented: it no longer grows while it is edited.
- Fixed entity spellings (`&mdash;`, `&hellip;`) being lost after a line break added in the middle of a text.
- `<pre>` blocks that start on a new line can be edited, and keep that line break and every spelling in them.
- A click on words that cannot be edited in place says why, instead of nothing.
- After each edit the new source is parsed and compared with what was meant: a change the browser would read differently (a link inside a link, a row the parser moves out of its table) is refused, not written, and **Restore** brings back what was typed (or copies it, where its place has changed).
- A file marked read-only is no longer written over; the editor says it could not save.

**Working next to an agent**

- **Both sides are kept** when the file changes on disk in one place while you edit another. An edit being typed is left alone until it is finished. The merge can be looked at and undone.
- **Conflicts** show the two versions side by side, with what each choice drops. Writing over the disk checks the version you saw: if the file changed again, the comparison is refreshed instead. Your choice can be undone, and your version copied.
- **Nothing typed gets lost.** An edit still open when the T3 Code panel closes or moves is saved, down to the last key, and so is a half-typed property; what could not be saved is there when the file is opened again. The web editor asks before its tab closes with unsaved text.

**Interface**

- **Narrow panels.** The T3 Code panel is laid out by its own width, from 360 px: the file name stays readable, the outline is a drawer, buttons wrap as a group.
- The save state (Unsaved, Saving, Saved) stands beside the file name; a save that failed says why and offers Retry.
- **AI edit**: choose the chat from a menu instead of cycling through them; the keys are on the buttons; `⌘Enter` works from anywhere in the box.
- Interact mode has its own bar with the way back, and hides the selection. Source view shows the cursor's line and column, and the outline jumps inside it. The outline marks the heading you are reading.
- The file picker groups recent and project files, marks the open one, and offers to create `about.html` for `about`. The start page explains what to do.
- Settings list every shortcut. "Page width", which did nothing, is gone; "Text size" is called what it is, the source view's font size.
- Dialogs in the T3 Code panel keep the keyboard focus inside and give it back. Plainer words throughout, in both languages.

## 0.2.1 — 2026-12-09

- Clicking a RightHTML citation chip (plain click or `⌥`-click) in the main chat or a side chat now jumps to and flashes the quoted element or text span with a 3-pulse blinking locate highlight.
- Fixed side-chat quote routing in T3 Code Extensions: `.html` files opened from a composable side chat now stage and send `⌘L` quotes, mount `Ⓗ` chip bars, handle `/html` slash commands, and resolve cross-worktree file paths strictly against that side chat instead of leaking into or submitting the main conversation.
- Retained side-chat origin metadata when a side-chat tab is closed, deleted, or read-only, requiring explicit target choice before staging or sending rather than silently falling back to the main thread.
- Hardened T3 Code 0.1.15 internal store discovery against renamed Vite chunks and Web Worker bundles.

## 0.2.0 — 2026-12-09

- Native **T3 Code Extensions** plugin (`t3code/`, published to the T3 Extensions Community via root `plugin.json` and `t3code-extension` topic): docks RightHTML directly inside T3 Code's right panel with on-demand ephemeral loopback preview (no always-on port-4527/4529 gateway), Electron-hardened iframe sandbox, ShadowRoot CodeMirror 6 source mode, native `⌘L` composer review-comment chips, `Ⓗ` chip bar coexisting cleanly with RightMD, `/html` & `/html-locate` slash commands, and native T3 settings.
- Single-click direct text editing: clicking any text-editable element immediately opens `contentEditable` with the caret placed at the click point (shared across the standalone web editor and T3 Code extension).

## 0.1.0 — 2026-12-04

First release. RightHTML is forked from [RightMD](https://github.com/yixuanG/RightMD)
0.3.0 and keeps its bridge, installer and harness integrations.

- Live page preview of `.html` / `.htm` files in a sandboxed iframe served from a
  separate, read-only preview origin.
- Click to select an element; the toolbar shows its tag and source lines.
- Edit text in place (double-click or `Enter`): only the element's bytes change;
  entity spellings and untouched children are kept.
- `⌘L` quotes an element (its exact source and line range, plus a CSS selector for
  script-drawn content) or selected text to the agent.
- `html_locate` / `/html-locate` flash an element by line range, selector or text.
- Editable source mode (CodeMirror) that keeps the place when switching.
- Interact mode (`⌘E`) to use the page normally.
- Claude Code mod (`/html`, `/html-locate`, `Ⓗ Selection` chips), MCP server for
  Codex, Antigravity and other harnesses, `npx righthtml install`.
- `scripts/corpus.mjs` checks byte-exact round trips on a folder of real HTML.
- In T3 Code, the editor in a thread's preview browser sends a selection to that
  thread as a visible message (**Send now**, through `t3 thread send`) or copies a
  reference to paste. T3's headless Claude sessions never take the quote queue, and
  a page opened by a harness other than Claude Code always copies the reference.

### Hardening before release

- Review fixes: mixed line endings, BOM and entity spellings survive edits; undo
  cannot carry one file into another; a force-save no longer hides a newer conflict.
- The shell pairs each commit with an active edit. A visual draft survives an
  external change and `⌘S` commits it immediately. Source mode stays visible
  while saving changes and when a save conflicts.
- Deep pages (thousands of nested elements) no longer overflow. Parser copies,
  script clones and `<template>` content are quote-only.
- Root-relative URLs (`/x.css`, `<base href="/…">`) load in the preview. CSS
  rewrites preserve literal strings and comments, and `srcset` handles decoded
  whitespace between candidates.
- Child frames are selected as a whole in edit mode.
- Preview CSP: `form-action 'none'`, plain `http:` from other hosts blocked;
  the editor confines preview navigation to this machine.
- SVG and MathML text is quote-only.
- Visual edits need real input: the runtime marks an edit `trusted` only when it
  began with a real double-click or `Enter` and real typing, paste or drop reached
  the element, and the editor refuses edits a page script posts or makes itself.
- The editor reads from its own text whether the page runs scripts. A page
  without them is served with scripts
  blocked (`?__rhns=1`: a per-response CSP nonce only the runtime carries,
  `script-src-attr 'none'`, `object-src 'none'`, meta refresh made inert) and
  edited right away. A page with scripts runs them and is locked for visual
  edits until you choose **Allow for this file** or **Block scripts & edit**
  (with **Run scripts** to switch back). The editor checks a random load id in
  every runtime message and pauses editing on unexpected document loads. With
  scripts blocked, ordinary links in the preview frame stay on the open page.
- Nothing the preview sends writes the file unless the page may write (its
  scripts blocked, or allowed). In a locked page, `⌘S` saves nothing and says
  to press it outside the page. A realign or a quote popover opened from that
  page does not save first. Forwarded shortcuts and unprompted quotes count
  only while the page holds the focus. **Block scripts & edit** and **Run
  scripts** save before reloading.
- The runtime opens a `MessageChannel` at startup. Revision reports, edits
  and forwarded keys must arrive on that channel. A replacement document,
  including a self-reload after **Allow for this file**, pauses editing until
  you switch modes in the editor. An editor preview request fails if the
  target becomes too large or stops resolving to HTML.
- Every visual edit shows "Edited `<tag>` · Undo" for 8 seconds; undo restores the
  text from before the edit and saves it. The last 10 visual edits of a file can
  be stepped back.
- The preview names the file revision it served, and the editor re-reads the
  file when that is not the text it holds (a write between the two reads, a
  reload with unsaved text), so locations always match the page.
