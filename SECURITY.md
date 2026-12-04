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
- Only `.html` and `.htm` files can be opened and saved as documents. Images (`/api/asset`) have a list of their own (`.png`, `.jpg`,
  `.jpeg`, `.gif`, `.webp`, `.svg`, `.avif`). For both, symlinks are resolved
  first and the target's extension is checked too; an HTML symlink pointing
  at another file type is refused.
- Image responses (`/api/asset`) carry
  `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`
  and `nosniff`, and SVG is served `inline` only after the path checks.
- `/api` calls whose `Origin` is `null` (a sandboxed page) or whose
  `Sec-Fetch-Site` is `cross-site` are refused with 403, whatever credentials
  they carry. Page navigations to the editor itself are not affected.

## The page being edited runs its own scripts

Unlike RightMD, the document here is a web page, and showing it faithfully means
running its scripts. They are treated as untrusted:

- The page is served by a second listener, the **preview origin**
  (`server/preview.mjs`, `127.0.0.1:<RIGHTHTML_PREVIEW_PORT>`, default 4529, any
  free port if taken). It is read-only (GET/HEAD), sets no cookie, answers no API,
  and checks `Host`. Its URLs carry an 18-byte random capability made at start:
  `/<capability>/f/<absolute path>`; anything else is 404.
- It serves only files under the workspace root or under the folder of an HTML
  file the editor opened through the authenticated API, after resolving symlinks
  (a link pointing outside is 404), and only known media types.
- Root-relative URLs (`src="/app.js"`, `<base href="/slides/">`) would leave the
  capability behind, so the preview rewrites them instead of guessing where a
  capability-less request came from: it reads no `Referer` and no cookie. In
  served HTML (attributes that load or link something, `style` attributes,
  `<style>` text, template content included) and in served UTF-8 stylesheets,
  a URL that starts with a single `/` gets `/<capability>/f/<site root>` put in
  front. The site root is the workspace root, or for a file outside it, the
  folder of the HTML file it was opened from. The rewritten URL passes the same
  capability and folder checks as any other; a request without the capability
  is still 404. Not rewritten, so they miss: URLs that scripts build at run time
  (`fetch('/data.json')`, `import('/x.js')`, module `import` statements),
  `srcdoc` documents, and stylesheets that are not UTF-8.
- The editor shows it in `<iframe sandbox="allow-scripts allow-forms
  allow-modals allow-popups allow-downloads">`, **without `allow-same-origin`**.
  The page gets an opaque origin: it cannot read the editor's DOM, its
  `SameSite=Strict` cookie is not sent with the page's requests, and the bridge
  refuses its `Origin: null` calls anyway. The editor's document carries
  `Content-Security-Policy: frame-ancestors http://127.0.0.1:* http://localhost:*`.
- Only the document the editor loads (its iframe URL carries `?__rh=`) gets the
  runtime and `frame-ancestors`. A page nested in it (an iframe or frame) or one
  the preview is navigated to (a link followed in interact mode) is served
  without the runtime, and nothing in it is edited by location. Messages its own
  scripts post come from another window (a nested page) or lack the load id
  (below), and the editor drops them. It also goes without `frame-ancestors`,
  which a nested page could never pass: its parent is the sandboxed preview,
  whose opaque origin no source matches. Its URL still needs the capability.
- Nested documents are quote-only. In edit mode child frames ignore the pointer
  (an adopted style sheet sets `pointer-events: none` on `iframe`, `frame`,
  `object` and `embed`), so a click selects the frame element instead of
  reaching the page inside; in interact mode they work as usual.
- Every served page carries a `Content-Security-Policy` that lets typical pages
  run as written and stops some outbound traffic:
  - Allowed: scripts, styles, images, fonts, media, frames and workers from this
    machine (`'self'`, `http://127.0.0.1:*`, `http://localhost:*`), inline code
    and `eval`, `data:`, `blob:`, and any `https:` host, so CDNs (jsDelivr,
    cdnjs, unpkg, Google Fonts) keep working. `fetch`, XHR and WebSockets may also
    use `wss:` and `ws://` on this machine. A page served with its scripts
    blocked (below) gets `script-src`, `script-src-attr` and `object-src` on top,
    which leave only the runtime running.
  - Blocked: plain `http:` from other hosts, other schemes, and every form
    submission (`form-action 'none'`), to this machine included.
  - Navigation: CSP has no working `navigate-to`. The editor page instead sends
    `Content-Security-Policy: frame-src http://127.0.0.1:* http://localhost:*`,
    and Chrome applies a parent's `frame-src` to every navigation of its frames,
    so a followed link, a form or `location.href` cannot take the preview to
    another machine: the frame shows the browser's "blocked" page, and the next
    mode switch reloads the file.
  - Not blocked: a script can still send anything the page holds to any
    `https:` host (`fetch`, an image URL), so this is no exfiltration barrier;
    popups (`allow-popups`: `target=_blank` links, `window.open`) open any
    address in a new, still sandboxed window; and the preview can still be
    navigated to other pages on this machine.
