# Contributing

Thanks for taking a look. This is a small codebase on purpose: a Node server,
a Vite page, and one Claude Code mod. Small, focused pull requests are the
easiest to review and merge.

## Setup

Node 22.12+ (`.nvmrc` says 24). Vite requires it.

```bash
git clone <repo>
cd <repo>
npm ci
npm run build
```

Start the server against a folder of HTML files:

```bash
RIGHTHTML_ROOT=~/notes npm start
```

The first run writes a token to `~/.righthtml/token-4527`. Open
`http://127.0.0.1:4527/?t=<token>` once; the token is exchanged for a cookie
and dropped from the URL. Without it every `/api` call is `401`, by design.

For UI work use Vite instead, with the server in another terminal:

```bash
npm start        # 4527, serves web/dist
npm run dev      # 4528, hot reload, proxies /api to 4527
```

Open `http://localhost:4527/?t=<token>` once to get the cookie. It is host-scoped
(not port-scoped), so the 4528 tab sends it too. Then work on
`http://localhost:4528/`. Use `localhost` for both: a cookie set on
`127.0.0.1` is not sent to `localhost`.

## Tests

```bash
npm test                      # server, html-core, MCP and installer suites (no network)
npm run check                 # build + npm test, what CI runs
claude plugin test mod        # mod hook tests (needs the Claude Code CLI)
npm run smoke                 # drives the real UI in headless Chrome (optional)
```

`npm run smoke` starts a throwaway server, opens the editor in headless Chrome,
and checks the sandbox, selection, an in-place edit written back byte for byte,
a ⌘L quote, external reloads, locate and source mode. Then it checks line breaks,
formats and element properties with real mouse and key events, once in the web editor
and once in the T3 Code panel. It needs Chrome and is not part of CI.

`node scripts/corpus.mjs <dir|file>...` runs html-core over real HTML files (read
only): instrumenting must not change the parsed tree, a no-op edit of every
element must give back the same bytes, and random text and attribute edits must
stay inside their element. Run it on a folder of your own pages before changing
`html-core/`.

Server tests spawn a real server on a random port with a temp workspace; there
is no mocking layer. Add a test for every behavior change in `server/` — the
conflict, symlink, token and relay tests are the contract other people rely on.

## The mod

Claude Code runs an installed copy of the mod. After changing `mod/`:

```bash
npm run build
npm run install-mod                 # all sessions
npm run install-mod -- --session ID # a specific session
```

Both install modes write `~/.righthtml/config.json` (`server` + `node` paths)
so the mod can find this checkout. The `--session` mode copies `mod/` to
`~/.claude/dev-mods/<session>/righthtml`. A running session picks the change
up when the turn ends or after `/reload-plugins`.

If you only run the server by hand, you do not need the mod at all.

The Desktop right-pane preview reads its launch configuration from
`.claude/launch.json`, which is machine-specific and not committed. Copy
`.claude/launch.example.json` to `.claude/launch.json` if you want that pane;
if your `node` comes from a version manager, put its absolute path in
`runtimeExecutable`.

## Style

- Match the file you are editing. No semicolons, single quotes, 2 spaces.
- No UI framework. `web/src/dom.js` has `h()`; that is the whole rendering layer.
- Comments explain *why* (a constraint, a browser quirk), not *what*.
- Keep module boundaries: features get `ctx`, they do not import each other.
- Never add an absolute path. Machine-specific values belong in
  `server/config.mjs`, an environment variable, or the install-time config file.

## Pull requests

- One concern per PR; say what you checked in the description.
- UI changes: include a screenshot or a short recording.
- Behavior changes: update the matching doc (`ARCHITECTURE.md`,
  `docs/http-api.md`, `mod/README.md`).
- Do not commit secrets, tokens, `web/dist/`, or `node_modules/`.
- By contributing you agree your work is licensed under the MIT license in
  `LICENSE`.
