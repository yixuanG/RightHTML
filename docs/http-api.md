# HTTP API

The bridge listens on `127.0.0.1:4527` by default (`RIGHTHTML_PORT`).

Every `/api` call except `GET /api/preview-claim` (see below) needs the session token, either as `x-righthtml-token: <token>`
or as the `mir_<port>` HttpOnly cookie. The token is in
`~/.righthtml/token-<port>` (mode 0600) and printed nowhere else.
Mutations also need `x-righthtml: 1`; the Host header must be `127.0.0.1:<port>`
or `localhost:<port>`.

Errors are JSON: `{ "error": "message" }`, with `409` responses also carrying
`diskContent` / `diskHash` (or `missing: true`).

## Files

| Method | Path | Body / query | Returns |
|---|---|---|---|
| GET | `/api/state` | `?root=<optional selection scope>` | `{ root, current, currentRel, recent[], editors, pending, composer, lang }`. `lang` is the editor's language setting (`en`, `zh`, or `null` when it follows the system) |
| POST | `/api/lang` | `{ lang: 'en' \| 'zh' \| null }` | `{ lang }`. Sent by the editor page on load |
| POST | `/api/root` | `{ root, clearCurrent? }` | `{ root }` and a `root` event |
| GET | `/api/files` | — | `{ root, files[{ path, rel, name }] }` |
| GET | `/api/file` | `?path=` | `{ path, rel, name, content, hash, mtimeMs, preview, previewRoot }`; `preview` is the preview origin's URL for the file, with `?__rhrev=<hash>` |
| PUT | `/api/file` | `{ path, content, baseHash?, force? }` | `{ hash }`, or `409` conflict |
| POST | `/api/current` | `{ path, create? }` | `{ path, rel, editors }` and an `open` event |
| POST | `/api/locate` | `{ path, text?, lines? }` | `{ ok: true, path, rel, editors }` and a `locate` event |
| GET | `/api/asset` | `?base=&src=` | image bytes (CSP-sandboxed) |

A `PUT` whose `content` already matches the disk returns
`{ hash, unchanged: true }`. `baseHash` is the version the caller means to replace:
anything else on disk is a `409`. `baseHash: "missing"` writes a file that is gone,
and is a `409` if it is back. `force: true` skips the conflict check (the editor does
not use it).

Files are read up to 8 MiB. A file that is not valid UTF-8 comes back with
`readOnly: "encoding"` and a lossy `content`; a `PUT` to it answers `415`
(with or without `force`), since saving would replace its bytes. A `PUT`
whose `content` is over 8 MiB answers `413`.

`editors` counts SSE connections. `pending` counts selections available to MCP
for the requested root, which defaults to the bridge workspace. `composer`
is true for 3 seconds after a successful `GET /api/quotes?mod=<build>` poll.
With `clearCurrent: true`, switching roots clears the current file if it is
outside the new root. `current` and `currentRel` are null when no file is open.

## Quotes

| Method | Path | Body / query | Returns |
|---|---|---|---|
| POST | `/api/quote` | `{ source, text, prompt?, lines?, heading?, mode? }` | `{ id, ref, queued }` |
| GET | `/api/quote` | `?ref=<ref>&root=<optional scope>` | `{ quote }` or `404` |
| GET | `/api/quotes/pending` | `?root=<optional scope>` | `{ quotes[] }` currently pending for MCP |
| POST | `/api/quotes/take` | `{ root? }` | `{ quotes[] }` and marks them delivered for MCP |
| GET | `/api/quotes` | `?mod=<build>` | `{ quotes[] }` pending for the Claude mod |
| POST | `/api/quotes/ack` | `{ ids: [] }` | `{ remaining }` |
| POST | `/api/mod-report` | free-form delivery report | `{ ok: true }` |
| GET | `/api/mod-report` | — | `{ reports[], lastPollAt, pollCount, pollFrom }` |

`mode` accepts `insert` (default, fill the prompt box), `send` (submit
directly), or `clipboard` (store a reference for MCP and skip the composer
queue). `queued` counts the quotes still in the composer queue. A quote
includes its creation `root`, `id`, timestamp `at`, and reference, for example
`‹site/index.html:12-14›`. Repeated selections at the same path and lines get a
numbered reference while the previous one is retained.

The most recent 50 selections are kept in memory for up to 24 hours, and a
reference is never reused for another passage while the bridge runs. The
composer queue (`GET /api/quotes`) has no time limit of its own: a quote
stays there until the Claude mod acknowledges it. It holds 50: while that
many wait, a further insert or send `POST /api/quote` answers `429` and
queues nothing (clipboard quotes do not use the queue).
Reference lookup works after either type of delivery. Supply an absolute
`root` to look up or take quotes created in that folder or below it. The
default scope is the active workspace. The Claude mod acknowledges delivery
through its own queue. Its acknowledgement also marks the quote delivered
for MCP.

## Events

`GET /api/events?path=<optional filter>` is an SSE stream. Events:

| Type | Payload |
|---|---|
| `hello` | `{ current }` |
| `file-changed` | `{ path, content, hash, mtimeMs }` |
| `file-removed` | `{ path }` |
| `open` | `{ path, rel }` |
| `locate` | `{ path, text, lines }` |
| `quote-queued` / `quote-delivered` | `{ id }` / `{ ids }` |
| `root` | `{ root }` |

## Auth handshake

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/open-link` | `{ ticket }`, a single-use token valid for 5 minutes |
| GET | `/?t=<ticket-or-session-token>&file=<path>&lines=<range>` | sets the cookie, then redirects with `t` removed |
| POST | `/api/preview-arm` | opens a 15s window |
| GET | `/api/preview-claim` | same-origin document claims the cookie once |
| GET | `/api/health` | `{ ok, root, pid, quotes, composer }`. `quotes` counts pending composer quotes |
| any | `/api/noop` | `204`; the editor's `beforeunload` beacon |

`preview-arm` + `preview-claim` are how the Desktop Preview pane gets a session
without putting the token in its URL.
