// RightHTML background service for T3 Code Extensions (entries.server).
// Runs inside T3 Code's own Node backend over t3x's private RPC socket —
// no standalone daemon, no fixed port 4527/4529, no auth token files.
//
// File read/write/watch/list go through t3x.handle over rpc.sock.
// Live HTML preview uses an on-demand, ephemeral, read-only loopback HTTP
// listener (127.0.0.1:0) that starts only when an HTML file is actively open
// and shuts down automatically once all leases expire / release or on dispose.
// Each site root gets its own cryptographic capability so a scripted page in
// Project A can never read files in Project B.
//
// All mutable state is created per activate(t3x) instance so disable ->
// re-enable on the same ESM instance starts completely clean.
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import { instrument, rebaseCss } from '../../../html-core/index.mjs'
import { readRuntime } from '../../../preview-runtime/bundle.mjs'

/* global __RIGHTHTML_RUNTIME_JS__ */
const EMBEDDED_RUNTIME = typeof __RIGHTHTML_RUNTIME_JS__ === 'string' ? __RIGHTHTML_RUNTIME_JS__ : null

const HTML_EXT = new Set(['.html', '.htm'])
const MAX_FILE_BYTES = 8 * 1024 * 1024
const MAX_ASSET_BYTES = 64 * 1024 * 1024
const INLINE_READ_MAX_BYTES = 2_400_000 // safely below t3x 4 MB JSON response cap
const INLINE_EVENT_MAX_BYTES = 2_000_000
const MAX_CHUNK_CHARS = 1_500_000
const SELF_WRITE_TTL_MS = 15_000
const WATCH_DEBOUNCE_MS = 250
const EVENT_BUFFER_MAX = 256
const MAX_POLL_MS = 35_000 // strictly below t3x 50 s RPC timeout
const MIN_POLL_MS = 200
const MAX_WAITERS = 16
const MAX_UPLOADS = 8
const MAX_READ_BUFFERS = 4
const SESSION_TTL_MS = 60_000
const DEFAULT_LEASE_TTL_MS = 90_000
const DEFAULT_IDLE_CLOSE_MS = 30_000
const INSTRUMENT_CACHE_MAX = 32
const LIST_MAX_DEPTH = 5
const LIST_MAX_FILES = 800
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'target', '.next', '.turbo', '.cache'])

const TOP_MARK = '__rh'
const NOSCRIPT_MARK = '__rhns'
const REV_MARK = '__rhrev'
const LOAD_ID = /^[A-Za-z0-9_-]{1,64}$/

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
}

const FRAME_ANCESTORS = 'frame-ancestors t3code: t3code-dev: http://127.0.0.1:* http://localhost:*'
const LOCAL = 'http://127.0.0.1:* http://localhost:*'
const PAGE_CSP = [
  `default-src 'self' ${LOCAL} https: data: blob: 'unsafe-inline' 'unsafe-eval'`,
  `connect-src 'self' ${LOCAL} ws://127.0.0.1:* ws://localhost:* https: wss: data: blob:`,
  "form-action 'none'",
].join('; ')

const noScriptCsp = (nonce) =>
  [nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'", "script-src-attr 'none'", "object-src 'none'"].join('; ')

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export function hashOf(text) {
  return crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16)
}

function makeError(message, code) {
  const err = new Error(message)
  if (code) err.code = code
  return err
}

function expandHome(p) {
  return p.replace(/^~(?=$|\/)/, process.env.HOME || os.homedir() || '~')
}

function relTo(root, abs) {
  if (!root) return abs
  const r = path.relative(root, abs)
  return !r || r.startsWith('..') || path.isAbsolute(r) ? abs : r
}

function resolveRoot(root) {
  if (typeof root !== 'string' || !root.trim()) throw makeError('root required', 'EINVAL')
  const expanded = expandHome(root.trim())
  if (!path.isAbsolute(expanded)) throw makeError('root must be absolute', 'EINVAL')
  return path.resolve(expanded)
}

function holdsRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function resolveRealRoot(root) {
  if (!root) return ''
  return fsp.realpath(root).catch(() => path.resolve(root))
}

function resolveHtmlPath(root, filePath) {
  if (typeof filePath !== 'string' || !filePath.trim()) throw makeError('path required', 'EINVAL')
  const expanded = expandHome(filePath.trim())
  const abs = path.isAbsolute(expanded)
    ? path.resolve(expanded)
    : path.resolve(resolveRoot(root), expanded)
  if (!HTML_EXT.has(path.extname(abs).toLowerCase())) {
    throw makeError('only HTML files (.html, .htm)', 'EINVAL')
  }
  return abs
}