- Preview responses send `Access-Control-Allow-Origin: *` so the sandboxed page
  can load its own fonts and module scripts. Anyone who knows the capability can
  therefore read the served files from any local page; the capability lives only in
  the editor's iframe `src` and in the bridge's memory.
- The editor runtime (`preview-runtime/runtime.js`) is injected into the page and
  shares its JavaScript realm. A page script could therefore send the editor the
  same messages the runtime sends; the editor knows the sender only as the
  iframe's window, or as the channel of the document it loaded (below). It
  treats messages as requests about **that one file**: an edit can only change
  the open file's content; a "quote" message only opens the quote popover, which
  you must confirm before anything reaches the chat. The page cannot choose
  another file, call the bridge, or send to the chat by itself.
- **No message from the page writes the file on its own.** A message leads to
  a disk write only when it came on the loaded document's channel and the page
  may write: its scripts are blocked, or you chose **Allow for this file**. This
  covers every path from a message to a save:
  - a visual edit commit;
  - `⌘S` pressed in the page (the runtime forwards it). In a page whose scripts
    run and are not allowed it saves nothing and says to press `⌘S` outside the
    page, where the editor's own shortcut saves;
  - the save before a realign ("Page and text in step" in ARCHITECTURE.md): a
    `ready` naming another revision while the editor holds unsaved text. On a
    locked page the preview waits instead, and the status bar asks you to save;
  - the save before a quote: the quote popover opened by `⌘L` in a locked page
    does not save first; with unsaved text it asks you to save.
  The editor takes a forwarded shortcut or an unprompted quote only while the
  page holds the focus and the visual view is shown, so a script cannot pop
  the quote popover (or the file picker) up and take your keyboard while you
  type elsewhere, for example in source mode. Your own actions in the editor
  save as usual: its `⌘S`, its buttons (**Block scripts & edit** and **Run
  scripts** save before reloading), switching files or modes, and the autosave
  of what you type in source mode.
