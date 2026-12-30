# RightHTML

Live `.html` side editor inside your coding agent<br>
~~Describe where it is~~   ~~Copy markup~~   ~~Refresh and hunt~~<br>
Click it, change it, or `⌘L` hand it to the agent<br>
Point straight. Edit straight.

English | [简体中文](README.zh-CN.md)

[![CI](https://github.com/yixuanG/RightHTML/actions/workflows/ci.yml/badge.svg)](https://github.com/yixuanG/RightHTML/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%3E%3D22.12-brightgreen.svg)](package.json)

![RightHTML running natively inside T3 Code](docs/demo.gif)

A local-first visual editor for HTML files — built first-class as a **native T3 Code Extension** (no always-on port-4527/4529 gateway, no copy-paste) and also available for Claude Code, Codex, and Antigravity. The page renders live beside the chat; single-click any text element to edit it byte-exact in place, click non-text elements to select them, or press `⌘L` to stage native `Ⓗ` chips straight into chat. When the agent edits the file, the page reloads live and flashes what changed.

Built for the HTML that agents write: single-file reports, slide decks, landing pages, dashboards.

> **Sister project: [RightMD](https://github.com/yixuanG/RightMD)** does the same for Markdown — a WYSIWYG `.md` side editor with `⌘L` quotes and jump-back. RightHTML is forked from it and shares its bridge, installer and harness integrations. Install both; they run side by side (ports 4517 and 4527).

## What it solves

An agent writes you a 900-line HTML report. One heading is too long, a number is wrong, a card should be red. In the chat you have to describe *where* ("the third card in the second section…"), or copy markup out of the file; then you refresh and hunt for what changed. RightHTML shows the page next to the chat: fix the typo yourself with a single click, or point at the element and tell the agent what to do. The agent gets the element's exact source and line range; you get the result flashing in the page.

## Features

- **Live page, real rendering**: a browser renders your HTML, CSS and scripts in a sandboxed preview. See [preview limits](SECURITY.md#the-page-being-edited-runs-its-own-scripts).
- **Click to select & edit in place**: hover outlines elements; a single click selects an element and immediately places the caret inside text-editable elements (double-click or `Enter` also edits buttons/labels or re-opens consent on scripted pages). Press `Enter` or click outside to save — only that element's bytes change on disk, keeping entities like `&amp;`, untouched children and formatting intact.
- **Format text**: drag over words for Bold, Italic, Underline, Strikethrough, Inline code and Link (`⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K`). The file gets clean `<strong>`, `<em>`, `<a>`; the tags and classes already there are not rewritten.
- **Change an element**: click the label on the selected element (`Text p.lead ▾`) to turn a paragraph into a heading or a quote, align it, set its color, background and font size, or edit its link, image and `class`. A path at the top reaches the elements around it. The same panel duplicates, moves and deletes the whole element (`⌘D`, `⌥↑` `⌥↓`, `⌫`).
- **Quote to chat (`⌘L`)**: the agent receives the element's source markup and line range (and a CSS selector when a script drew the element). Select text instead to quote just those words.
- **Jump back**: after an edit the agent calls `html_locate` with lines, a selector or visible text; the editor scrolls there and flashes it.
- **Source mode**: the same file in CodeMirror, editable. Switching keeps your place in both directions.
- **Interact mode (`⌘E`)**: use page controls, flip slides and follow local links. Switch back to return to the file you opened.
- **You and the agent at the same time**: when the file changes on disk in one place while you edit another, both are kept. When you both changed the same place, you see the two versions side by side and choose; nothing is overwritten before that, and the choice can be undone.
- **Nothing typed gets lost**: undo and redo reach back 50 edits. `Esc` drops an edit but offers to bring it back. An edit still open when the T3 Code panel closes is saved, and text that could not be saved is there again when you open the file.
- **Sandboxed preview**: page scripts run on a separate, cookie-less origin. They can load assets from the workspace and opened folders. Only open pages you trust to run locally.
- Outline of the page's headings, tabs, `⌘P` quick open, light/dark, English and Chinese UI.

Files: `.html`, `.htm`.

## Which harness gets what

| Harness | Integration | How a quote reaches the agent |
| --- | --- | --- |
| **T3 Code (Extensions)** | Native plugin ([t3code/README.md](t3code/README.md)) — 1-click URL `https://yixuang.github.io/RightHTML/extension/plugin.json` or [ZIP](https://yixuang.github.io/RightHTML/extension/righthtml-t3code.zip) | Click `⌘L` / quote directly into T3's composer as a native `Ⓗ` review chip (no always-on port-4527/4529 gateway or clipboard needed) |
| Claude Code (CLI and Desktop) | Mod: `/html`, `/html-locate`, `html_locate`, `html_status` | A chip `Ⓗ Selection` in the prompt box; the element is attached when you send |
| Codex (CLI and desktop) | MCP server: `html_open`, `html_locate`, `html_status`, `html_selection` | `⌘L` copies a reference; you paste it; the agent calls `html_selection` |
| Antigravity | MCP server, same four tools | Same as Codex |
| Other MCP clients | Manual stdio registration | Same as Codex |

## Quick start

### Install in T3 Code Extensions (recommended)

1. Open **T3 Code Extensions.app** → **Settings → Extensions → Install from URL** and paste:
   ```text
   https://yixuang.github.io/RightHTML/extension/plugin.json
   ```
   Or download [`righthtml-t3code.zip`](https://yixuang.github.io/RightHTML/extension/righthtml-t3code.zip) and use **Upload ZIP**.
2. Approve the permissions (`UI`, `Background server`, `T3 data`).
3. Click any `.html` / `.htm` file, press `⌘⌥⇧H`, or type `/html` in chat.

### Prerequisites (Claude Code, Codex, Antigravity)

- Node.js 22.12 or later, with npm
- At least one harness from the table above (for the Claude Code mod, the `claude` command on your `PATH`)
- Developed and tested on macOS

### Install

```bash
npx righthtml install
```

It finds the harnesses on this machine and sets up each one, copying RightHTML to `~/.righthtml/app/<version>/` first so npm's cache cleanup cannot break it. Or keep a global command:

```bash
npm install -g righthtml
righthtml install
```

```bash
righthtml install --harness codex   # claude | codex | antigravity | all
righthtml install --dry-run         # print what would change
righthtml uninstall                 # remove the integrations (takes --harness too)
```

### Install from source

```bash
git clone https://github.com/yixuanG/RightHTML.git
cd RightHTML
npm ci
npm run build
npm run install-harness            # takes the same flags, after --
```

### First use in Claude Code

1. Start a new session, or run `/reload-plugins` in an open one.
2. Run `/html path/to/page.html`. On Desktop the page opens in the right-hand pane; in the terminal you get a status pane with a link.
3. Click an element (or select some text), press `⌘L`, type an instruction, press `Enter`. A chip `Ⓗ Selection` appears in the prompt box.
4. Send. The element's source goes with the message as context.

### First use in Codex, Antigravity and other MCP harnesses

1. Ask the agent to open a file ("open site/index.html in the HTML editor"). It calls `html_open` and returns a link; open it in the app's browser pane or your browser.
2. Click an element, press `⌘L`, type an instruction, press `Enter`. A line like this is copied:

   ```text
   ‹site/index.html:42-48› Make this card red and shorten the title.
   ```

3. Paste it into the chat. The agent calls `html_selection` to get the exact markup.

### Standalone

```bash
RIGHTHTML_ROOT=~/site righthtml start    # or npm start in a checkout
echo "http://127.0.0.1:4527/?t=$(cat ~/.righthtml/token-4527)"
```

## Usage

### Commands and tools

| Where | Command or tool | What it does |
| --- | --- | --- |
| Claude Code | `/html` · `/html <path>` · `/html --new <path>` | Open the last file · open a file · create a page |
| Claude Code | `/html --status` | Status pane: bridge, current file, recent quotes |
| Claude Code | `/html-locate <text>` · `/html-locate <file>:12-14` | Flash text in the current page · open a file and flash those lines |
| MCP | `html_open` | Open a file (optionally at a line, or create it); returns a link |
| MCP and Claude Code | `html_locate` | Flash an element by `lines`, `selector` or `text` |
| MCP and Claude Code | `html_status` | Bridge state, workspace, editors, pending quotes |
| MCP | `html_selection` | Resolve a `‹file:lines›` reference to the exact markup |
| CLI | `righthtml install` · `uninstall` · `start` · `mcp` | Configure harnesses · run the bridge · run the MCP server |

### In the editor

| Action | Edit mode (default) | Interact mode (`⌘E`) |
| --- | --- | --- |
| Hover | Outline the element | Page's own hover |
| Click | Select the element; text-editable elements open immediately with the caret where you clicked (links don't navigate) | Page's own click |
| Double-click / `Enter` on selection | Edit interactive text controls (`<button>`, `<summary>`, `<label>`) or re-prompt consent on scripted pages | — |
| `Enter` / `Shift+Enter` / `Esc` while editing | Save / line break (`<br>`) / drop the edit (**Restore** brings it back) | — |
| Drag over text | Select it for formatting or quoting; the format bar appears | Select text |
| `⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K` | Bold, italic, underline, strikethrough, link; with only a caret, for what is typed next | — |
| Click the element's label · `⌥F10` | Open its properties · move the keyboard to the bar or the label | — |
| `⌘Z` / `⇧⌘Z` (`Ctrl+Y`) | Undo / redo, inside an edit and for finished edits | — |
| `⌫` · `⌘D` · `⌥↑` `⌥↓` on a selected element | Delete · duplicate (without its `id`s) · move it past its neighbor. To delete a container of several blocks, use its properties | — |
| `⌘L` | Quote the selected element or text | Quote selected text |
| `⌘S` · `⌘P` | Save now · quick open or create | same |

Elements with nested blocks (a `<div>` of paragraphs, a table, an SVG) can't be edited as text — select a child, quote them with `⌘L`, or use source mode. Content drawn by the page's scripts has no source of its own: it can be quoted, not edited.

Page scripts and visual edits: a page that runs no scripts of its own is shown with them blocked and edited right away. A page with scripts runs them, and its first click on a text element (or double-click / `Enter`) asks: **Allow editing** (this file only, until the editor reloads), **Edit without scripts** (reload with them blocked; **Run scripts** switches back), or **Not now** (after that, single clicks select quietly until you double-click or press `Enter`). Selecting, quoting, interact mode and source mode work either way. Until you allow it, `⌘S` inside such a page does not save (its scripts could press it too): click outside the page and press `⌘S`.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `RIGHTHTML_ROOT` | working directory | Workspace root for relative paths and the file list |
| `RIGHTHTML_PORT` | `4527` | Bridge port on `127.0.0.1` (the Claude Code mod always uses 4527) |
| `RIGHTHTML_PREVIEW_PORT` | `4529` | Port of the read-only preview origin (any free port if taken) |
| `RIGHTHTML_TOKEN` | random per run | Fixed session token |
| `RIGHTHTML_SERVER` · `RIGHTHTML_NODE` | from `config.json` | Paths for the Claude Code mod |

Runtime files live in `~/.righthtml/`.

## How it works

- **`html-core/`**: parses the file with [parse5](https://github.com/inikulin/parse5) keeping source offsets. The preview copy gets a `data-rh-loc` attribute per element, so a click names the exact bytes to change; edits are spliced into the original text, never re-serialized.
- **`server/`**: the bridge on `127.0.0.1:4527` (hash-checked reads and writes, file watching, quote queue, SSE) plus a second, read-only **preview origin** that serves the instrumented page and its assets.
- **`preview-runtime/`**: injected into the page: outlines, selection, in-place editing, formatting and properties, locate flashes. Talks to the editor by `postMessage` only.
- **`web/`**: the editor shell (tabs, quote popover, CodeMirror source mode, merging and conflicts).
- **`mod/`**, **`adapters/mcp/`**, and **`t3code/`**: the Claude Code mod, the MCP server for other harnesses, and the native T3 Code Extensions plugin ([t3code/README.md](t3code/README.md)).

More: [ARCHITECTURE.md](ARCHITECTURE.md), [SECURITY.md](SECURITY.md), [docs/http-api.md](docs/http-api.md).

## Security

A single-user local service bound to `127.0.0.1`. The preview iframe runs scripts with an opaque origin, served from a separate port that sets no cookies and offers no API. The bridge rejects opaque and cross-site API requests and checks the session token and write header. Page scripts share a JavaScript realm with the preview runtime. The editor blocks page scripts on static pages and locks visual editing on scripted pages until you allow it for the file or block its scripts. Nothing the page sends writes the file unless it comes on the loaded document's own channel and the page may write. See [SECURITY.md](SECURITY.md).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): `npm test`, `npm run smoke` (headless Chrome end-to-end), `node scripts/corpus.mjs <dir>` (byte-exact round trip over your own HTML files), `claude plugin test mod`.

## License

[MIT](LICENSE)

> RightHTML is an independent open-source project. It is not affiliated with or endorsed by Anthropic or OpenAI.
