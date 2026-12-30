# Architecture

One machine, no cloud. The bridge, installer and harness integrations come from
[RightMD](https://github.com/yixuanG/RightMD); the HTML editing parts are new.

```
┌──────── Claude Code ────────┐      ┌──────── MCP harnesses ────────┐
│ mod/ starts the bridge,     │      │ adapters/mcp/ starts the bridge,│
│ polls quotes into the box   ├──┬───┤ opens files, resolves references│
└─────────────────────────────┘  │   └────────────────────────────────┘
                                 │ HTTP + SSE, token
┌────────────────────────────────▼──────────────┐
│ server/  bridge 127.0.0.1:4527                │
│  · serves web/dist (the editor shell)          │
│  · hash-checked read/write of .html, watching  │
│  · quote queue, locate events (SSE)            │
│ server/preview.mjs  preview origin :4529       │
│  · read-only, no cookie, capability URL        │
│  · page instrumented by html-core + runtime    │
└───────────────┬───────────────────────────────┘
                │
┌───────────────▼──────── editor shell (web/) ───────────────────────┐
│ tabs · quote popover · CodeMirror source mode · merge, conflicts   │
│ app.text = the file's source, the only model                       │
│ ┌──────── <iframe sandbox="allow-scripts"> (preview origin) ─────┐ │
│ │ the page, with data-rh-loc on every element                    │ │
│ │ preview-runtime/runtime.js: hover, select, edit, flash  ◄──────┼─┼─ postMessage
│ └────────────────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────┘
```

## The idea: source offsets, not a document model

Page builders import HTML into their own model and export it again, which rewrites
the file. RightHTML never does. `html-core` parses the source with parse5
(`sourceCodeLocationInfo`), which follows the same HTML parsing algorithm as the
browser, so the tree it sees is the tree the page starts with. Every element
written in the source is identified by **`loc`**, the offset of its start tag.

- **Instrument** (`instrument`): the copy served to the iframe gets
  ` data-rh-loc="<loc>"` inserted into each start tag (before `/>` only when that
  slash really closes the tag), plus the runtime `<script>` right after `<head>`.
  The parsed tree of the copy equals the original's apart from the attribute;
  `scripts/corpus.mjs` checks this on real files. The preview also passes a
  `root`, `/<capability>/f/<site root>`, which `instrument` (and `rebaseCss`
  for served stylesheets) puts in front of root-relative URLs in markup, so
  `/app.js` and `<base href="/slides/">` resolve under the capability path; the
  corpus check compares the trees with that prefix taken out again. The runtime
  tag also names the revision it was instrumented from (`data-rh-rev`, see
  "Page and text in step" below).
- **Edit** (`applyEdit`): a change names a `loc` and replaces a byte range in
  the original text: an element's content, or one attribute. Nothing outside the
  range is touched.
- **Content from the page** (`serializeItems`): after an in-place edit the
  runtime sends the element's new children as items: text, an original child
  element by `loc` (copied byte for byte, or rebuilt from its own items if its
  text changed), or a new inline element (`br`, `b`, `a` …; anything else is
  unwrapped). Changed text is re-spelled against the original (`respell`): the
  unchanged prefix and suffix keep their raw spelling (`&amp;`, `&nbsp;`, line
  breaks), only the changed middle is escaped, minimally.
- **Guards**: `isContiguous` (the element's children sit in the source in
  order and cover its content — false where the parser moved nodes, e.g. text
  after `</body>` or foster-parented table content) and `textEditable`
  (contiguous, text plus inline elements only, not inside `<svg>`/`<math>`,
  where contentEditable does nothing, and above depth 512, past which Chrome
  attaches elements somewhere else than parse5 does). The shell asks before
  letting the runtime start an edit. The tree walks use explicit stacks, so a
  page nested thousands of levels deep is indexed, not a stack overflow.
- **Copies**: the parser rebuilds formatting elements that were still open
  (`<p><b>x</p>y</b>` gives two `<b>`), and scripts clone elements. A copy
  carries its original's start tag and so its `data-rh-loc`. `indexElements`
  indexes the first one in document order, the one written in the source, and
  lists the rest in `copies`; in the page, the runtime keeps the attribute on
  the first element that claims a location (a `MutationObserver` from the top of
  `<head>`) and removes it from later copies, which are then quote-only like
  anything a script drew. The runtime never starts an edit on a location several
  elements share, and reports the nearest ancestor with a location of its own.
  `<template>` content is neither indexed nor instrumented: the page shows
  clones of it, which are script-made.

## The flows

**1. Select and edit in place.** A single click in the page selects the element under
the pointer (the runtime reports its `loc`, label and CSS selector) and immediately
asks the shell to open it for editing when it (or its enclosing block for an inline
child like `<b>`/`<span>`) is text-editable (skipping interactive controls `<button>`,
`<summary>` and `<label>`, which still open on double-click or `Enter`). If allowed,
the runtime makes the element `contenteditable` and places the caret
at the click point via `caretPositionFromPoint`/`caretRangeFromPoint`. `Enter` or blur
commits: the runtime sends items, the shell applies them to `app.text` with
`applyEdit`, tells the runtime how far later `loc`s moved (`reloc`) with the
instrumented new content, and sends `edit-settled` so any queued single-click switch
opens against the fresh post-`reloc` locations. Autosave sends the whole text with
`PUT /api/file` and `baseHash`, as in RightMD.

Page scripts share the runtime's window and could post these messages
themselves (SECURITY.md). The first gates are whether the page runs scripts at
all and whether a message came on the loaded document's channel ("Page
scripts" below); once edits are taken, two checks sit on this flow:

- **Real input.** `edit-request` and `edit-commit` carry `trusted`. The runtime
  sets it on a request only for an `isTrusted` click, double-click or `Enter`, and on a
  commit only when that request began the edit and an `isTrusted` `keydown`
  (not `Enter`/`Escape` alone or a ⌘/Ctrl shortcut), `beforeinput`, `input`,
  `paste` or `drop` reached the element while it was open. The shell refuses
  anything else with a toast, and after a refused commit puts the element back
  from `app.text` (a `reloc` with `delta: 0`, which also ends an edit still open
  on it).
- **Undo and redo.** Each applied edit goes into `web/src/history.js` with the
  whole text before and after it (the open file's last 50, fewer for very large
  files; cleared on a file switch), and shows what changed with **Undo** for 8
  seconds. A step checks that `app.text` is still the text that edit left, puts
  the other side back, moves the page along (`reloc` for text; the edit's own
  `patch`/`revert` message otherwise) or reloads it after saving when the page is
  not in step, and saves through the usual conflict-checked `PUT`.
- **Drafts.** The first real input posts `edit-dirty`; while typing goes on, the
  content so far follows as `edit-draft` (same items and flags as a commit), and a
  field of the properties panel says what it would write in `field-dirty`. Before
  a save, a file switch, source mode or a conflict view the shell asks the page to
  `finish` what is open. If it cannot (the T3 Code panel was closed, the page left),
  the draft is written instead. `Esc` keeps the dropped content in the runtime;
  **Restore** (`restore-edit`) opens the edit again with it, unwritten, or copies the
  words where the element is not as it was any more.
- **Held against the parser.** Before a content edit, a new tag or an element action
  is returned, html-core parses the result and compares the whole tree (`outline`)
  with the old one changed as meant. Where the parser reads it differently (a link in
  a link, text it moves out of a table) the edit is refused: the page goes back to the
  source, and `edit-unwritten` keeps what was typed for **Restore**.

Plain `contenteditable`, not `plaintext-only`: that one forces `white-space:
pre-wrap`, so `Shift+Enter` made a line feed the page later collapses. What plain
editing would add of its own is stopped in `beforeinput` (rich paste, the browser's
bold) or unwrapped after each input (`marks.scrub`).

**1b. Formats.** `preview-runtime/marks.js` sets and clears marks on the live DOM
itself (`execCommand` rewrites the author's tags). While an edit is open every
element in it is an original (`data-rh-loc`), the other part of a split original
(`data-rh-copy`) or a new mark (`data-rh-mark`). The commit sends that as items, and
`serializeItems` writes originals from their source bytes, repeats a split one's start
tag without its `id`, and matches the text with the original character by character,
so entities keep their spelling. One history of our own (content and selection before
each step) undoes typing and formats alike. A format counts as real input for the
`trusted` flag: it follows an `isTrusted` click or key.

**1c. Properties.** The panel (`format-ui.js`) is drawn in the page and decides
nothing. `block-info` asks the shell what the source says (`describeBlock`);
`block-edit` asks for a change and passes the same gates as a commit (the document's
channel, a page that may write, `trusted`; a locked page puts the question first).
`editBlock` changes the tag, the listed attributes or single `style` declarations,
re-parses to refuse a tag that would rearrange the page, and returns how later `loc`s
move. The shell answers with `patch`, which the runtime applies to the live element,
and keeps the reverse patch for undo. Opening the panel commits an open text edit
first; closing it goes back to the same selection. A field is written when it is left,
if the person typed in it; until then `field-dirty` marks the file as having edits.

**1d. The whole element.** `element-edit` removes, copies or moves one, through the
same gates. `editElement` in html-core splices the source (an element alone on its
lines goes with them; a copy loses every `id`; a move swaps two neighbors and keeps
the space between), re-parses, and refuses if any other element's tag, parent or order
would change. The page follows with `structure` (remove, insert, swap, and how the
`loc`s move), or takes its parent's content anew where text stands between the
elements. Backspace works only on an element that was selected as one, never right
after typing, and not on a container of several blocks.

**2. Quote to chat.** `⌘L` in the page (forwarded by the runtime, taken while
the page holds the focus), the toolbar button, or `⌘L` in source mode. An
element quote carries the element's exact source and line range; a text quote
narrows the lines to where the words sit; an element that a script drew (no
`loc`) carries its rendered HTML and a selector.
From there the queue, the mod and the MCP adapter work as in RightMD.

**3. Jump back.** `POST /api/locate` with `lines`, `selector` or `text` → SSE →
the shell finds the element (lines through `elementAtLines`, text first in the
rendered page, then in the source) and asks the runtime to scroll and flash it.

**4. External changes.** The watcher's SSE event reloads the iframe and restores
the scroll position. With unsaved edits here (or a `409` on save) the shell
*reconciles*: it lets an edit being typed finish, then tries `mergeEdits`
(`web/src/merge.js`), a three-way compare by lines from the last saved text. Both
sides are kept only if their changes do not touch, no element edited here was changed
by the other side, and the merged page has exactly the elements the two changes leave.
The merge is one undo step. Otherwise the conflict bar leads to the two versions;
each choice says what it drops. Writing over the disk sends the hash of the version
that was shown (`missing` if the file was gone), so a further change is a conflict
again, not lost.

## Page scripts

The shell decides from `app.text`, never from the page, whether the page runs
code of its own (`hasScripts` in html-core: `<script>`, `on*`, `javascript:`
URLs, `srcdoc`, plugins, SVG animations of links). It does this on every
`load`:

- **No scripts**: the iframe URL gets `__rhns=1`. `server/preview.mjs` adds
  `script-src 'nonce-<random>'; script-src-attr 'none'; object-src 'none'` to
  the page CSP, puts the nonce (fresh per response) and `data-rh-noscript` on
  the runtime tag only, and gives `<meta http-equiv=refresh>` an inert value
  (`instrument` with `noRefresh`). The runtime is the only code in the page;
  edits go through at once.
- **Scripts**: they run. Visual editing is locked unless the path is in the
  shell's in-memory `allowed` set: no `edit-begin` is sent, every
  `edit-commit` is refused. A trusted `edit-request` for a text-editable
  element, while `document.activeElement` is the iframe, puts a non-modal
  question in `#banner` (a standing notice in `banner.js` that conflict
  messages cover): **Allow editing** adds the path to `allowed` and
  sends `edit-begin` for that element; **Edit without scripts** adds it to
  `blocked` and reloads with `__rhns=1` (the notice then offers **Run
  scripts**, which takes it out and reloads, locked again unless allowed);
  **Not now** drops the question and suppresses further single-click prompts on
  that file (explicit double-click or `Enter` re-prompts), as does leaving the
  visual editing view. Both sets live until the editor page reloads.
- **Load id**: each `load` makes a random id and sends it as `__rh=<id>`; the
  preview echoes it as `data-rh-load`, and the runtime adds `load` to every
  message. The shell drops messages with another id. The id is public and
  correlates messages with the load. In scripts-blocked mode the runtime
  cancels ordinary in-frame link clicks to another document.
- **Channel**: the runtime makes a `MessageChannel` at the top of `<head>`
  and immediately transfers `port2` with `connect`. It sends `ready` and all
  other messages on `port1`, using the send method it captures at startup.
  The shell accepts one connection for each iframe it creates. A second
  connection, `load` or `ready`, or a `leaving` report (`pagehide`), closes
  the port, clears any active edit and sets `app.pageAway`. A mode switch in
  the editor creates a fresh iframe for the open file. Same-URL self-reloads
  pause editing just like other document navigations.
- **Write gate**: no message leads to a disk write unless it is `bound` and
  `unlocked()` (scripts blocked, or the path allowed). `edit-request`,
  `edit-dirty`, `edit-draft`, `field-dirty`, `edit-cancel`, `edit-commit`, `block-edit`,
  `element-edit`, `key` and an unprompted `quote` count only when bound (an unbound request or commit is refused as forged).
  A forwarded `⌘S` on a locked page shows a hint to press it outside the page
  (`saveFromPage`). A realign does not save first on a locked page
  (`checkRevision`); it waits for the person's save. The quote popover from
  `⌘L` in a locked page opens with `mayWrite: false` and asks to save instead
  of saving. Forwarded keys and unprompted quotes need the frame to hold the
  focus with the visual view shown (`pressedInPage`). **Edit without scripts**
  and **Run scripts** save before reloading, as a mode switch back from a
  followed link does.

## Page and text in step

The shell reads the file through `/api/file`; the preview reads it again from
disk when the iframe loads. A write in between (or a reload while `app.text` is
not saved yet) would give the page other bytes than `app.text`, and every `loc`
would name the wrong element. So:

- `/api/file` returns a preview URL carrying the hash it read (`?__rhrev=`); the
  shell sets it to `app.baseHash` on every load, next to `__rh`.
- The preview reads and hashes the file exactly like `/api/file`
  (`server/files.mjs` `readFile`) and puts the hash of what it instrumented on
  the runtime tag, `data-rh-rev`. The runtime reports it in `ready`.
- On every `ready` (first open, external change, source-mode switch, back from
  interact mode) the shell checks `rev === app.baseHash` and
  `app.text === app.savedText`. Out of step, `app.pageStale` is set and the
  shell pauses editing, quoting and locating in the preview. With nothing
  unsaved it re-reads the file (`openFile` with `refresh` and `keepScroll`).
  Otherwise it saves and reloads the page once the text is on disk
  (`editor.saved()`); on a page whose scripts run without Allow it does not
  save (a page script can post `ready` too) and waits for the person's save,
  saying so in the banner. Queued locate/select requests wait for a page
  in step and are discarded if their source changes.
  After three realigns in a row it stops and says so in the banner.
- The quote popover checks its source again after looking up the chat connection.
  If the source changed while it was waiting, the popover keeps the instruction
  and asks the user to select the passage again.

## Modes

- **Edit** (default): the runtime registers capture listeners on `window` before
  any page script runs, and stops pointer, click, touch, submit and key events
  from reaching the page's own handlers (text selection by dragging still works;
  links don't navigate). Child frames (`iframe`, `frame`, `object`, `embed`)
  would take their events past the runtime, so an adopted style sheet makes them
  ignore the pointer; a click over one selects the frame element itself. What is
  inside a frame is quote-only, as part of that element.
- **Interact** (`⌘E`): events pass through and frames work normally. With the
  page's scripts blocked, ordinary link clicks to another page in the preview
  frame are cancelled. Same-document anchors still work. A followed
  link takes the preview to another page and pauses editing. The next mode
  switch in the editor reloads the open file.
- **Source**: CodeMirror on `app.text`. Leaving it reloads the preview if the
  text changed and selects the element under the cursor.

## Modules

| File | Responsibility |
|---|---|
| `html-core/index.mjs` | parse, index, instrument (root-relative URL rebasing, `rebaseCss`, `noRefresh`), `hasScripts`, applyEdit, serializeItems, respell, line helpers |
| `server/preview.mjs` | the preview origin: capability URLs, allowed folders, instrumentation, the runtime (with the served revision and load id) for the editor's document only, page CSP, the scripts-blocked mode (`__rhns`), media types |
| `server/http.mjs` | Host guard, write header, the opaque/cross-site origin refusal for `/api`, and the editor page's `frame-src` |
| `server/routes.mjs` | the HTTP API (as in RightMD; `/api/file` also returns `preview`, `/api/locate` takes `selector`) |
| `preview-runtime/marks.js`, `format-ui.js` | inside the page: inline marks on the text being edited; the format bar, the element's label and its properties panel |
| `preview-runtime/bundle.mjs` | puts the three runtime files into the one script the preview serves |
| `preview-runtime/runtime.js` | inside the page: overlay (shadow DOM), selection, edit (with the trusted-input flags), quote, locate, the served revision in `ready`, the load id in every message, the document's channel (handed over in `connect`), the navigation guard with scripts blocked |
| `web/src/editor.js` | iframe lifecycle, message handling, the scripts lock and question, the load id, the document's channel and the write gate, applying edits, refusing untrusted ones, visual undo, the revision check |
| `web/src/block-edits.js` | property and whole-element changes for both editors: the answer to `block-info`, the plan of an edit with the message for the page and its reverse, the words and colors of the controls in the page |
| `web/src/history.js`, `merge.js`, `diff.js`, `headings.js`, `filelist.js`, `shortcuts.js` | shared by both editors, no DOM: undo and redo, keeping both sides, the diff view, the outline, the file picker's rows, the shortcut list |
| `web/src/source.js` | CodeMirror source mode |
| `web/src/quote.js`, `locate.js`, `outline.js` | quote popover, jump back, heading outline |
| `web/src/files.js`, `events.js`, `banner.js`, `tabs.js`, `picker.js` | open/save/conflicts, SSE, tabs, quick open (from RightMD) |
| `mod/hooks/register.tsx` | Claude Code: `/html`, `/html-locate`, chips, tools, desktop links |
| `adapters/mcp/` | MCP server: `html_open`, `html_locate`, `html_status`, `html_selection` |
| `scripts/install.mjs` & co. | harness detection and config edits |
| `scripts/corpus.mjs` | byte-exact round-trip check over a folder of real HTML |
| `scripts/smoke.mjs`, `smoke-format.mjs` | headless Chrome end-to-end checks; the second (formats and properties) also runs in the T3 Code panel (`smoke-format.mjs t3`) |

## Adding things

- **New edit kind** (an attribute panel, image swap): add an op to `applyEdit`
  with a test in `test/html-core.test.mjs`, a message in the runtime, and a
  handler in `web/src/editor.js` that applies it and sends `reloc`.
- **New endpoint** → one entry in `server/routes.mjs`.
- **New mod command** → `on('command.run', { command: 'x' }, …)` in
  `register.tsx`, plus a test in `register.test.tsx`.
