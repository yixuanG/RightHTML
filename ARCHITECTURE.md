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
│ tabs · quote popover · CodeMirror source mode · conflict bar       │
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
the runtime makes the element `contenteditable="plaintext-only"` and places the caret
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
- **Undo.** Each applied edit pushes `{ before, after, loc, tag }` onto a stack
  of the open file's last 10 visual edits (cleared on a file switch) and shows
  "Edited `<tag>` · Undo" for 8 seconds. Undo checks that `app.text` is still
  that edit's `after`, puts `before` back, relocs the page in reverse (later
  `loc`s move back, the element gets its old instrumented content) or reloads
  it after saving when the page is not in step, and saves through the usual
  conflict-checked `PUT`.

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
the scroll position; with unsaved local edits the conflict bar appears instead.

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
  messages cover): **Allow for this file** adds the path to `allowed` and
  sends `edit-begin` for that element; **Block scripts & edit** adds it to
  `blocked` and reloads with `__rhns=1` (the notice then offers **Run
  scripts**, which takes it out and reloads, locked again unless allowed);
  **Cancel** drops the question and suppresses further single-click prompts on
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
  `edit-dirty`, `edit-cancel`, `edit-commit`, `key` and an unprompted `quote`
  count only when bound (an unbound request or commit is refused as forged).
  A forwarded `⌘S` on a locked page shows a hint to press it outside the page
  (`saveFromPage`). A realign does not save first on a locked page
  (`checkRevision`); it waits for the person's save. The quote popover from
  `⌘L` in a locked page opens with `mayWrite: false` and asks to save instead
  of saving. Forwarded keys and unprompted quotes need the frame to hold the
  focus with the visual view shown (`pressedInPage`). **Block scripts & edit**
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
  saying so in the status bar. Queued locate/select requests wait for a page
  in step and are discarded if their source changes.
  After three realigns in a row it stops and says so in the status bar.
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
| `preview-runtime/runtime.js` | inside the page: overlay (shadow DOM), selection, edit (with the trusted-input flags), quote, locate, the served revision in `ready`, the load id in every message, the document's channel (handed over in `connect`), the navigation guard with scripts blocked |
| `web/src/editor.js` | iframe lifecycle, message handling, the scripts lock and question, the load id, the document's channel and the write gate, applying edits, refusing untrusted ones, visual undo, the revision check |
| `web/src/source.js` | CodeMirror source mode |
| `web/src/quote.js`, `locate.js`, `outline.js` | quote popover, jump back, heading outline |
| `web/src/files.js`, `events.js`, `banner.js`, `tabs.js`, `picker.js` | open/save/conflicts, SSE, tabs, quick open (from RightMD) |
| `mod/hooks/register.tsx` | Claude Code: `/html`, `/html-locate`, chips, tools, desktop links |
| `adapters/mcp/` | MCP server: `html_open`, `html_locate`, `html_status`, `html_selection` |
| `scripts/install.mjs` & co. | harness detection and config edits |
| `scripts/corpus.mjs` | byte-exact round-trip check over a folder of real HTML |
| `scripts/smoke.mjs` | headless Chrome end-to-end check |

## Adding things

- **New edit kind** (an attribute panel, image swap): add an op to `applyEdit`
  with a test in `test/html-core.test.mjs`, a message in the runtime, and a
  handler in `web/src/editor.js` that applies it and sends `reloc`.
- **New endpoint** → one entry in `server/routes.mjs`.
- **New mod command** → `on('command.run', { command: 'x' }, …)` in
  `register.tsx`, plus a test in `register.test.tsx`.
