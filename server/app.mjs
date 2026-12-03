// Request entry point: static files, the token handshake, then the API.
import { HOST, PORT } from './config.mjs'
import { authed, consumeOpenTicket, sessionCookie, tokenOk } from './auth.mjs'
import { httpError } from './errors.mjs'
import { guard, send, serveStatic } from './http.mjs'
import { matchRoute } from './routes.mjs'
import { state } from './store.mjs'

export async function handle(req, res) {
  const url = new URL(req.url, `http://${HOST}:${PORT}`)
  const p = url.pathname
  // Asset error responses get the same headers as successful ones.
  if (p === '/api/asset') {
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox")
    res.setHeader('x-content-type-options', 'nosniff')
  }
  const isApi = p.startsWith('/api/')
  const mutating = isApi && req.method !== 'GET' && req.method !== 'HEAD'
  guard(req, mutating, isApi)

  if (!isApi) {
    // /?t=<token>: trade the link's token for a cookie, then drop it from the address bar
    const t = url.searchParams.get('t')
    if (t !== null) {
      // A page that is already in keeps its cookie: its address bar carries a
      // ticket for other browsers (see web/src/openlink.js), spent or not.
      if (!authed(req) && !tokenOk(t) && !(p === '/' && req.method === 'GET' && consumeOpenTicket(t))) {
        // plain text, before any page script: the browser's language picks it
        const zh = /^zh\b/i.test(req.headers['accept-language'] || '')
        return send(res, 401, zh ? '编辑器链接已失效。请从对话应用里重新打开编辑器。' : 'Editor link expired. Open the editor again from your agent.')
      }
      url.searchParams.delete('t')
      return send(res, 302, '', {
        location: url.pathname + url.search,
        'set-cookie': sessionCookie(),
      })
    }
    // The Desktop Preview pane opens `/` in a fresh browser context with no cookie.
    // An armed window (POST /api/preview-arm) lets that one document in.
    const site = req.headers['sec-fetch-site']
    if (
      p === '/' &&
      !authed(req) &&
      state.previewArmUntil > Date.now() &&
      req.headers['sec-fetch-dest'] === 'document' &&
      (site === 'none' || site === 'same-origin')
    ) {
      state.previewArmUntil = 0
      return serveStatic(req, res, p, { 'set-cookie': sessionCookie() })
    }
    return serveStatic(req, res, p)
  }

  if (p === '/api/preview-claim' && req.method === 'GET') {
    if (authed(req)) return send(res, 204, '')
    if (state.previewArmUntil > Date.now() && req.headers['sec-fetch-site'] === 'same-origin') {
      state.previewArmUntil = 0
      return send(res, 204, '', { 'set-cookie': sessionCookie() })
    }
    throw httpError(401, 'session token required')
  }
  if (!authed(req)) throw httpError(401, 'session token required')

  const route = matchRoute(req.method, p)
  if (route) return route(req, res, url)
  throw httpError(404, 'no such route')
}
