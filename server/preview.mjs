// The preview origin: a second, read-only listener that serves the HTML being
// edited (instrumented with data-rh-loc and the editor runtime) and the files it
// references. It sets no cookie and answers no API, so a page script, which runs
// here inside a sandboxed iframe with an opaque origin, has nothing to steal.
//
//   http://127.0.0.1:<preview port>/<capability>/f/<absolute path>
//
// The capability is random per run. Files are served only from the workspace root
// and from the folders of HTML files the editor opened.
//
// Root-relative URLs ("/app.js", <base href="/slides/">) would drop the
// capability, so HTML and CSS are served with them rebased: "/x" becomes
// /<capability>/f/<site root>/x, where the site root is the workspace root, or
// for a file outside it, the folder of the HTML file it was opened from.
//
// Only the document the editor itself loads (its iframe URL carries ?__rh=…)
// gets the runtime. A page nested in it (an iframe) or one the preview was
// navigated to (a link followed in interact mode) is served without: it cannot
// talk to the editor, so nothing in it is selected or edited by location.
//
// With ?__rhns=1 the page is served with its scripts blocked: a per-response
// nonce in the CSP that only the runtime tag carries, and no meta refresh. The
// editor asks for this for pages that run no code of their own (it reads that
// from its own copy of the text) and when the person blocks a page's scripts.
//
// The editor reads the file through /api/file and the preview reads it again
// from disk: a write in between would give the page other locations than the
// editor's text. The runtime tag names the revision actually served
// (data-rh-rev, the /api/file hash of the bytes instrumented), the runtime
// reports it, and the editor re-reads the file when it is not the one it holds.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { instrument, rebaseCss } from '../html-core/index.mjs'
import { DOC_EXT, HOST, MAX_BYTES, PORT, PREVIEW_PORT } from './config.mjs'
import { readFile } from './files.mjs'
import { getRoot } from './store.mjs'

const RUNTIME = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../preview-runtime/runtime.js')

export const preview = {
  cap: crypto.randomBytes(18).toString('base64url'),
  port: 0,
  dirs: new Set(), // folders of opened HTML files
  server: null,
}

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

