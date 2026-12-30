# RightHTML for T3 Code Extensions

Native **T3 Code Extensions** (`t3code-extensions`) plugin that brings RightHTML's 1:1 Claude Code WYSIWYG HTML experience directly inside T3 Code — with **no always-on port-4527/4529 gateway** and **no copy-paste** when sending quotes to AI, plus **single-click direct text editing**.

## What Changed vs. Legacy RightHTML + MCP

| Capability | Legacy Browser + MCP | RightHTML T3 Code Extension |
|---|---|---|
| Local file I/O & live sync | Standalone HTTP server on `:4527` + token file + polling | Native `entries.server` (`t3x.handle` ↔ `host.server.call`) over T3's private Unix socket (`rpc.sock`) |
| Live HTML preview | Always-on `:4529` listener | Ephemeral, on-demand read-only loopback listener (`127.0.0.1:0`) with per-site-root capability, started only while an HTML file is open and auto-closed when idle |
| Direct text editing | Click to select, double-click to edit | **Single-click** any text element to place the caret right where you clicked and start editing immediately |
| Send quote to AI (`⌘L`) | Clipboard / bridge polling | Native T3 Composer `review-comment` chips (`fenceLanguage: "html"`) + `Ⓗ` chip bar (`Enter` stages; `⌘Enter` sends immediately) |
| Editor placement | External browser window / preview tab | Docked right inside T3's native right panel on `.html` / `.htm` surfaces |
| Source editor | Separate browser view | Bundled CodeMirror 6 HTML editor inside a ShadowRoot (zero CSS leakage into T3 Code) |
| Settings & preferences | LocalStorage popover | Native T3 Settings → Extensions → RightHTML (`host.settings` + IndexedDB `host.storage`) |

## Features (1:1 Claude Code Parity)

- **Single-click byte-exact editing**: Click any text block (`<h1>`, `<p>`, `<li>`, inline `<span>`/`<b>` inside a text block) and start typing right at the clicked caret position — powered by `html-core` (only bytes inside the edited element change), 1.2 s autosave, undo and redo for the last 50 edits, and hash-checked atomic writes. When the agent changes another part of the file meanwhile, both sides are kept; when it changed the same part, you choose between the two versions side by side. An edit still open when the panel closes is saved, or kept for the next time you open the file.
- **Script isolation & consent**: Pages without scripts run with per-response CSP nonce blocking all page scripts; pages with scripts run normally and ask once before visual editing (`Allow editing` / `Edit without scripts` / `Not now`).
- **Formats & properties**: drag over text for Bold, Italic, Underline, Strikethrough, Inline code and Link (`⌘B` `⌘I` `⌘U` `⌘⇧X` `⌘K`); click the selected element's label (`Text p.lead ▾`) to turn it into a heading or quote, align it, and change its color, background, font size, link, image or `class`. Duplicate (`⌘D`), move (`⌥↑` `⌥↓`) or delete (`⌫`) the whole element.
- **Quote & send to AI (`⌘L`)**: Click an element, drag-select text (even inside an open edit), or select in source mode → `⌘L` (or click `AI edit`) → write an instruction → `Enter` stages a native T3 chip + instruction into the composer, `⌘Enter` submits right away (safely holds if unrelated draft text or RightMD chips exist).
- **Coexists with RightMD**: Disjoint `.rht-*` CSS, `righthtml-*` chip IDs (`Ⓗ`), `.html`/`.htm` surfaces, `/html` & `/html-locate` slash commands, and non-conflicting stacked AbovePrompt chip bars.
- **Bidirectional navigation & auto-flash**:
  - Clicking `.html`/`.htm` links with line ranges (`#L12-L18` / `:12-18`) in AI replies opens & flashes the target element.
  - Completed `file_change` rows for HTML files get `Open in RightHTML` / `Locate edit` buttons, and external/AI edits automatically reload & flash the changed element.
- **Fast navigation & tools**: `⌘P` fuzzy open/create HTML picker, `⌘⌥⇧H` (`Ctrl+Alt+Shift+H`) global HTML picker, `⌘E` Edit/Interact mode toggle, `⌘S` save, `⌘W` flush & close tab, heading outline (a drawer in narrow panels), editable CodeMirror source mode, and one-click toggle to T3's own file view (`T3 view` ↔ `Edit in RightHTML`). The panel is laid out by its own width, from 360 px.

## Build

```bash
npm run build:t3
```

Outputs `t3code/dist/`:
- `plugin.json`
- `web.js`
- `styles.css`
- `server.mjs`
- `righthtml-t3code.zip`

## Install in T3 Code Extensions

1. Open **T3 Code Extensions.app** → **Settings → Extensions**.
2. **Community (recommended)**: Open **Browse → Community**, search **RightHTML**, and click **Install** (supports one-click update checks from GitHub Releases).
   - Or open **Install from URL** and paste `https://github.com/yixuanG/RightHTML` (or `https://yixuang.github.io/RightHTML/extension/plugin.json`).
   - Or download [`righthtml-t3code.zip`](https://yixuang.github.io/RightHTML/extension/righthtml-t3code.zip) and click **Upload ZIP** (for local dev, click **Add local extension** and select `t3code/dist/`).
3. Approve the permission prompt (`UI`, `Background server`, `T3 data`).
4. Open any `.html` or `.htm` file in T3's right panel (or press `⌘⌥⇧H` / type `/html`).

### Retiring the Legacy Port-4527/4529 Gateway

- Inside T3 Code sessions (`CLAUDE_CODE_ENTRYPOINT=t3-code`), the legacy Claude Code mod hook (`mod/hooks/register.tsx`) automatically skips port-4527 auto-start and 600 ms polling.
- Once the T3 Code Extension is enabled and verified, you can stop any legacy `server/index.mjs` process listening on `4527`/`4529` and remove `righthtml` from your legacy MCP config.

## Testing

```bash
npm run check
```
