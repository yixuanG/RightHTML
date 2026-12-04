// The HTTP API. One entry per endpoint: add a route here and it is live.
// Handlers run after the session token check (see app.mjs) and throw httpError
// for anything that is not a 200.
//
//   { method, path, handler({ req, res, url, body }) }
//
// `method: '*'` accepts any verb. `body()` parses the JSON body on demand.
import fsp from 'node:fs/promises'
import path from 'node:path'

import { issueOpenTicket } from './auth.mjs'
import { MAX_BYTES, PREVIEW_ARM_MS } from './config.mjs'
import { httpError } from './errors.mjs'
import { readBody, send } from './http.mjs'
import { readFile, writeFile } from './files.mjs'
import { previewRoot, previewUrl } from './preview.mjs'
import { listDocs, resolveFilePath, resolvePath } from './paths.mjs'
import {
  ackQuotes,
  composerActive,
  composerQueueFull,
  enqueueQuote,
  forgetSelfWrites,
  getRoot,
  pendingQuotes,
  quoteByRef,
  recordReport,
  rel,
  setRoot,
  sseClients,
  state,
  touchRecent,
  withPathLock,
} from './store.mjs'
import { sendToThread, threadMessage, validThread } from './t3.mjs'
import { broadcast, watchFile } from './watch.mjs'
import { holdsRoot } from './workspace.mjs'

const IMG = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
}

function selectionRoot(root = getRoot()) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw httpError(400, 'root must be absolute')
  return path.resolve(root)
}

