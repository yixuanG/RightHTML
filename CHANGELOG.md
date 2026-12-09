# Changelog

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
