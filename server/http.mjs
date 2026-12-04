// HTTP plumbing shared by every route: responses, JSON bodies, the Host/CSRF
// guard, and static files from web/dist.
import fsp from 'node:fs/promises'
import path from 'node:path'

import { DIST, MAX_BYTES, PORT } from './config.mjs'
import { httpError } from './errors.mjs'
import { BRIDGE_WRITE_HEADER } from './product.mjs'

export function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body)
  res.writeHead(status, {
    'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  })
  res.end(isJson ? JSON.stringify(body) : body)
}

// A file at the size limit must still fit once it is a JSON string: escaping can
// triple it (quotes, newlines, \u escapes of control characters are rarer).
const MAX_BODY = MAX_BYTES * 3 + 64 * 1024

async function collect(req) {
  const chunks = []
  let size = 0
  for await (const c of req) {
    size += c.length
    if (size > MAX_BODY) throw httpError(413, 'body too large')
    chunks.push(c)
  }
  return Buffer.concat(chunks)
}

export async function readBody(req) {
  const text = (await collect(req)).toString('utf8')
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    throw httpError(400, 'invalid json')
  }
}

export const readRawBody = collect

// Guard against DNS rebinding and cross-site requests: the Host must be ours, and
// state-changing calls must carry a custom header (forces a CORS preflight we never answer).
export function guard(req, mutating, isApi = mutating, port = PORT) {
  const host = (req.headers.host || '').toLowerCase()
  if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw httpError(403, 'bad host')
  // A sandboxed preview page has the opaque origin "null"; nothing cross-site may call in.
  if (isApi && (req.headers.origin === 'null' || req.headers['sec-fetch-site'] === 'cross-site')) throw httpError(403, 'cross-site request')
  if (mutating && req.headers[BRIDGE_WRITE_HEADER] !== '1') throw httpError(403, `missing ${BRIDGE_WRITE_HEADER} header`)
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
}

// The editor frames the preview, which is on this machine. A page in the preview
// that navigates itself elsewhere (a followed link, location.href) is stopped by
// this: CSP has no navigate-to, but a parent's frame-src applies to every
// navigation of its frames.
const EDITOR_CSP = 'frame-src http://127.0.0.1:* http://localhost:*'

export async function serveStatic(req, res, pathname, extraHeaders = {}) {
  let file = path.join(DIST, decodeURIComponent(pathname))
  const relative = path.relative(DIST, file)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return send(res, 403, 'forbidden')
  try {
    const st = await fsp.stat(file)
    if (st.isDirectory()) file = path.join(file, 'index.html')
  } catch {
    file = path.join(DIST, 'index.html')
  }
  try {
    const buf = await fsp.readFile(file)
    const ext = path.extname(file)
    send(res, 200, buf, { 'content-type': MIME[ext] || 'application/octet-stream', ...(ext === '.html' ? { 'content-security-policy': EDITOR_CSP } : {}), ...extraHeaders })
  } catch {
    send(res, 503, 'editor not built: run `npm run build`')
  }
}