async function realpathForWrite(abs) {
  try {
    return await fsp.realpath(abs)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    const parent = path.dirname(abs)
    if (parent === abs) throw e
    const target = path.join(await realpathForWrite(parent), path.basename(abs))
    const entry = await fsp.lstat(target).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (entry?.isSymbolicLink()) throw makeError('unresolved file symlink', 'EINVAL')
    return target
  }
}

async function resolveFileTarget(abs, allowMissing = false) {
  const target = await (allowMissing ? realpathForWrite(abs) : fsp.realpath(abs))
  const ext = path.extname(target).toLowerCase()
  if (!HTML_EXT.has(ext)) {
    throw makeError('invalid HTML file target', 'EINVAL')
  }
  return target
}

async function readDiskFile(realPath) {
  const st = await fsp.stat(realPath)
  if (!st.isFile()) throw makeError(`not a file: ${realPath}`, 'EINVAL')
  if (st.size > MAX_FILE_BYTES) throw makeError('file too large (max 8 MB)', 'EFBIG')
  const bytes = await fsp.readFile(realPath)
  let content
  let readOnly = null
  try {
    content = strictUtf8.decode(bytes)
  } catch {
    content = bytes.toString('utf8')
    readOnly = 'encoding'
  }
  return { content, hash: hashOf(content), mtimeMs: st.mtimeMs, size: bytes.length, ...(readOnly ? { readOnly } : {}) }
}

const escapeHtml = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;')
const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const attr = (name, v) => (v ? ` ${name}="${escapeAttr(v)}"` : '')

const newPage = (name) =>
  `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${escapeHtml(name)}</title>\n</head>\n<body>\n<h1>${escapeHtml(name)}</h1>\n<p>Start writing here.</p>\n</body>\n</html>\n`

const urlPath = (abs) => {
  const encoded = abs
    .split(path.sep)
    .map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')
  return encoded.startsWith('/') ? encoded : `/${encoded}`
}

const runtimeTag = (cap, root = '', rev = '', { load = '', nonce = '' } = {}) =>
  `<script src="/${cap}/__rh/runtime.js"${attr('nonce', nonce)} data-rh-runtime${attr('data-rh-root', root)}${attr('data-rh-rev', rev)}${attr('data-rh-load', load)}${nonce ? ' data-rh-noscript' : ''}></script>`

async function listHtmlFiles(rootDir) {
  const out = []
  async function walk(dir, depth) {
    if (depth > LIST_MAX_DEPTH || out.length >= LIST_MAX_FILES) return
    let entries
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const e of entries) {
      if (out.length >= LIST_MAX_FILES) return
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        await walk(full, depth + 1)
      } else if ((e.isFile() || e.isSymbolicLink()) && HTML_EXT.has(path.extname(e.name).toLowerCase())) {
        out.push({ path: full, rel: relTo(rootDir, full), name: e.name })
      }
    }
  }
  await walk(rootDir, 0)
  return out
}