// Same-machine pages only may frame the editor's document (the editor, or a
// Preview relay). A page nested in it has the sandboxed, opaque-origin preview as
// an ancestor, which no source matches, so nested pages go without (they carry
// no runtime, and their URL still needs the capability).
const FRAME_ANCESTORS = "frame-ancestors http://127.0.0.1:* http://localhost:*"
// Every served page: scripts, styles, images, fonts, media and frames load from
// this machine, inline, data:, blob: and any https: host (CDNs), and eval works,
// so pages run as written. Not allowed: plain http: from other hosts, and form
// submission anywhere. CSP cannot stop navigation (navigate-to was dropped from
// the spec); the editor's frame-src keeps this frame on this machine, popups
// (allow-popups) can still go anywhere. Scripts can still send data to any https:
// host: this policy is no exfiltration barrier.
const LOCAL = 'http://127.0.0.1:* http://localhost:*'
const PAGE_CSP = [
  `default-src 'self' ${LOCAL} https: data: blob: 'unsafe-inline' 'unsafe-eval'`,
  `connect-src 'self' ${LOCAL} ws://127.0.0.1:* ws://localhost:* https: wss: data: blob:`,
  "form-action 'none'",
].join('; ')
// Scripts blocked (the editor asks for this with ?__rhns=1, for a page that runs
// no code of its own, or when the person blocks a page's scripts): only the
// runtime tag carries this response's nonce, so nothing else in the page runs,
// no event handler, javascript: URL or plugin either. The runtime then is the
// only code in the page's realm, and no page script can post its messages.
const noScriptCsp = (nonce) =>
  [nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'", "script-src-attr 'none'", "object-src 'none'"].join('; ')
// The value of __rh: the editor's random id for this load, echoed on the runtime
// tag (data-rh-load) and in every runtime message, so a document the preview
// was sent to without it cannot pass for the one the editor loaded.
export const TOP_MARK = '__rh'
export const NOSCRIPT_MARK = '__rhns'
const LOAD_ID = /^[A-Za-z0-9_-]{1,64}$/
// the revision the URL was made for (the hash /api/file returned); informational,
// and it makes each revision's URL distinct
export const REV_MARK = '__rhrev'

const within = (dir, file) => {
  const r = path.relative(dir, file)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

export function allowDir(dir) {
  preview.dirs.add(path.resolve(dir))
}

// An absolute path as URL path segments. Also escapes the characters that would end
// an attribute value or an unquoted CSS url(): the root is spliced into both.
const urlPath = (abs) => {
  const encoded = abs
    .split(path.sep)
    .map((p) => encodeURIComponent(p).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')
  return encoded.startsWith('/') ? encoded : `/${encoded}`
}

export function previewUrl(abs, rev) {
  if (!preview.port) return null
  allowDir(path.dirname(abs))
  const url = `http://${HOST}:${preview.port}/${preview.cap}/f${urlPath(abs)}`
  return rev ? `${url}?${REV_MARK}=${encodeURIComponent(rev)}` : url
}

// What "/" means for a served file: the workspace root when the file is in it,
// else the deepest opened folder holding it. A path prefix, without a trailing slash.
export async function previewRoot(real) {
  const root = getRoot()
  const realRoot = root && (await fsp.realpath(root).catch(() => null))
  let site = realRoot && within(realRoot, real) ? realRoot : null
  if (!site) {
    for (const d of preview.dirs) {
      const rd = await fsp.realpath(d).catch(() => null)
      if (rd && within(rd, real) && (!site || rd.length > site.length)) site = rd
    }
  }
  site ??= path.dirname(real)
  const p = urlPath(site)
  return `/${preview.cap}/f${p === '/' ? '' : p}`
}

const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
const attr = (name, v) => (v ? ` ${name}="${escapeAttr(v)}"` : '')
export const runtimeTag = (root = '', rev = '', { load = '', nonce = '' } = {}) =>
  `<script src="/${preview.cap}/__rh/runtime.js"${attr('nonce', nonce)} data-rh-runtime${attr('data-rh-root', root)}${attr('data-rh-rev', rev)}${attr('data-rh-load', load)}${nonce ? ' data-rh-noscript' : ''}></script>`

function reply(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    // the sandboxed page has an opaque origin: its fonts and module scripts are
    // CORS requests. Everything here is readable only with the capability anyway.
    'access-control-allow-origin': '*',
    'cross-origin-resource-policy': 'cross-origin',
    'referrer-policy': 'no-referrer',
    ...headers,
  })
  res.end(body)
}

async function allowedFile(abs) {
  const real = await fsp.realpath(abs).catch(() => null)
  if (!real) return null
  const roots = [getRoot(), ...preview.dirs]
  for (const r of roots) {
    const rr = await fsp.realpath(r).catch(() => r)
    if (within(rr, real)) return real
  }
  return null
}

export async function handlePreview(req, res) {
  const host = (req.headers.host || '').toLowerCase()
  if (host !== `127.0.0.1:${preview.port}` && host !== `localhost:${preview.port}`) return reply(res, 403, 'bad host')
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(res, 405, 'read only')
  const url = new URL(req.url, `http://${HOST}`)
  const parts = url.pathname.split('/')
  // ['', cap, kind, ...rest]
  if (parts[1] !== preview.cap) return reply(res, 404, 'not found')
  if (parts[2] === '__rh' && parts[3] === 'runtime.js') {
    const js = await fsp.readFile(RUNTIME).catch(() => null)
    if (!js) return reply(res, 503, 'runtime missing')
    return reply(res, 200, js, { 'content-type': MIME['.js'] })
  }
  if (parts[2] !== 'f') return reply(res, 404, 'not found')
  let abs
  try {
    abs = path.resolve('/' + parts.slice(3).map(decodeURIComponent).join('/'))
  } catch {
    return reply(res, 400, 'bad path')
  }
  const real = await allowedFile(abs)
  if (!real) return reply(res, 404, 'not found')
  const st = await fsp.stat(real).catch(() => null)
  if (!st?.isFile()) return reply(res, 404, 'not found')
  const ext = path.extname(real).toLowerCase()
  const type = MIME[ext]
  const top = url.searchParams.has(TOP_MARK)
  const htmlFile = DOC_EXT.has(ext)
  // An editor navigation must use the instrumented response and its CSP, even
  // if the file changed after /api/file read it.
  if (top && !htmlFile) return reply(res, 415, 'not an HTML document')
  if (top && st.size > MAX_BYTES) return reply(res, 413, 'too large')
  if (!type) return reply(res, 415, 'type not served')
  if (st.size > 64 * 1024 * 1024) return reply(res, 413, 'too large')
  if (htmlFile && st.size <= MAX_BYTES) {
    // read and hashed exactly as /api/file does, so the revisions compare
    const info = await readFile(real).catch((e) => e)
    if (info instanceof Error) return reply(res, info.status === 413 ? 413 : 404, info.status === 413 ? 'too large' : 'not found')
    const source = info.content
    const root = await previewRoot(real)
    const noScripts = url.searchParams.get(NOSCRIPT_MARK) === '1'
    const nonce = noScripts && top ? crypto.randomBytes(18).toString('base64url') : ''
    const load = url.searchParams.get(TOP_MARK)
    const inject = top ? runtimeTag(root, info.hash, { load: LOAD_ID.test(load) ? load : '', nonce }) : ''
    let html
    try {
      html = instrument(source, { inject, root, noRefresh: noScripts })
    } catch {
      // nothing carries a location then, so nothing in the page can be edited
      html = inject + source
    }
    const csp = [PAGE_CSP, noScripts && noScriptCsp(nonce), top && FRAME_ANCESTORS].filter(Boolean).join('; ')
    return reply(res, 200, html, { 'content-type': type, 'content-security-policy': csp })
  }
  let buf = await fsp.readFile(real)
  if (ext === '.css' && st.size <= MAX_BYTES) {
    // only UTF-8 text is rewritten; anything else is served as it is
    let css = null
    try {
      css = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    } catch {}
    if (css != null) {
      const rebased = rebaseCss(css, await previewRoot(real))
      if (rebased !== css) buf = Buffer.from(rebased)
    }
  }
  return reply(res, 200, req.method === 'HEAD' ? '' : buf, { 'content-type': type })
}

export function startPreview() {
  const server = http.createServer((req, res) => {
    handlePreview(req, res).catch(() => {
      if (!res.headersSent) reply(res, 500, 'preview error')
      else res.end()
    })
  })
  preview.server = server
  return new Promise((resolve) => {
    let fallback = false
    server.on('error', (e) => {
      // the preferred port is taken (another bridge's preview, or anything else):
      // any free port works, the editor learns it from /api/file
      if (e.code === 'EADDRINUSE' && !fallback) {
        fallback = true
        server.listen(0, HOST)
        return
      }
      console.error(`preview listener failed: ${e.message}`)
      resolve(null)
    })
    server.on('listening', () => {
      preview.port = server.address().port
      resolve(preview.port)
    })
    server.listen(PREVIEW_PORT === PORT ? 0 : PREVIEW_PORT, HOST)
  })
}
