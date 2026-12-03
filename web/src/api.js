// The session token rides in an HttpOnly cookie set by the /?t=<token> link the
// righthtml pane opens; same-origin fetch and EventSource send it on their own.
// The Desktop Preview pane has no cookie of its own, so the first 401 retries
// through the one-time /api/preview-claim handshake.
import { t } from './i18n.js'
const H = { 'content-type': 'application/json', 'x-righthtml': '1' }
export const auth = { lost: false }

let claimTried = false
let claiming = null
function claimPreviewCookie() {
  if (claimTried) return Promise.resolve(false)
  claiming ??= (async () => {
    for (const wait of [0, 180]) {
      if (wait) await new Promise((r) => setTimeout(r, wait))
      const res = await fetch('/api/preview-claim').catch(() => null)
      if (res?.ok) return true
    }
    claimTried = true
    return false
  })().finally(() => {
    claiming = null
  })
  return claiming
}

function onUnauthorized() {
  if (auth.lost) return
  auth.lost = true
  const b = document.getElementById('banner')
  if (b) {
    b.hidden = false
    b.className = 'warn'
    b.textContent =
      t('auth.page')
  }
}

async function call(path, init) {
  let r = await fetch(path, init)
  if (r.status === 401 && (await claimPreviewCookie())) r = await fetch(path, init)
  const j = await r.json().catch(() => ({}))
  if (r.status === 401) onUnauthorized()
  if (!r.ok)
    throw Object.assign(
      new Error(r.status === 401 ? t('auth.short') : j.error || r.statusText),
      { status: r.status, body: j },
    )
  return j
}

export const api = {
  get: (path) => call(path),
  send: (method, path, body) => call(path, { method, headers: H, body: JSON.stringify(body) }),
}