// A new file starts as a small valid page, so there is something to click and edit.
const escapeHtml = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const newPage = (name) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(name)}</title>\n</head>\n<body>\n<h1>${escapeHtml(name)}</h1>\n<p>Start writing here.</p>\n</body>\n</html>\n`

export const routes = [
  {
    method: 'POST',
    path: '/api/open-link',
    handler: ({ res }) => send(res, 200, { ticket: issueOpenTicket() }),
  },
  {
    // The editor page's language setting: 'en', 'zh', or null when it follows the
    // system. The Claude Code mod reads it back from /api/state to speak the same.
    method: 'POST',
    path: '/api/lang',
    handler: async ({ res, body }) => {
      const { lang = null } = (await body()) ?? {}
      if (lang !== null && lang !== 'en' && lang !== 'zh') throw httpError(400, 'lang must be "en", "zh" or null')
      state.lang = lang
      return send(res, 200, { lang })
    },
  },
  {
    method: 'POST',
    path: '/api/preview-arm',
    handler: ({ res }) => {
      state.previewArmUntil = Date.now() + PREVIEW_ARM_MS
      return send(res, 200, { ok: true })
    },
  },
  {
    method: '*',
    path: '/api/health',
    handler: ({ res }) =>
      send(res, 200, {
        ok: true, root: getRoot(), pid: process.pid, quotes: state.quotes.length, composer: composerActive(),
      }),
  },
  {
    method: 'GET',
    path: '/api/state',
    handler: ({ res, url }) =>
      send(res, 200, {
        root: getRoot(),
        current: state.current,
        currentRel: state.current && rel(state.current),
        recent: state.recent.map((a) => ({ path: a, rel: rel(a), name: path.basename(a) })),
        composer: composerActive(),
        editors: sseClients.size,
        lang: state.lang,
        pending: pendingQuotes(selectionRoot(url.searchParams.get('root') ?? undefined)).length,
      }),
  },
  {
    method: 'POST',
    path: '/api/root',
    handler: async ({ res, body }) => {
      const { root, clearCurrent } = (await body()) ?? {}
      // An empty root would resolve to the server's own cwd: refuse it instead.
      if (typeof root !== 'string' || !root.trim()) throw httpError(400, 'root required')
      const dir = path.resolve(root)
      const st = await fsp.stat(dir).catch(() => null)
      if (!st?.isDirectory()) throw httpError(400, 'not a directory')
      setRoot(dir)
      if (clearCurrent === true && state.current && !holdsRoot(dir, state.current)) state.current = null
      broadcast({ type: 'root', root: dir })
      return send(res, 200, { root: dir })
    },
  },
  {
    method: 'POST',
    path: '/api/current',
    handler: async ({ res, body }) => {
      const b = await body()
      const abs = resolvePath(b.path)
      // Only ENOENT means "not there"; a permission error must not turn into a create.
      const st = await fsp.stat(abs).catch((e) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (st && !st.isFile()) throw httpError(400, `not a file: ${abs}`)
      if (!st) {
        if (!b.create) throw httpError(404, `not found: ${abs}`)
        // Resolve symlinks exactly like PUT: never create a file through a link.
        const target = await resolveFilePath(abs, true)
        await fsp.mkdir(path.dirname(target), { recursive: true })
        try {
          await fsp.writeFile(target, newPage(path.basename(abs).replace(/\.html?$/i, '')), { encoding: 'utf8', flag: 'wx' })
        } catch (e) {
          if (e.code !== 'EEXIST') throw e
          // Appeared between the check and the create: keep what is there.
          const appeared = await fsp.stat(target).catch(() => null)
          if (!appeared?.isFile()) throw httpError(409, `path is not a file: ${target}`)
        }
      }
      state.current = abs
      touchRecent(abs)
      // `editors`: open editor pages that switched to the file on their own
      const editors = broadcast({ type: 'open', path: abs, rel: rel(abs) })
      return send(res, 200, { path: abs, rel: rel(abs), editors })
    },
  },
  {
    method: 'GET',
    path: '/api/files',
    handler: async ({ res }) => {
      const files = await listDocs(getRoot())
      return send(res, 200, {
        root: getRoot(),
        files: files.map((a) => ({ path: a, rel: rel(a), name: path.basename(a) })),
      })
    },
  },
  {
    method: 'GET',
    path: '/api/file',
    handler: async ({ res, url }) => {
      const abs = resolvePath(url.searchParams.get('path'))
      const fail = (e) => {
        throw e.status ? e : httpError(404, `not found: ${abs}`)
      }
      const real = await resolveFilePath(abs).catch(fail)
      const info = await withPathLock(real, async () => {
        const file = await readFile(real)
        // A re-read can see an external change before the watcher does. A later
        // external restore of our previous bytes must still reach the editor.
        if (state.selfWrites.get(real)?.hash !== file.hash) forgetSelfWrites(real)
        state.lastHash.set(abs, file.hash)
        return file
      }).catch(fail)
      touchRecent(abs)
      watchFile(abs, real)
      // allows the file's folder first; names the revision read here, the page
      // names the one it was served (they differ if the file changed in between)
      const preview = previewUrl(abs, info.hash)
      return send(res, 200, { path: abs, rel: rel(abs), name: path.basename(abs), ...info, preview, previewRoot: preview && (await previewRoot(real)) })
    },
  },
  {
    method: 'PUT',
    path: '/api/file',
    handler: async ({ res, body }) => {
      const b = await body()
      const requested = resolvePath(b.path)
      if (typeof b.content !== 'string') throw httpError(400, 'content required')
      if (Buffer.byteLength(b.content) > MAX_BYTES) throw httpError(413, 'file too large')
      const abs = await resolveFilePath(requested, true)
      const out = await writeFile(abs, b.content, { baseHash: b.baseHash, force: !!b.force })
      // Only a real write updates the watcher's view. An "unchanged" PUT must not
      // swallow an external change that is still inside the watch debounce.
      if (out.status === 200 && !out.body.unchanged) {
        state.lastHash.set(requested, out.body.hash)
        watchFile(requested, abs)
      }
      return send(res, out.status, out.body)
    },
  },
  {
    method: 'GET',
    path: '/api/events',
    handler: ({ req, res, url }) => {
      const only = url.searchParams.get('path')
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        connection: 'keep-alive',
      })
      res.write(`data: ${JSON.stringify({ type: 'hello', current: state.current })}\n\n`)
      const client = { res, path: only ? resolvePath(only) : null }
      sseClients.add(client)
      const ping = setInterval(() => res.write(': ping\n\n'), 20_000)
      req.on('close', () => {
        clearInterval(ping)
        sseClients.delete(client)
      })
    },
  },
  {
    method: 'POST',
    path: '/api/quote',
    handler: async ({ res, body }) => {
      const b = await body()
      if (typeof b.text !== 'string' || !b.text.trim()) throw httpError(400, 'text required')
      // From the editor in a T3 Code thread's preview: straight to that thread.
      if (b.thread !== undefined) {
        if (!validThread(b.thread)) throw httpError(400, 'invalid thread')
        const q = enqueueQuote({
          source: b.source ? rel(resolvePath(b.source)) : 'untitled.html',
          text: b.text,
          prompt: typeof b.prompt === 'string' ? b.prompt : '',
          lines: typeof b.lines === 'string' ? b.lines : undefined,
          heading: typeof b.heading === 'string' ? b.heading : undefined,
          selector: typeof b.selector === 'string' && b.selector.length <= 500 ? b.selector : undefined,
          mode: 'clipboard',
        }, { waiting: false })
        const label = (b.lang ?? state.lang) === 'zh' ? 'Ⓗ 网页选区' : 'Ⓗ Selection'
        await sendToThread(b.thread, threadMessage({ label, ...q, fence: 'html' }))
        return send(res, 200, { id: q.id, ref: q.ref, thread: b.thread })
      }
      const mode = ['send', 'clipboard'].includes(b.mode) ? b.mode : 'insert'
      if (mode !== 'clipboard' && composerQueueFull()) throw httpError(429, 'too many selections are waiting for the chat; send or clear them first')
      const q = enqueueQuote({
        source: b.source ? rel(resolvePath(b.source)) : 'untitled.html',
        text: b.text,
        prompt: typeof b.prompt === 'string' ? b.prompt : '',
        lines: typeof b.lines === 'string' ? b.lines : undefined,
        heading: typeof b.heading === 'string' ? b.heading : undefined,
        selector: typeof b.selector === 'string' && b.selector.length <= 500 ? b.selector : undefined,
        mode,
      })
      if (q.mode !== 'clipboard') broadcast({ type: 'quote-queued', id: q.id })
      return send(res, 200, { id: q.id, queued: state.quotes.length, ref: q.ref })
    },
  },
  {
    method: 'GET',
    path: '/api/quote',
    handler: ({ res, url }) => {
      const ref = url.searchParams.get('ref')
      if (!ref?.trim()) throw httpError(400, 'ref required')
      const quote = quoteByRef(ref, selectionRoot(url.searchParams.get('root') ?? undefined))
      if (!quote) throw httpError(404, 'selection reference not found')
      return send(res, 200, { quote })
    },
  },
  {
    method: 'GET',
    path: '/api/quotes/pending',
    handler: ({ res, url }) => {
      const root = selectionRoot(url.searchParams.get('root') ?? undefined)
      return send(res, 200, { quotes: pendingQuotes(root) })
    },
  },
  {
    method: 'POST',
    path: '/api/quotes/take',
    handler: async ({ res, body }) => {
      const root = selectionRoot((await body())?.root)
      return send(res, 200, { quotes: pendingQuotes(root, { take: true }) })
    },
  },
  {
    method: 'GET',
    path: '/api/quotes',
    handler: ({ res, url }) => {
      state.lastPollAt = Date.now()
      state.pollCount += 1
      const mod = url.searchParams.get('mod')
      state.pollFrom = mod || 'unknown'
      if (mod) state.lastComposerPollAt = state.lastPollAt
      return send(res, 200, { quotes: state.quotes })
    },
  },
  {
    // the mod reports what happened when it tried to deliver a quote
    method: 'POST',
    path: '/api/mod-report',
    handler: async ({ res, body }) => {
      recordReport(await body())
      return send(res, 200, { ok: true })
    },
  },
  {
    method: 'GET',
    path: '/api/mod-report',
    handler: ({ res }) =>
      send(res, 200, {
        reports: state.modReports,
        lastPollAt: state.lastPollAt,
        pollCount: state.pollCount,
        pollFrom: state.pollFrom,
      }),
  },
  {
    method: 'POST',
    path: '/api/quotes/ack',
    handler: async ({ res, body }) => {
      const b = await body()
      const ids = new Set(Array.isArray(b.ids) ? b.ids : [])
      ackQuotes(ids)
      broadcast({ type: 'quote-delivered', ids: [...ids] })
      return send(res, 200, { remaining: state.quotes.length })
    },
  },
  {
    method: 'GET',
    path: '/api/asset',
    handler: async ({ res, url }) => {
      const base = resolvePath(url.searchParams.get('base'))
      const src = decodeURIComponent(String(url.searchParams.get('src') || '').split(/[?#]/)[0])
      const requested = path.resolve(path.dirname(base), src)
      if (!IMG[path.extname(requested).toLowerCase()]) throw httpError(400, 'not an image')
      const abs = await fsp.realpath(requested).catch(() => null)
      if (!abs) throw httpError(404, 'image not found')
      const ext = path.extname(abs).toLowerCase()
      if (!IMG[ext]) throw httpError(400, 'not an image')
      const buf = await fsp.readFile(abs).catch(() => null)
      if (!buf) throw httpError(404, 'image not found')
      if (ext === '.svg') res.setHeader('content-disposition', 'inline')
      return send(res, 200, buf, { 'content-type': IMG[ext], 'cache-control': 'max-age=60' })
    },
  },
  { method: '*', path: '/api/noop', handler: ({ res }) => send(res, 204, '') },
  {
    method: 'POST',
    path: '/api/locate',
    handler: async ({ res, body }) => {
      const b = await body()
      const abs = resolvePath(b.path)
      const text = typeof b.text === 'string' ? b.text.trim() : ''
      const selector = typeof b.selector === 'string' && b.selector.trim().length <= 500 ? b.selector.trim() : ''
      if (!text && !b.lines && !selector) throw httpError(400, 'text, lines or selector required')
      if (b.lines != null) {
        const m = String(b.lines).match(/^(\d+)(?:-(\d+))?$/)
        const first = Number(m?.[1])
        const last = Number(m?.[2] ?? m?.[1])
        if (!m || first < 1 || last < first) throw httpError(400, 'lines must look like 12 or 12-14 (from 1, ascending)')
      }
      const isFile = await fsp.stat(abs).then((s) => s.isFile()).catch(() => false)
      if (!isFile) throw httpError(404, `not found: ${rel(abs)}`)
      if (state.current !== abs) {
        state.current = abs
        touchRecent(abs)
        broadcast({ type: 'open', path: abs, rel: rel(abs) })
      }
      // Sent together with the open above: an editor switching files may miss a locate
      // that comes in a later request. `editors`: open editor pages it reached.
      const editors = broadcast({ type: 'locate', path: abs, text: String(b.text || ''), lines: b.lines, selector: selector || undefined })
      return send(res, 200, { ok: true, path: abs, rel: rel(abs), editors })
    },
  },
]

// First route whose path and method match; a handler returning a promise is
// awaited by app.mjs.
export function matchRoute(method, pathname) {
  const route = routes.find((r) => r.path === pathname && (r.method === '*' || r.method === method))
  if (!route) return null
  return async (req, res, url) => {
    let parsed = null
    const body = async () => (parsed ??= await readBody(req))
    return route.handler({ req, res, url, body })
  }
}