export function createServerCore({
  version = '0.2.1',
  lang = () => 'en',
  log = () => {},
  runtimeCode = EMBEDDED_RUNTIME,
  leaseTtlMs = DEFAULT_LEASE_TTL_MS,
  idleCloseMs = DEFAULT_IDLE_CLOSE_MS,
} = {}) {
  const sessionId = crypto.randomUUID()
  let disposed = false
  let cachedRuntime = typeof runtimeCode === 'string' ? runtimeCode : null

  async function getRuntimeJs() {
    if (cachedRuntime != null) return cachedRuntime
    // Fallback only when running unbundled source in Node tests
    cachedRuntime = await readRuntime(new URL('../../../preview-runtime/', import.meta.url))
    return cachedRuntime
  }

  // Per-path async mutex for conflict-safe atomic writes + watcher reads
  const pathLocks = new Map()
  function withPathLock(abs, fn) {
    const prev = pathLocks.get(abs) || Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.catch(() => {})
    pathLocks.set(abs, tail)
    tail.then(() => {
      if (pathLocks.get(abs) === tail) pathLocks.delete(abs)
    })
    return run
  }

  // Self-write suppression: only our latest write per target path is an echo.
  const selfWrites = new Map() // realPath -> { hash, at }
  const lastHash = new Map() // openedAbs -> hash
  const rememberSelfWrite = (realPath, hash) => selfWrites.set(realPath, { hash, at: Date.now() })
  const forgetSelfWrites = (realPath) => selfWrites.delete(realPath)
  const isSelfWrite = (realPath, hash) => {
    const w = selfWrites.get(realPath)
    return !!w && w.hash === hash && Date.now() - w.at < SELF_WRITE_TTL_MS
  }

  // Event ring buffer + long-poll waiters
  let seq = 0
  const events = []
  const waiters = new Set()

  function matchesPaths(ev, pathSet) {
    if (!pathSet || pathSet.size === 0) return true
    return pathSet.has(ev.path)
  }

  function collectEvents(cursor, pathSet) {
    return events.filter((e) => e.seq > cursor && matchesPaths(e, pathSet))
  }

  function pushEvent(ev) {
    if (disposed) return
    const item = { ...ev, seq: ++seq, at: Date.now() }
    events.push(item)
    if (events.length > EVENT_BUFFER_MAX) events.splice(0, events.length - EVENT_BUFFER_MAX)
    for (const w of [...waiters]) {
      if (item.seq > w.cursor && matchesPaths(item, w.pathSet)) {
        waiters.delete(w)
        clearTimeout(w.timer)
        w.resolve({
          sessionId,
          cursor: seq,
          events: collectEvents(w.cursor, w.pathSet),
          previewActive: previewPort > 0,
          ...(w.leaseId ? { leaseValid: leases.has(w.leaseId) } : {}),
        })
      }
    }
  }

  // Directory watchers: dir -> { watcher, files: Map(watchedPath -> { timer, opened: Set(openedAbs) }) }
  const watchers = new Map()
  const watchedByOpened = new Map() // openedAbs -> Set(watchedPath)

  function watchPath(watched, opened) {
    if (disposed) return
    const dir = path.dirname(watched)
    let w = watchers.get(dir)
    if (!w) {
      const files = new Map()
      let watcher
      try {
        watcher = fs.watch(dir, (_ev, name) => {
          if (disposed || !name) return
          const entry = files.get(path.join(dir, name.toString()))
          if (!entry) return
          clearTimeout(entry.timer)
          entry.timer = setTimeout(() => {
            if (disposed) return
            for (const openedAbs of entry.opened) void onFileMaybeChanged(openedAbs)
          }, WATCH_DEBOUNCE_MS)
        })
        watcher.on('error', (err) => log('watch error', dir, err?.message || err))
      } catch {
        return
      }
      w = { watcher, files }
      watchers.set(dir, w)
    }
    let entry = w.files.get(watched)
    if (!entry) {
      entry = { timer: null, opened: new Set() }
      w.files.set(watched, entry)
    }
    entry.opened.add(opened)
    let set = watchedByOpened.get(opened)
    if (!set) watchedByOpened.set(opened, (set = new Set()))
    set.add(watched)
  }

  function watchFile(openedAbs, realPath = openedAbs) {
    for (const p of new Set([openedAbs, realPath])) watchPath(p, openedAbs)
  }

  function unwatchFile(openedAbs) {
    const set = watchedByOpened.get(openedAbs)
    if (!set) return
    watchedByOpened.delete(openedAbs)
    for (const watched of set) {
      const dir = path.dirname(watched)
      const w = watchers.get(dir)
      if (!w) continue
      const entry = w.files.get(watched)
      if (!entry) continue
      entry.opened.delete(openedAbs)
      if (entry.opened.size === 0) {
        clearTimeout(entry.timer)
        w.files.delete(watched)
      }
      if (w.files.size === 0) {
        try {
          w.watcher.close()
        } catch {}
        watchers.delete(dir)
      }
    }
  }

  async function onFileMaybeChanged(openedAbs) {
    if (disposed) return
    let target
    try {
      target = await resolveFileTarget(openedAbs)
    } catch {
      lastHash.delete(openedAbs)
      pushEvent({ type: 'file-removed', path: openedAbs })
      return
    }
    await withPathLock(target, async () => {
      if (disposed) return
      let info
      try {
        info = await readDiskFile(target)
      } catch {
        lastHash.delete(openedAbs)
        pushEvent({ type: 'file-removed', path: openedAbs })
        return
      }
      if (lastHash.get(openedAbs) === info.hash) return
      lastHash.set(openedAbs, info.hash)
      if (isSelfWrite(target, info.hash)) return
      forgetSelfWrites(target)
      const oversized = Buffer.byteLength(info.content, 'utf8') > INLINE_EVENT_MAX_BYTES
      pushEvent({
        type: 'file-changed',
        path: openedAbs,
        hash: info.hash,
        mtimeMs: info.mtimeMs,
        ...(info.readOnly ? { readOnly: info.readOnly } : {}),
        ...(oversized ? { oversized: true } : { content: info.content }),
      })
    })
  }

  // ---- On-demand ephemeral read-only preview server ----
  let previewServer = null
  let previewPort = 0
  let previewStarting = null
  let previewIdleTimer = null
  const leases = new Map() // leaseId -> { expiresAt, siteRoot }
  const siteCaps = new Map() // realSiteRoot -> cap
  const capToRoot = new Map() // cap -> realSiteRoot
  const instrumentCache = new Map() // key -> { html, marker }

  function siteCapFor(realSiteRoot) {
    let cap = siteCaps.get(realSiteRoot)
    if (!cap) {
      cap = crypto.randomBytes(18).toString('base64url')
      siteCaps.set(realSiteRoot, cap)
      capToRoot.set(cap, realSiteRoot)
    }
    return cap
  }

  function previewRootFor(cap, realSiteRoot) {
    const p = urlPath(realSiteRoot)
    return `/${cap}/f${p === '/' ? '' : p}`
  }

  function cacheGet(key) {
    const hit = instrumentCache.get(key)
    if (!hit) return null
    instrumentCache.delete(key)
    instrumentCache.set(key, hit)
    return hit
  }

  function cacheSet(key, val) {
    if (instrumentCache.has(key)) instrumentCache.delete(key)
    else if (instrumentCache.size >= INSTRUMENT_CACHE_MAX) {
      instrumentCache.delete(instrumentCache.keys().next().value)
    }
    instrumentCache.set(key, val)
  }

  function reply(res, status, body, headers = {}) {
    res.writeHead(status, {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'access-control-allow-origin': '*',
      'cross-origin-resource-policy': 'cross-origin',
      'referrer-policy': 'no-referrer',
      ...headers,
    })
    res.end(body)
  }

  async function handlePreview(req, res) {
    if (disposed || !previewPort) return reply(res, 503, 'preview stopped')
    const host = (req.headers.host || '').toLowerCase()
    if (host !== `127.0.0.1:${previewPort}` && host !== `localhost:${previewPort}`) {
      return reply(res, 403, 'bad host')
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'read only')

    const url = new URL(req.url, `http://127.0.0.1:${previewPort}`)
    const parts = url.pathname.split('/')
    // ['', cap, kind, ...rest]
    const cap = parts[1]
    const siteRoot = cap ? capToRoot.get(cap) : null
    if (!siteRoot) return reply(res, 404, 'not found')

    if (parts[2] === '__rh' && parts[3] === 'runtime.js') {
      const js = await getRuntimeJs().catch(() => null)
      if (js == null) return reply(res, 503, 'runtime missing')
      return reply(res, 200, req.method === 'HEAD' ? '' : js, { 'content-type': MIME['.js'] })
    }
    if (parts[2] !== 'f') return reply(res, 404, 'not found')

    let abs
    try {
      abs = path.resolve('/' + parts.slice(3).map(decodeURIComponent).join('/'))
    } catch {
      return reply(res, 400, 'bad path')
    }
    const real = await fsp.realpath(abs).catch(() => null)
    // Strict per-site-root containment: capability for Project A never exposes Project B
    if (!real || !holdsRoot(siteRoot, real)) return reply(res, 404, 'not found')

    const st = await fsp.stat(real).catch(() => null)
    if (!st?.isFile()) return reply(res, 404, 'not found')

    const ext = path.extname(real).toLowerCase()
    const type = MIME[ext]
    const top = url.searchParams.has(TOP_MARK)
    const htmlFile = HTML_EXT.has(ext)
    if (top && !htmlFile) return reply(res, 415, 'not an HTML document')
    if (top && st.size > MAX_FILE_BYTES) return reply(res, 413, 'too large')
    if (!type) return reply(res, 415, 'type not served')
    if (st.size > MAX_ASSET_BYTES) return reply(res, 413, 'too large')

    const pRoot = previewRootFor(cap, siteRoot)

    if (htmlFile && st.size <= MAX_FILE_BYTES) {
      const info = await readDiskFile(real).catch((e) => e)
      if (info instanceof Error) {
        return reply(res, info.code === 'EFBIG' ? 413 : 404, info.code === 'EFBIG' ? 'too large' : 'not found')
      }
      const source = info.content
      const noScripts = url.searchParams.get(NOSCRIPT_MARK) === '1'
      const nonce = noScripts && top ? crypto.randomBytes(18).toString('base64url') : ''
      const loadParam = url.searchParams.get(TOP_MARK)
      const safeLoad = loadParam && LOAD_ID.test(loadParam) ? loadParam : ''
      const inject = top ? runtimeTag(cap, pRoot, info.hash, { load: safeLoad, nonce }) : ''

      const cacheKey = `${real}\0${info.hash}\0${noScripts ? 1 : 0}\0${cap}\0${top ? 1 : 0}`
      let cached = cacheGet(cacheKey)
      if (!cached) {
        let marker = ''
        if (top) {
          do {
            marker = `<!--__RH_INJ_${crypto.randomBytes(12).toString('hex')}__-->`
          } while (source.includes(marker))
        }
        let template
        try {
          template = instrument(source, { inject: marker, root: pRoot, noRefresh: noScripts })
        } catch {
          template = marker + source
        }
        cached = { html: template, marker }
        cacheSet(cacheKey, cached)
      }
      const html = cached.marker ? cached.html.replace(cached.marker, () => inject) : cached.html
      const csp = [PAGE_CSP, noScripts && noScriptCsp(nonce), top && FRAME_ANCESTORS].filter(Boolean).join('; ')
      return reply(res, 200, req.method === 'HEAD' ? '' : html, {
        'content-type': type,
        'content-security-policy': csp,
      })
    }

    let buf = await fsp.readFile(real)
    if (ext === '.css' && st.size <= MAX_FILE_BYTES) {
      let css = null
      try {
        css = new TextDecoder('utf-8', { fatal: true }).decode(buf)
      } catch {}
      if (css != null) {
        const rebased = rebaseCss(css, pRoot)
        if (rebased !== css) buf = Buffer.from(rebased)
      }
    }
    return reply(res, 200, req.method === 'HEAD' ? '' : buf, { 'content-type': type })
  }

  function ensurePreviewServer() {
    if (disposed) return Promise.reject(makeError('extension disposed', 'ECANCELED'))
    if (previewServer && previewPort) return Promise.resolve(previewPort)
    if (previewStarting) return previewStarting
    previewStarting = new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        handlePreview(req, res).catch(() => {
          if (!res.headersSent) reply(res, 500, 'preview error')
          else res.end()
        })
      })
      server.once('error', (err) => {
        previewStarting = null
        reject(err)
      })
      server.listen(0, '127.0.0.1', () => {
        if (disposed) {
          server.close()
          server.closeAllConnections?.()
          previewStarting = null
          reject(makeError('extension disposed', 'ECANCELED'))
          return
        }
        const addr = server.address()
        previewServer = server
        previewPort = typeof addr === 'object' && addr ? addr.port : 0
        previewStarting = null
        server.unref?.()
        resolve(previewPort)
      })
    })
    return previewStarting
  }

  function stopPreviewServer() {
    if (previewIdleTimer) {
      clearTimeout(previewIdleTimer)
      previewIdleTimer = null
    }
    const srv = previewServer
    previewServer = null
    previewPort = 0
    siteCaps.clear()
    capToRoot.clear()
    instrumentCache.clear()
    if (srv) {
      try {
        srv.close()
        srv.closeAllConnections?.()
      } catch {}
    }
  }

  function scheduleIdleCloseIfNeeded() {
    if (leases.size > 0 || !previewServer || previewIdleTimer || disposed) return
    previewIdleTimer = setTimeout(() => {
      previewIdleTimer = null
      if (leases.size === 0) stopPreviewServer()
    }, idleCloseMs)
    previewIdleTimer.unref?.()
  }

  function pruneLeases() {
    const now = Date.now()
    for (const [id, lease] of leases) {
      if (lease.expiresAt <= now) leases.delete(id)
    }
    scheduleIdleCloseIfNeeded()
  }

  function renewLease(leaseId, siteRoot) {
    if (!leaseId) return false
    const existing = leases.get(leaseId)
    if (!existing && !siteRoot) return false
    leases.set(leaseId, {
      expiresAt: Date.now() + leaseTtlMs,
      siteRoot: siteRoot || existing.siteRoot,
    })
    if (previewIdleTimer) {
      clearTimeout(previewIdleTimer)
      previewIdleTimer = null
    }
    return true
  }

  const leaseSweeper = setInterval(pruneLeases, Math.max(1000, Math.min(15_000, Math.floor(leaseTtlMs / 3))))
  leaseSweeper.unref?.()

  // Chunked upload & read sessions
  const uploads = new Map()
  const readBuffers = new Map()

  function clearUpload(id) {
    const u = uploads.get(id)
    if (!u) return
    clearTimeout(u.timer)
    uploads.delete(id)
  }

  function clearReadBuffer(id) {
    const r = readBuffers.get(id)
    if (!r) return
    clearTimeout(r.timer)
    readBuffers.delete(id)
  }

  async function performWrite(requestedAbs, content, { baseHash, force = false } = {}) {
    if (typeof content !== 'string') throw makeError('content required', 'EINVAL')
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      throw makeError('file too large (max 8 MB)', 'EFBIG')
    }
    const target = await resolveFileTarget(requestedAbs, true)
    const out = await withPathLock(target, async () => {
      const newHash = hashOf(content)
      const readDisk = () => readDiskFile(target).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
      const conflictOf = (disk) => {
        if (force || !baseHash) return null
        if (!disk && baseHash === 'missing') return null // written again on purpose
        if (!disk) return { conflict: true, missing: true, diskContent: '', diskHash: null }
        if (disk.hash !== baseHash) {
          const oversized = Buffer.byteLength(disk.content, 'utf8') > INLINE_EVENT_MAX_BYTES
          return {
            conflict: true,
            diskHash: disk.hash,
            ...(oversized ? { oversized: true } : { diskContent: disk.content }),
          }
        }
        return null
      }
      const disk = await readDisk()
      if (disk?.readOnly) return { ok: false, readOnly: disk.readOnly, error: 'not utf-8' }
      if (disk && disk.hash === newHash) return { ok: true, hash: newHash, unchanged: true }
      const c1 = conflictOf(disk)
      if (c1) return { ok: false, ...c1 }
      if (disk) await fsp.access(target, fsp.constants.W_OK) // the swap below would get past a read-only file

      const tmp = `${target}.righthtml-${process.pid}-${crypto.randomUUID()}.tmp`
      const mode = await fsp.stat(target).then((st) => st.mode & 0o7777, () => null)
      await fsp.writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: mode ?? 0o666 })
      try {
        if (mode !== null) await fsp.chmod(tmp, mode)
        const again = await readDisk()
        const c2 = again?.readOnly
          ? {
              conflict: true,
              diskHash: again.hash,
              ...(Buffer.byteLength(again.content, 'utf8') > INLINE_EVENT_MAX_BYTES ? { oversized: true } : { diskContent: again.content }),
            }
          : conflictOf(again)
        if (c2) {
          await fsp.rm(tmp, { force: true })
          return { ok: false, ...c2 }
        }
        rememberSelfWrite(target, newHash)
        await fsp.rename(tmp, target)
      } catch (e) {
        await fsp.rm(tmp, { force: true })
        throw e
      }
      return { ok: true, hash: newHash }
    })

    if (out.ok && !out.unchanged) {
      lastHash.set(requestedAbs, out.hash)
      if (watchedByOpened.has(requestedAbs)) watchFile(requestedAbs, target)
    }
    return out
  }

  // ---- RPC handlers ----
  const handlers = {
    ping() {
      pruneLeases()
      return {
        ok: true,
        sessionId,
        version,
        lang: lang(),
        watchedCount: watchedByOpened.size,
        previewActive: previewPort > 0,
        previewPort,
        activeLeases: leases.size,
      }
    },

    async listFiles(data) {
      const root = resolveRoot(data?.root)
      const st = await fsp.stat(root).catch(() => null)
      if (!st?.isDirectory()) throw makeError(`not a directory: ${root}`, 'ENOTDIR')
      const files = await listHtmlFiles(root)
      return { root, files }
    },

    async readFile(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveHtmlPath(root, data?.path)
      let real
      try {
        real = await resolveFileTarget(abs, false)
      } catch (e) {
        if (e.code === 'ENOENT') throw makeError(`not found: ${abs}`, 'ENOENT')
        throw e
      }
      const info = await withPathLock(real, async () => {
        const file = await readDiskFile(real)
        if (selfWrites.get(real)?.hash !== file.hash) forgetSelfWrites(real)
        lastHash.set(abs, file.hash)
        return file
      })
      watchFile(abs, real)
      const base = {
        path: abs,
        rel: relTo(root, abs),
        name: path.basename(abs),
        hash: info.hash,
        mtimeMs: info.mtimeMs,
        size: info.size,
        ...(info.readOnly ? { readOnly: info.readOnly } : {}),
      }
      if (Buffer.byteLength(info.content, 'utf8') <= INLINE_READ_MAX_BYTES) {
        return { ...base, content: info.content }
      }
      if (readBuffers.size >= MAX_READ_BUFFERS) {
        clearReadBuffer(readBuffers.keys().next().value)
      }
      const readId = crypto.randomUUID()
      const timer = setTimeout(() => clearReadBuffer(readId), SESSION_TTL_MS)
      timer.unref?.()
      readBuffers.set(readId, { content: info.content, timer })
      return { ...base, chunked: true, readId, totalChars: info.content.length }
    },

    readChunk(data) {
      const id = data?.readId
      const entry = typeof id === 'string' ? readBuffers.get(id) : null
      if (!entry) throw makeError('read session expired', 'ENOENT')
      const offset = Math.max(0, Math.floor(Number(data?.offset) || 0))
      const length = Math.min(MAX_CHUNK_CHARS, Math.max(1, Math.floor(Number(data?.length) || 500_000)))
      const chunk = entry.content.slice(offset, offset + length)
      const done = offset + chunk.length >= entry.content.length
      if (done) clearReadBuffer(id)
      return { chunk, offset, done }
    },

    async writeFile(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveHtmlPath(root, data?.path)
      return performWrite(abs, data?.content, { baseHash: data?.baseHash, force: !!data?.force })
    },

    writeBegin(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveHtmlPath(root, data?.path)
      const totalChunks = Math.floor(Number(data?.totalChunks))
      if (!Number.isSafeInteger(totalChunks) || totalChunks < 1 || totalChunks > 256) {
        throw makeError('invalid totalChunks (1..256)', 'EINVAL')
      }
      if (uploads.size >= MAX_UPLOADS) throw makeError('too many concurrent uploads', 'EBUSY')
      const uploadId = crypto.randomUUID()
      const timer = setTimeout(() => clearUpload(uploadId), SESSION_TTL_MS)
      timer.unref?.()
      uploads.set(uploadId, {
        path: abs,
        baseHash: data?.baseHash,
        force: !!data?.force,
        totalChunks,
        chunks: new Array(totalChunks),
        received: 0,
        bytes: 0,
        timer,
      })
      return { uploadId }
    },

    writeChunk(data) {
      const u = typeof data?.uploadId === 'string' ? uploads.get(data.uploadId) : null
      if (!u) throw makeError('upload session expired', 'ENOENT')
      const idx = Math.floor(Number(data?.index))
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= u.totalChunks) {
        throw makeError('invalid chunk index', 'EINVAL')
      }
      if (typeof data?.data !== 'string') throw makeError('chunk data required', 'EINVAL')
      const prevBytes = u.chunks[idx] !== undefined ? Buffer.byteLength(u.chunks[idx], 'utf8') : 0
      const nextBytes = u.bytes - prevBytes + Buffer.byteLength(data.data, 'utf8')
      if (nextBytes > MAX_FILE_BYTES) {
        clearUpload(data.uploadId)
        throw makeError('file too large (max 8 MB)', 'EFBIG')
      }
      if (u.chunks[idx] === undefined) u.received += 1
      u.chunks[idx] = data.data
      u.bytes = nextBytes
      return { ok: true, received: u.received }
    },

    async writeCommit(data) {
      const id = data?.uploadId
      const u = typeof id === 'string' ? uploads.get(id) : null
      if (!u) throw makeError('upload session expired', 'ENOENT')
      clearUpload(id)
      if (u.received !== u.totalChunks) {
        throw makeError(`incomplete upload: ${u.received}/${u.totalChunks} chunks`, 'EINVAL')
      }
      return performWrite(u.path, u.chunks.join(''), { baseHash: u.baseHash, force: u.force })
    },

    async createFile(data) {
      const root = resolveRoot(data?.root)
      const realRoot = await resolveRealRoot(root)
      const abs = resolveHtmlPath(root, data?.path)
      if (!holdsRoot(root, abs)) {
        throw makeError('cannot create file outside workspace root', 'EACCES')
      }
      const existing = await fsp.stat(abs).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
      if (existing) {
        if (!existing.isFile()) throw makeError(`not a file: ${abs}`, 'EINVAL')
        const existingReal = await fsp.realpath(abs).catch(() => null)
        if (!existingReal || !holdsRoot(realRoot, existingReal)) {
          throw makeError('cannot create file outside workspace root', 'EACCES')
        }
        return { path: abs, rel: relTo(root, abs), name: path.basename(abs), created: false }
      }
      const target = await resolveFileTarget(abs, true)
      if (!holdsRoot(realRoot, target)) {
        throw makeError('cannot create file outside workspace root', 'EACCES')
      }
      await fsp.mkdir(path.dirname(target), { recursive: true })
      const starter = newPage(path.basename(abs).replace(/\.html?$/i, '') || 'Untitled')
      let created = true
      try {
        await fsp.writeFile(target, starter, { encoding: 'utf8', flag: 'wx' })
      } catch (e) {
        if (e.code !== 'EEXIST') throw e
        const appeared = await fsp.stat(target).catch(() => null)
        if (!appeared?.isFile()) throw makeError(`path is not a file: ${target}`, 'EEXIST')
        created = false
      }
      return { path: abs, rel: relTo(root, abs), name: path.basename(abs), created }
    },

    async previewAcquire(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveHtmlPath(root, data?.path)
      const real = await resolveFileTarget(abs, false)
      const realRoot = root ? await resolveRealRoot(root) : ''
      const siteRoot = realRoot && holdsRoot(realRoot, real) ? realRoot : path.dirname(real)
      const port = await ensurePreviewServer()
      const cap = siteCapFor(siteRoot)
      const leaseId = typeof data?.leaseId === 'string' && data.leaseId ? data.leaseId : crypto.randomUUID()
      renewLease(leaseId, siteRoot)
      const pRoot = previewRootFor(cap, siteRoot)
      const url = `http://127.0.0.1:${port}/${cap}/f${urlPath(real)}`
      return {
        previewUrl: url,
        previewRoot: pRoot,
        leaseId,
        port,
        sessionId,
      }
    },

    previewKeepAlive(data) {
      const ok = typeof data?.leaseId === 'string' && renewLease(data.leaseId)
      return { ok, previewActive: previewPort > 0, previewPort }
    },

    previewRelease(data) {
      if (typeof data?.leaseId === 'string') leases.delete(data.leaseId)
      pruneLeases()
      return { ok: true, activeLeases: leases.size }
    },

    async watch(data) {
      const root = data?.root ? resolveRoot(data.root) : ''
      const abs = resolveHtmlPath(root, data?.path)
      const real = await resolveFileTarget(abs, false)
      watchFile(abs, real)
      return { ok: true, path: abs }
    },

    unwatch(data) {
      if (typeof data?.path === 'string' && data.path) unwatchFile(path.resolve(expandHome(data.path)))
      return { ok: true }
    },

    pollEvents(data) {
      const leaseId = typeof data?.leaseId === 'string' && data.leaseId ? data.leaseId : ''
      const makeReply = (evs, extra = {}) => ({
        sessionId,
        cursor: seq,
        events: evs,
        previewActive: previewPort > 0,
        ...(leaseId ? { leaseValid: leases.has(leaseId) } : {}),
        ...extra,
      })
      if (disposed) return makeReply([], { closing: true })
      const leaseOk = leaseId ? renewLease(leaseId) : true
      const cursor = Math.max(0, Math.floor(Number(data?.cursor) || 0))
      const rawPaths = Array.isArray(data?.paths) ? data.paths.filter((p) => typeof p === 'string' && p) : []
      const pathSet = rawPaths.length ? new Set(rawPaths) : null
      const timeoutMs = Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, Math.floor(Number(data?.timeoutMs) || 25_000)))

      if (cursor > seq) return makeReply([])

      const ready = collectEvents(cursor, pathSet)
      if (ready.length > 0) return makeReply(ready)

      // Wake client immediately if its preview lease expired or preview server closed while idle/asleep
      if (leaseId && (!leaseOk || previewPort === 0)) return makeReply([])

      return new Promise((resolve) => {
        if (waiters.size >= MAX_WAITERS) {
          const oldest = waiters.values().next().value
          waiters.delete(oldest)
          clearTimeout(oldest.timer)
          oldest.resolve({
            sessionId,
            cursor: seq,
            events: [],
            previewActive: previewPort > 0,
            ...(oldest.leaseId ? { leaseValid: leases.has(oldest.leaseId) } : {}),
          })
        }
        const entry = {
          cursor,
          pathSet,
          leaseId,
          resolve,
          timer: setTimeout(() => {
            waiters.delete(entry)
            resolve(makeReply([]))
          }, timeoutMs),
        }
        entry.timer.unref?.()
        waiters.add(entry)
      })
    },
  }

  function dispose() {
    if (disposed) return
    disposed = true
    clearInterval(leaseSweeper)
    leases.clear()
    stopPreviewServer()
    for (const w of waiters) {
      clearTimeout(w.timer)
      w.resolve({ sessionId, cursor: seq, events: [], closing: true })
    }
    waiters.clear()
    for (const w of watchers.values()) {
      for (const entry of w.files.values()) clearTimeout(entry.timer)
      try {
        w.watcher.close()
      } catch {}
    }
    watchers.clear()
    watchedByOpened.clear()
    for (const id of [...uploads.keys()]) clearUpload(id)
    for (const id of [...readBuffers.keys()]) clearReadBuffer(id)
  }

  return { sessionId, handlers, dispose }
}

export function activate(t3x) {
  const core = createServerCore({
    version: t3x.version,
    lang: () => t3x.lang(),
    log: (...args) => t3x.log(...args),
  })
  for (const [name, fn] of Object.entries(core.handlers)) {
    t3x.handle(name, fn)
  }
  t3x.log('RightHTML background service ready', { version: t3x.version, sessionId: core.sessionId })
  return () => {
    core.dispose()
    t3x.log('RightHTML background service stopped')
  }
}
