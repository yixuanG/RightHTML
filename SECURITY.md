# Security

## The model

The bridge is a local service for one user on one machine. It is not a
multi-user server and must never be exposed beyond `127.0.0.1`.

- It binds `127.0.0.1` only, and rejects requests whose `Host` header is not
  `127.0.0.1:<port>` or `localhost:<port>` (DNS-rebinding guard).
- Every `/api` call to the bridge needs the bridge's token, as the
  `x-righthtml-token` header or as the session cookie below; the one exception is
  `GET /api/preview-claim`, which hands out that cookie during the short Preview
  window (see 3 below). The token is 24 random bytes made at start, or
  `RIGHTHTML_TOKEN` when set. It is written to `~/.righthtml/token-<port>` (mode
  `0600`; the folder is created `0700` when the bridge makes it, and an existing
  folder keeps its mode). The Claude Code mod and the MCP adapter read it from
  there and send it as the header.
- Mutating calls also require `x-righthtml: 1`, which forces a CORS preflight
  that the server never answers for other origins.
- Only `.md`, `.markdown`, `.mdx` and `.txt` files can be opened and saved as
  documents. Images (`/api/asset`) have a list of their own (`.png`, `.jpg`,
  `.jpeg`, `.gif`, `.webp`, `.svg`, `.avif`). For both, symlinks are resolved
  first and the target's extension is checked too; a Markdown symlink pointing
  at another file type is refused.
- Image responses (`/api/asset`) carry
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`
  and `nosniff`, and SVG is served `inline` only after the path checks.
- Mermaid renders with `securityLevel: 'strict'`, no HTML labels, and the
  result is displayed as an `<img>` so SVG scripts cannot run.

## How a browser gets in

A browser page cannot read the token file. The bridge serves the editor's own
files to anyone on loopback, but its `/api` only to a page that holds its
session cookie, `mir_<port>=<token>`, `HttpOnly`, `SameSite=Strict`, `Path=/`.
The cookie value is the token itself. A page talking to the bridge directly gets
it in one of three ways; the Preview relay (below) has a cookie of its own.

1. **The editor link.** The agent integration opens
   `http://localhost:<port>/?t=<token>`. The bridge answers with a redirect to the
   same address without `t` and sets the cookie, so the token leaves the address
   bar on the first load.
2. **The "Open in Chrome" ticket.** A chat app's pane can hand its address to
   another browser ("Open in Chrome" in Claude Desktop). That browser has no
   cookie, so the page keeps a one-time ticket in its own address bar
   (`web/src/openlink.js`):
   - The page asks the bridge for a ticket (`POST /api/open-link`, which needs the
     cookie and the write header) when it loads, every 2 minutes after that, and
     when it becomes visible or focused (at most once a minute), and puts it in
     the address bar as `?t=<ticket>` with `history.replaceState`. A hidden page
     asks for none.
   - A ticket is 24 random bytes, kept only in the bridge's memory. It expires
     5 minutes after it was issued, and a restart of the bridge drops all of
     them. At most 50 are held; issuing one more drops the oldest. A new ticket
     does not cancel the earlier ones, so a page left open and visible usually
     has a few unexpired tickets out (it asks for one a minute at most); a page
     that is hidden, asleep, just opened, or whose tickets other pages pushed out
     of the 50 may have none.
   - It is single use: the first request that presents it removes it, whether or
     not it was still valid. It is accepted only as `GET /` (the page itself), not
     as an `/api` credential, and only from a browser that is not already signed
     in (one that is keeps its cookie and spends nothing).
   - Someone who sees the address bar (a screenshot, a screen share, a shoulder)
     learns a ticket. On this machine, within those 5 minutes and before anyone
     else uses it, it lets one browser in with the full session cookie: the same
     access as the token, to every Markdown and text file the user can read or
     write. They cannot use it from another machine (the bridge listens on
     loopback only and checks `Host`), after it expires or has been used, or as
     the token for API calls; and the address bar never shows the token itself.
3. **The Desktop Preview pane.** Claude Desktop's Preview pane opens `/` in a
   fresh browser context. For 15 seconds after `POST /api/preview-arm` (which
   needs the token), or after the bridge starts with `--keep-alive`, the first
   cookieless document load of `/` (`Sec-Fetch-Dest: document`,
   `Sec-Fetch-Site: none` or `same-origin`), or a same-origin
   `GET /api/preview-claim`, receives the cookie. The window closes on that first
   use.

POST calls are accepted with the cookie or with the token header.

### The Preview relay

When Claude Desktop's Preview starts the editor's launch configuration
(`--keep-alive`) and gives it a port of its own (`PORT` set to anything but
4527) while the bridge holds 4527, that process serves the editor on its port
as a relay (`server/relay.mjs`) and holds no files or token of its own:

- Its cookie is `mir_<relay port>`, `HttpOnly`, `SameSite=Strict`, `Path=/`, and
  its value is 24 random bytes the relay makes at start and keeps in memory. It
  is not the bridge's token and is no credential for the bridge.