- **Opening a file keeps visual commits locked for its scripts by default.** The editor
  decides from its own copy of the text (html-core `hasScripts`), never from
  anything the page says, whether the page runs code of its own: `<script>`
  (HTML or SVG), an `on*` attribute, a `javascript:` URL in an attribute that
  is followed or loaded (`href`, `src`, `action`, `formaction`, `data`, …), an
  `<iframe srcdoc>` (it shares the page's origin), `<object>`, `<embed>`, or an
  SVG `<set>`/`<animate>` that can point a link at `javascript:`.
  - **A page without scripts** is loaded with `?__rhns=1`. The preview adds
    `script-src 'nonce-<random>'; script-src-attr 'none'; object-src 'none'` to
    the page CSP, with a fresh nonce per response that only the runtime tag
    carries. The runtime is then the only code in the page, so nothing else can
    post its messages, and visual edits go through without a question. Getting
    the detection wrong is safe either way: a page wrongly counted as static has
    its scripts blocked by the CSP (it may render incompletely); one wrongly
    counted as scripted only asks first.
  - **A page with scripts** runs them, so charts and slides work; selecting,
    quoting, interact mode and source mode work as usual. Visual editing is
    locked: the editor sends no `edit-begin` and writes no `edit-commit` ("A page
    script tried to edit this file"). The first real double-click or `Enter` in
    the page (only while the page holds the focus, so a script firing while you
    are elsewhere cannot raise it) shows a question in the bar under the tabs,
    which takes no focus: **Allow for this file** (kept in memory only, until the
    editor page reloads), **Block scripts & edit** (the page reloads with
    `?__rhns=1` and can be edited; a notice stays up with **Run scripts**, which
    reloads with scripts and locks again unless the file was allowed), or
    **Cancel**.
  - **The page stays the file's page.** A page shown without scripts could try
    to send the frame to another document whose scripts run and post as the
    runtime. Each load gets a random id from the editor (`__rh=<id>`); the
    preview echoes it on the runtime tag (`data-rh-load`), the runtime puts it in
    every message, and the editor drops messages with another id. The id is
    public and correlates messages with the load. It is in the preview markup
    and URL, so a later document may know it. The preview sends a default
    `Referrer-Policy: no-referrer`, which page markup can override for its own
    requests.
  - **Writes are bound to the loaded document.** The runtime makes a
    `MessageChannel` at the start of the preview and transfers one end to the
    editor with `connect`. The revision in `ready`, edits and forwarded
    shortcuts go on that channel. With scripts blocked the editor accepts the
    first connection for the load and pauses editing on another connection,
    a second `load` or `ready`, or the runtime's `pagehide`, dropping the
    channel. A document that takes the
    frame's place later cannot have the channel, whatever id it knows: its
    edits, `⌘S` and mode switches go nowhere, on the window or on a channel of
    its own. The preview gives `<meta http-equiv=refresh>` an inert value and
    the runtime blocks ordinary in-frame link clicks to other documents in
    interact mode. A paused page comes back with the next mode switch. This
    rests on the first document in a frame the editor just made being the one
    it loaded: no page holds a reference to that frame before then.
  - With scripts running, a page that reloads itself is a new document with a
    channel of its own, which the editor takes with `connect`; the previous
    one is dropped on `pagehide`. The shell accepts the replacement using
    the iframe window and the public load id. It cannot establish that the
    new document comes from the same file. Before Allow the write gate still
    applies. After Allow a replacement in that frame can inherit the open
    file's write authority, and scripts in the allowed page can use its own
    channel (see below).
- Once a page with scripts is allowed, two more checks stand in front of edits
  (they apply to every page):
  - **Real input.** The runtime marks an edit request `trusted` only when it
    comes from an `isTrusted` double-click or `Enter`, and an edit commit only
    when that request began the edit and an `isTrusted` key (not `Enter` or
    `Escape` alone, not a ⌘/Ctrl shortcut), `beforeinput`, `input`, `paste` or
    `drop` reached the element while it was open. Its listeners are registered
    on `window` in the capture phase before any page script runs, so the page
    cannot hide your input from them. The editor refuses requests and commits
    without the mark ("A page script tried to edit this file") and puts the
    element back as the file has it. Messages without the mark and synthetic
    edit events are refused. Once real input reaches the element, this check
    cannot tell which changes to its contents came from the user.
  - **Undo.** Every visual edit the editor applies shows "Edited `<tag>` · Undo"
    for 8 seconds. Undo puts back the whole text from before that edit and saves
    it through the same conflict-checked path as any save; the last 10 visual
    edits of the open file can be stepped back (the list is cleared when you
    switch files). An undo never overwrites a change made after the edit, by
    source mode or on disk.
  - **What they do not stop, after Allow.** These flags are fields in messages
    an allowed page's scripts can write too. A script written against this
    runtime can read the load id, get hold of the document's channel, post the
    messages with `trusted: true` itself, or patch the built-ins the runtime
    calls (it shares the realm) to steer what the runtime reports. It can also
    press `⌘S` in the page or name another revision in a `ready`, which saves
    the text the editor holds. A forged edit is limited to the open file
    and follows the regular autosave and conflict checks. The undo toast lasts
    8 seconds, and the 10-edit history can lose older edits. A file whose
    scripts you allowed can therefore remain changed even if you missed the
    notification. The visual commit path grants this authority after Allow.
- The preview reads the file separately from the editor. The runtime tag names
  the revision the page was served from (`data-rh-rev`). When it is not the text
  the editor holds, edits are refused until the editor has re-read the file (or
  saved its text and reloaded the page), so a location never names a different
  element than the one you see (see ARCHITECTURE.md, "Page and text in step").
- The `data-rh-loc` attributes and the runtime exist only in the served copy; the
  file on disk is never instrumented.

## How a browser gets in

A browser page cannot read the token file. The bridge serves the editor's own
files to anyone on loopback, but its `/api` only to a page that holds its
session cookie, `rh_<port>=<token>`, `HttpOnly`, `SameSite=Strict`, `Path=/`.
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
     access as the token, to every HTML file the user can read or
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

- Its cookie is `rh_<relay port>`, `HttpOnly`, `SameSite=Strict`, `Path=/`, and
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
  separate profile for them. The preview origin is such a port: it ignores the
  cookie, and the sandboxed page never gets to send it.
- The open-link ticket and the Preview window are bearer credentials for a
  short time, as described above. Anyone with local access who obtains one in
  time gets a full session.
- The workspace root is whatever the mod passes as the session `cwd`, or
  `RIGHTHTML_ROOT`. It is also the base for relative paths, but an absolute path
  is used as given: an authenticated caller can open any `.html` / `.htm` file the
  user can read or write, inside the root or not. The token, not the root, is
  the boundary.
- The bridge never executes file content; the browser does, inside the sandbox
  above. Opening an HTML file in RightHTML lets its scripts reach any `https:`
  host (the page CSP above blocks plain `http:` and forms, not that), but gives
  them no access to the editor, the bridge or your other files.
- Opening a file does not let its scripts write it, or make the editor save
  the text it holds: a page without scripts is shown with them blocked, and a
  page with scripts is locked for visual edits and for saves from the page.
  Once you choose **Allow for this file**, a page script written against the
  runtime can rewrite that file in edit mode until the editor page is reloaded.
  Allow only files you trust to modify themselves; otherwise use **Block
  scripts & edit**.
- With scripts blocked, the page's own scripts do not run: charts, slides and
  other script-drawn parts may be missing, and links in interact mode do not
  navigate.

## Reporting

Please report suspected vulnerabilities privately through GitHub's
"Report a vulnerability" (Security → Advisories) instead of a public issue.
Include the version/commit, your OS, and a minimal reproduction.
