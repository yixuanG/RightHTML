# Architecture

Three layers, one machine, no cloud:

```
┌─────────────── Claude Code ──────────────┐      ┌───────────── MCP harness ─────────────┐
│  mod/ starts the bridge, polls for      │      │  adapters/mcp/ starts the bridge,   │
│  quotes and puts them in the composer   ├──┬───┤  opens files and resolves references │
└──────────────────────────────────────────┘  │   └──────────────────────────────────────┘
                                              │
                ┌─────────────────────────────┘
                │ HTTP + SSE, 127.0.0.1:4527, session token
┌───────────────▼──────────────────────────┐      ┌──────────────────────────────────┐
│  server/                                 │      │  web/ (Vite + Milkdown Crepe)    │
│    · serves web/dist                     │◄────►│    · WYSIWYG editor, tabs,       │
│    · reads/writes .md with hash checks   │ HTTP │      outline, Mermaid, LaTeX     │
│    · watches files, pushes SSE events    │      │    · quote popover (⌘L)          │
│    · stores quotes and delivery state    │      │    · locate highlight            │
└──────────────────────────────────────────┘      └──────────────────────────────────┘
```

## The three flows worth knowing

**1. Selection quote → chat.**
The editor `POST /api/quote` with the selected Markdown, its heading and line
range. The mod polls `GET /api/quotes` and puts a short reference
(`‹path:lines›`) plus the instruction in the prompt box (`mode: insert`) or
submits it (`mode: send`); the `<selection_quote …>` block is attached as
context when the prompt carrying the reference is sent.
If the desktop composer refuses, the quote is parked and rides along with the
next prompt as context. Delivered quotes are acknowledged with
`POST /api/quotes/ack`. Without a composer, the editor copies a reference to
paste into chat. The MCP adapter retrieves the stored passage by reference.

**2. Editing a file without losing other people's changes.**
Every read returns `hash`. Every write sends the `baseHash` it started from.
The server re-checks the hash under a per-path lock and answers `409` with the
disk content if someone else wrote first. The editor then shows a diff bar:
take the disk version, or overwrite. Untouched blocks are written back
byte-for-byte by `web/src/preserve.js`; only edited blocks are re-serialized.

**3. Jump back from the chat.**
The mod or MCP adapter calls `POST /api/locate` with `{ path, text }` or `{ path, lines }`.
The server broadcasts an SSE `locate` event; the editor matches the excerpt
block by block, or maps the line range through the preserver's block table,
scrolls, and flashes the passage.

## Server modules

| File | Responsibility |
|---|---|
| `server/index.mjs` | CLI entry: listen, token file, attach/relay on EADDRINUSE |
| `server/config.mjs` | bridge runtime settings and limits |
| `server/product.mjs` | shared product slug, config directory, environment and HTTP names, and the earlier names |
| `server/legacy-bridge.mjs` | stops a bridge still running under an earlier product name |
| `server/app.mjs` | request pipeline: static files, token handshake, auth, routes |
| `server/routes.mjs` | the HTTP API as a table — add a route here |
| `server/store.mjs` | quote history, delivery state, recent files, locks, SSE clients |
| `server/auth.mjs` | per-run session token, cookie, token file, single-use browser tickets |
| `server/http.mjs` | send/body/guard/static helpers |
| `server/paths.mjs` | path resolution, extension allowlist, symlink rules |
| `server/files.mjs` | read + conflict-checked write |
| `server/watch.mjs` | fs.watch debouncing and SSE broadcast |
| `server/relay.mjs` | Desktop Preview port relay with its own cookie |
| `server/workspace.mjs` | shared workspace ownership check |

## MCP adapter and installer

| File | Responsibility |
|---|---|
| `adapters/mcp/server.mjs` | newline-delimited JSON-RPC and MCP version negotiation |
| `adapters/mcp/bridge.mjs` | lazy bridge launch and authenticated HTTP requests |
| `adapters/mcp/tools.mjs` | editor tools, schemas, and selection formatting |
| `scripts/install.mjs` | harness detection and config updates |
| `scripts/codex-config.mjs` | targeted Codex TOML edits that preserve surrounding bytes |
| `scripts/antigravity-config.mjs` | targeted Antigravity JSON edits that keep the file's layout |
| `scripts/legacy-runtime.mjs` | carries settings over from earlier runtime folders, then removes them |

See [harness setup](docs/harnesses.md) for configuration paths.

## Web modules

| File | Responsibility |
|---|---|
| `web/src/main.js` | boot |
| `web/src/app.js` | builds `ctx` and wires features together |
| `web/src/state.js` | the shared `app` object (open file, hash, dirty flag, tabs) |
| `web/src/api.js` | fetch wrapper, preview-cookie claim, auth-loss banner |
| `web/src/editor.js` | Crepe lifecycle, preserve bridge, highlight plugin |
| `web/src/files.js` | open/save/autosave, conflict handling |
| `web/src/events.js` | SSE: external edits, open, locate |
| `web/src/tabs.js`, `outline.js`, `source.js`, `quote.js`, `locate.js`, `picker.js`, `empty.js`, `banner.js`, `shell.js`, `keys.js` | one feature each |
| `web/src/preserve.js` | byte-preserving writeback |
| `web/src/mermaid.js` | Mermaid block preview |

Features never import each other. `app.js` passes the same `ctx` object to every
factory, so `files.js` can call `ctx.tabs.add(file)` without a dependency edge.

## Mod modules

| File | Responsibility |
|---|---|
| `mod/hooks/register.tsx` | everything the session sees: commands, pane, tools, quote delivery |
| `mod/types/index.d.ts` | atom shapes |
| `mod/.claude-plugin/plugin.json` | manifest |

`register.tsx` resolves the server at runtime (`RIGHTHTML_SERVER`, else
`~/.righthtml/config.json`, written by `npm run install-mod`) so a
checkout can live anywhere.

## Adding things

- **New endpoint** → add one entry to `routes`. It runs after auth automatically.
- **New editor feature** → new file under `web/src/`, one `createX(ctx)` factory,
  one line in `app.js`. Import shared helpers directly; reach other features
  through `ctx`.
- **New mod command** → `on('command.run', { command: 'x' }, …)` in
  `register.tsx`, plus a test in `register.test.tsx`.