- It gives that cookie out once: to the first cookieless document load of `/`
  (`Sec-Fetch-Dest: document`, `Sec-Fetch-Site: none` or `same-origin`), or a
  same-origin `GET /api/preview-claim`, within 15 seconds of its start. It takes
  no `?t=` link token and no ticket.
- It checks `Host` and the write header like the bridge, and forwards only
  `/api` requests that carry its cookie, to the bridge on `127.0.0.1`, with the
  bridge's token (read from its `~/.righthtml/token-<port>`) in place of the cookie. The bridge's
  `Set-Cookie` headers are dropped on the way back.

## Upgrades: stopping a bridge of an earlier name

RightHTML was called MarkItRight (0.2) and EditInClaude (0.1). A bridge started
under one of those names can still hold port 4527 after an upgrade, and it
answers only its own token header, so nothing current can use it. The bridge,
the MCP adapter and the installers ask such a process to exit
(`server/legacy-bridge.mjs`), and only when all of these hold:

- the earlier product's token file (`~/.markitright/token-<port>`, or
  `~/.claude/edit-in-claude/token-<port>`) is a regular file, not a link, owned by
  this user and at most 512 bytes;
- the service on `127.0.0.1:<port>` refuses `/api/health` without a token (401),
  and accepts it with that file's token under the earlier header, naming a pid;
- that pid is not 1, this process or its parent, and the system (`lsof`, else
  `ss`) reports it as the only process of this user listening on
  `127.0.0.1:<port>`;
- its command line runs a bridge script (`…index.mjs`), and `ps` reports its
  start time;
- right before the signal it is still the only listener and has the same start
  time (so a reused pid is not hit).

Then it gets `SIGTERM`, never `SIGKILL`, and the caller waits up to 4 seconds for
the port to be free (then looks once more). When the system cannot answer any of
these questions, nothing is signaled. This happens when the bridge finds its port
taken at start, when the MCP adapter finds a bridge that refuses the current
token, and when an installer runs. The installer then removes the earlier name's
token files, except one for a port that something other than the current bridge
still holds after the takeover failed: that file is the only key to the bridge
still running there, so it is kept for the next try.

A bridge of the current name is never signaled: after an upgrade within RightHTML,
the running bridge keeps serving until its session ends. An install never removes
an earlier version's files (see below), so a bridge started from one keeps its
editor files.

## What the installer writes

`righthtml install` writes the hosts' own configuration and names absolute paths in
it. Codex (`~/.codex/config.toml`) and Antigravity
(`~/.gemini/config/mcp_config.json`) get `node` and `adapters/mcp/server.mjs`.
Claude Code gets the package folder as a plugin marketplace (through the `claude`
CLI), and `~/.righthtml/config.json` names `node` and `server/index.mjs`, which the
plugin starts the bridge with.

None of these paths point into npm's cache:

- Run through `npx`, the package is first copied to `~/.righthtml/app/<version>/`
  and registered from there (`~/.righthtml/app` is created `0700` when missing; an
  existing one keeps its mode). A version folder is complete once it holds
  `.righthtml-complete`, written last; a complete one is reused and never written
  again.
- The `node` registered is the one running the install, unless that one is in
  npm's cache: then it is the first Node.js 22.12 or newer on `PATH` outside it.
  With none, the install stops before it changes anything.
- An install removes nothing from `~/.righthtml/app` but its own staging folder.
  `righthtml uninstall` removes the installer's complete version folders once no
  host names any. Anything else in `~/.righthtml/app`, including a version folder
  without `.righthtml-complete`, is left alone; one standing where a version has to
  go stops the install.

If the Claude plugin's upgrade fails after the earlier version's registration
was taken out (the `claude` CLI does not take the same marketplace name from a
second folder), the installer registers the earlier version again and puts
`~/.righthtml/config.json` back as it was, or says what is left and the command
that fixes it.

## Known limits

- Another process running as the same user can read the token file. The token
  separates other websites from the bridge; it does not defend against local
  processes with your filesystem access.
- Browsers scope cookies by host, not by port. Once the editor's cookie is set
  on `localhost`, the browser also sends it to any other service you open on
  `localhost:<other port>`, which could then use it against the bridge. Treat
  other local web services in the same browser profile as trusted, or use a
  separate profile for them.
- The open-link ticket and the Preview window are bearer credentials for a
  short time, as described above. Anyone with local access who obtains one in
  time gets a full session.
- The workspace root is whatever the mod passes as the session `cwd`, or
  `RIGHTHTML_ROOT`. It is also the base for relative paths, but an absolute path
  is used as given: an authenticated caller can open any `.md` / `.txt` file the
  user can read or write, inside the root or not. The token, not the root, is
  the boundary.
- The bridge never executes file content. Markdown is rendered by the editor
  with Mermaid's strict security level and HTML labels disabled; raw HTML in a
  document is not executed as script.

## Reporting

Please report suspected vulnerabilities privately through GitHub's
"Report a vulnerability" (Security → Advisories) instead of a public issue.
Include the version/commit, your OS, and a minimal reproduction.
