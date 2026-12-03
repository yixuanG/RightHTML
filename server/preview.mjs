// The preview origin: a second, read-only listener that serves the HTML being
// edited (instrumented with data-rh-loc and the editor runtime) and the files it
// references. It sets no cookie and answers no API, so a page script, which runs
// here inside a sandboxed iframe with an opaque origin, has nothing to steal.
//
//   http://127.0.0.1:<preview port>/<capability>/f/<absolute path>
//
// The capability is random per run. Files are served only from the workspace root
// and from the folders of HTML files the editor opened.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { instrument } from '../html-core/index.mjs'
import { DOC_EXT, HOST, MAX_BYTES, PORT, PREVIEW_PORT } from './config.mjs'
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

// Same-machine pages only may frame the preview (the editor, or a Preview relay).
const FRAME_ANCESTORS = "frame-ancestors http://127.0.0.1:* http://localhost:*"

const within = (dir, file) => {
  const r = path.relative(dir, file)
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r))
}

export function allowDir(dir) {
  preview.dirs.add(path.resolve(dir))
}

export function previewUrl(abs) {
  if (!preview.port) return null
  allowDir(path.dirname(abs))
  const encoded = abs.split(path.sep).map(encodeURIComponent).join('/')
  return `http://${HOST}:${preview.port}/${preview.cap}/f${encoded.startsWith('/') ? '' : '/'}${encoded}`
}

export const runtimeTag = () => `<script src="/${preview.cap}/__rh/runtime.js" data-rh-runtime></script>`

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
  if (!type) return reply(res, 415, 'type not served')
  if (st.size > 64 * 1024 * 1024) return reply(res, 413, 'too large')
  if (DOC_EXT.has(ext) && st.size <= MAX_BYTES) {
    const source = await fsp.readFile(real, 'utf8')
    let html
    try {
      html = instrument(source, { inject: runtimeTag() })
    } catch {
      html = runtimeTag() + source
    }
    return reply(res, 200, html, {
      'content-type': type,
      'content-security-policy': FRAME_ANCESTORS,
    })
  }
  const buf = await fsp.readFile(real)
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
