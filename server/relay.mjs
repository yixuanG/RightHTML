// Keep-alive relay.
// When Desktop Preview starts the `md-editor` launch config while the mod already
// owns 4527, Preview assigns a free process.env.PORT (e.g. 4528). This serves the
// editor there with its own strict session cookie and forwards authenticated
// /api + SSE traffic to the real bridge on 4527.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import http from 'node:http'

import { HOST, PORT, PREVIEW_ARM_MS, tokenFile } from './config.mjs'
import { httpError } from './errors.mjs'
import { readRawBody, send, serveStatic } from './http.mjs'
import { BRIDGE_ENV_PREFIX, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER, bridgeCookie } from './product.mjs'
import { getRoot } from './store.mjs'

export function startRelay(relayPort) {
  const relayCookie = bridgeCookie(relayPort)
  const relayToken = crypto.randomBytes(24).toString('base64url')
  const makeCookie = () => `${relayCookie}=${relayToken}; Path=/; HttpOnly; SameSite=Strict`
  let armUntil = Date.now() + PREVIEW_ARM_MS
  let bridgeTok = ''
  const loadBridgeTok = async () => {
    bridgeTok = (await fsp.readFile(tokenFile(), 'utf8').catch(() => '')).trim()
    return bridgeTok
  }
  const relayAuthed = (req) => {
    const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${relayCookie}=([^;]+)`))
    const a = Buffer.from(m ? m[1] : '')
    const b = Buffer.from(relayToken)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }
  const forward = async (req, res) => {
    const body = req.method === 'GET' || req.method === 'HEAD' ? Buffer.alloc(0) : await readRawBody(req)
    const once = (tok) =>
      new Promise((resolve, reject) => {
        const headers = { host: `${HOST}:${PORT}`, [BRIDGE_TOKEN_HEADER]: tok }
        if (req.headers['content-type']) headers['content-type'] = req.headers['content-type']
        if (req.headers[BRIDGE_WRITE_HEADER]) headers[BRIDGE_WRITE_HEADER] = req.headers[BRIDGE_WRITE_HEADER]
        if (body.length) headers['content-length'] = String(body.length)
        const up = http.request({ host: HOST, port: PORT, method: req.method, path: req.url, headers }, (upRes) =>
          resolve({ up, upRes }),
        )
        up.on('error', reject)
        up.end(body)
      })
    let { up, upRes } = await once(bridgeTok || (await loadBridgeTok()))
    if (upRes.statusCode === 401) {
      upRes.resume()
      ;({ up, upRes } = await once(await loadBridgeTok()))
    }
    const outHeaders = { ...upRes.headers }
    delete outHeaders['set-cookie']
    res.writeHead(upRes.statusCode || 502, outHeaders)
    upRes.pipe(res)
    req.on('close', () => up.destroy())
  }
  const relay = http.createServer((req, res) => {
    ;(async () => {
      const url = new URL(req.url, `http://${HOST}:${relayPort}`)
      const p = url.pathname
      const isApi = p.startsWith('/api/')
      const mutating = isApi && req.method !== 'GET' && req.method !== 'HEAD'
      const host = (req.headers.host || '').toLowerCase()
      if (host !== `127.0.0.1:${relayPort}` && host !== `localhost:${relayPort}`) throw httpError(403, 'bad host')
      if (mutating && req.headers[BRIDGE_WRITE_HEADER] !== '1') throw httpError(403, `missing ${BRIDGE_WRITE_HEADER} header`)
      if (!isApi) {
        const site = req.headers['sec-fetch-site']
        if (
          p === '/' &&
          !relayAuthed(req) &&
          armUntil > Date.now() &&
          req.headers['sec-fetch-dest'] === 'document' &&
          (site === 'none' || site === 'same-origin')
        ) {
          armUntil = 0
          return serveStatic(req, res, p, { 'set-cookie': makeCookie() })
        }
        return serveStatic(req, res, p)
      }
      if (p === '/api/preview-claim' && req.method === 'GET') {
        if (relayAuthed(req)) return send(res, 204, '')
        if (armUntil > Date.now() && req.headers['sec-fetch-site'] === 'same-origin') {
          armUntil = 0
          return send(res, 204, '', { 'set-cookie': makeCookie() })
        }
        throw httpError(401, 'session token required')
      }
      if (!relayAuthed(req)) throw httpError(401, 'session token required')
      await forward(req, res)
    })().catch((e) => {
      if (!res.headersSent) send(res, e.status || 502, { error: e.message })
      else res.end()
    })
  })
  relay.listen(relayPort, HOST, async () => {
    const tok = await loadBridgeTok()
    if (tok) {
      await fetch(`http://${HOST}:${PORT}/api/root`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', [BRIDGE_WRITE_HEADER]: '1', [BRIDGE_TOKEN_HEADER]: tok },
        body: JSON.stringify({ root: getRoot() }),
      }).catch(() => {})
    }
    console.log(`${BRIDGE_ENV_PREFIX}_RELAY http://${HOST}:${relayPort} -> http://${HOST}:${PORT} root=${getRoot()}`)
  })
  return relay
}
