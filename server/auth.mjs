// Session token.
// Every /api call must prove it came from this machine's user: the mod reads the
// token from a 0600 file and sends it as a header; the browser gets it once through
// the /?t=<token> link and keeps it as an HttpOnly, SameSite=Strict cookie.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

import { COOKIE, OPEN_TICKET_MS, TOKEN as ENV_TOKEN, tokenFile } from './config.mjs'
import { BRIDGE_TOKEN_HEADER } from './product.mjs'

export const TOKEN = ENV_TOKEN || crypto.randomBytes(24).toString('base64url')

function tokenOk(given) {
  const a = Buffer.from(String(given || ''))
  const b = Buffer.from(TOKEN)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function cookieToken(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`))
  return m ? m[1] : ''
}

export const authed = (req) => tokenOk(req.headers[BRIDGE_TOKEN_HEADER]) || tokenOk(cookieToken(req))
export { tokenOk }
export const sessionCookie = () => `${COOKIE}=${TOKEN}; Path=/; HttpOnly; SameSite=Strict`

const openTickets = new Map()

export function issueOpenTicket() {
  const now = Date.now()
  for (const [ticket, expires] of openTickets) {
    if (expires <= now) openTickets.delete(ticket)
  }
  if (openTickets.size >= 50) openTickets.delete(openTickets.keys().next().value)
  const ticket = crypto.randomBytes(24).toString('base64url')
  openTickets.set(ticket, now + OPEN_TICKET_MS)
  return ticket
}

export function consumeOpenTicket(ticket) {
  const expires = openTickets.get(ticket)
  openTickets.delete(ticket)
  return expires > Date.now()
}

export async function writeTokenFile() {
  const file = tokenFile()
  await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(tmp, `${TOKEN}\n`, { mode: 0o600 })
  await fsp.rename(tmp, file)
}
