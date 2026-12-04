// In-memory state of one bridge process. Nothing here touches the network;
// routes, watchers and the relay all mutate this module.
import path from 'node:path'

import { COMPOSER_POLL_TTL, QUOTE_LIMIT, QUOTE_TTL, ROOT, SELF_WRITE_TTL } from './config.mjs'
import { holdsRoot } from './workspace.mjs'

export const state = {
  root: ROOT,
  current: null, // absolute path of the file the editor shows
  recent: [], // absolute paths, newest first
  quotes: [], // pending selection quotes for the mod
  quoteSeq: 0,
  selfWrites: new Map(), // absPath -> {hash, at}: the bridge's latest write
  lastHash: new Map(), // absPath -> hash last seen by any client
  previewArmUntil: 0, // one-time window for the Desktop Preview pane to receive the cookie
  lang: null, // 'en' | 'zh' when the person picked the editor's language; the mod follows it
  modReports: [],
  lastPollAt: null,
  lastComposerPollAt: null,
  pollCount: 0,
  pollFrom: null,
}

export const sseClients = new Set() // {res, path|null}

export const getRoot = () => state.root
export const setRoot = (dir) => {
  state.root = dir
}

// Relative to the workspace root; absolute when outside it.
export function rel(abs) {
  const r = path.relative(state.root, abs)
  return r.startsWith('..') ? abs : r
}

export function touchRecent(abs) {
  state.recent = [abs, ...state.recent.filter((p) => p !== abs)].slice(0, 20)
}

// Only the latest write of ours is an echo. Disk content equal to an older save (the
// agent restoring it, an undo) is someone else's change and must reach the editor.
export function rememberSelfWrite(abs, hash) {
  state.selfWrites.set(abs, { hash, at: Date.now() })
}

export function forgetSelfWrites(abs) {
  state.selfWrites.delete(abs)
}

export function isSelfWrite(abs, hash) {
  const w = state.selfWrites.get(abs)
  return !!w && w.hash === hash && Date.now() - w.at < SELF_WRITE_TTL
}

// Serialize bridge writes per path so two PUTs cannot interleave check and swap.
const pathLocks = new Map() // absPath -> tail promise
export function withPathLock(abs, fn) {
  const prev = pathLocks.get(abs) || Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.catch(() => {})
  pathLocks.set(abs, tail)
  tail.then(() => pathLocks.get(abs) === tail && pathLocks.delete(abs))
  return run
}

const quoteHistory = new Map() // ref -> { quote, pending }
// A reference is never given to a second passage, even after its quote left the
// history: a pasted old reference must come back as "not found", not as some other
// text at the same lines. Per label, the count handed out so far; when the table is
// full it is dropped and every later reference is numbered above all earlier ones.
const refCounts = new Map() // label -> highest number issued
const REF_LABELS_LIMIT = 5000
let refFloor = 0
let refHighest = 0

function nextRef(base) {
  if (!refCounts.has(base) && refCounts.size >= REF_LABELS_LIMIT) {
    refCounts.clear()
    refFloor = refHighest
  }
  const n = Math.max(refCounts.get(base) ?? 0, refFloor) + 1
  refCounts.set(base, n)
  refHighest = Math.max(refHighest, n)
  return n === 1 ? `‹${base}›` : `‹${base} #${n}›`
}

// The mod has not picked up this many insert-mode quotes: a further one is refused,
// so none that was accepted is dropped unseen.
export const composerQueueFull = () => state.quotes.length >= QUOTE_LIMIT

function pruneQuoteHistory(now = Date.now()) {
  for (const [ref, { quote }] of quoteHistory) {
    if (now - quote.at >= QUOTE_TTL) quoteHistory.delete(ref)
  }
}

// `waiting: false`: the quote went out already (to a T3 thread), so no agent may take
// it as a pending selection; it stays findable by its reference.
export function enqueueQuote(quote, { waiting = true } = {}) {
  const now = Date.now()
  pruneQuoteHistory(now)
  const base = quote.lines ? `${quote.source}:${quote.lines}` : quote.source
  const ref = nextRef(base)
  const q = { id: ++state.quoteSeq, at: now, ...quote, root: getRoot(), ref }
  quoteHistory.set(ref, { quote: q, pending: waiting })
  if (quoteHistory.size > QUOTE_LIMIT) quoteHistory.delete(quoteHistory.keys().next().value)
  if (q.mode !== 'clipboard') state.quotes = [...state.quotes, q]
  return q
}

export function quoteByRef(ref, root) {
  pruneQuoteHistory()
  const entry = quoteHistory.get(ref)
  if (entry && holdsRoot(root, entry.quote.root)) return entry.quote
}

export function pendingQuotes(root, { take = false } = {}) {
  pruneQuoteHistory()
  const quotes = []
  for (const entry of quoteHistory.values()) {
    if (!entry.pending || !holdsRoot(root, entry.quote.root)) continue
    quotes.push(entry.quote)
    if (take) entry.pending = false
  }
  return quotes
}

export function ackQuotes(ids) {
  state.quotes = state.quotes.filter((q) => !ids.has(q.id))
  for (const entry of quoteHistory.values()) {
    if (ids.has(entry.quote.id) && entry.quote.mode !== 'clipboard') entry.pending = false
  }
}

export const composerActive = () =>
  state.lastComposerPollAt !== null && Date.now() - state.lastComposerPollAt < COMPOSER_POLL_TTL

export function recordReport(body) {
  state.modReports = [...state.modReports, { at: Date.now(), ...body }].slice(-20)
}
