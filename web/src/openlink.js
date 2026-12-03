// The cookie that lets this page in stays in this browser. "Open in Chrome" on
// the chat app's pane hands the address bar to another browser, so the address
// carries a one-time ticket that browser can trade for a cookie of its own.
// Tickets are short-lived, so a fresh one replaces it while the page is open.
import { api, auth } from './api.js'

const EVERY_MS = 2 * 60_000
let last = 0

async function refresh() {
  if (auth.lost || document.hidden || Date.now() - last < EVERY_MS / 2) return
  last = Date.now()
  const { ticket } = await api.send('POST', '/api/open-link', {}).catch(() => ({}))
  if (!ticket) return
  const u = new URL(location.href)
  u.searchParams.set('t', ticket)
  history.replaceState(history.state, '', u)
}

export function keepOpenLink() {
  void refresh()
  setInterval(refresh, EVERY_MS)
  document.addEventListener('visibilitychange', refresh)
  addEventListener('focus', refresh)
}
