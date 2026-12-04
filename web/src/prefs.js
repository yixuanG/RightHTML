// Viewer preferences: light/dark, color scheme, text size, page width and
// interface language. They live in this browser only (localStorage 'mir-prefs'
// = {theme, lang, scheme, size, width}), and every read and write survives a
// blocked or empty storage. index.html applies theme, scheme, size and width
// before first paint with the same rules, so the page never flashes the wrong
// look. Keep the two in step.
const KEY = 'mir-prefs'
const LEGACY_KEY = 'eic-prefs'
const HARNESS_KEY = 'mir-harness'
const THEMES = ['system', 'light', 'dark']
const LANGS = ['system', 'zh', 'en']
export const SCHEMES = ['auto', 'neutral', 'claude', 'codex']

function load() {
  let p = {}
  try {
    let saved = localStorage.getItem(KEY)
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy !== null) {
      if (saved === null) {
        saved = legacy
        localStorage.setItem(KEY, saved)
      }
      localStorage.removeItem(LEGACY_KEY)
    }
    p = JSON.parse(saved || '{}') || {}
  } catch {}
  return {
    size: ['small', 'large'].includes(p.size) ? p.size : 'medium',
    width: ['wide', 'full'].includes(p.width) ? p.width : 'standard',
    theme: THEMES.includes(p.theme) ? p.theme : 'system',
    lang: LANGS.includes(p.lang) ? p.lang : 'system',
    scheme: SCHEMES.includes(p.scheme) ? p.scheme : 'auto',
  }
}

export const prefs = load()

export function savePrefs(next) {
  Object.assign(prefs, next)
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {}
}

// The host app that opened the editor, from ?harness=… on the page URL. It is
// kept for this tab in sessionStorage, so in-page navigation that drops the
// query keeps the same look.
function harness() {
  let h = ''
  try {
    h = new URLSearchParams(location.search).get('harness') || ''
    if (h) sessionStorage.setItem(HARNESS_KEY, h)
    else h = sessionStorage.getItem(HARNESS_KEY) || ''
  } catch {}
  return h.toLowerCase()
}

// The T3 Code thread whose preview browser holds this page, from ?thread=… (kept
// for the tab like the harness). Quotes made here go to that thread.
const THREAD_KEY = 'rh-thread'
// An address that came from a launch (it carries the login ticket or the host) says
// which thread it is for, or that it is for none; only an address without them (an
// in-page change that dropped the query) keeps the thread the tab had.
export function t3Thread() {
  let id = ''
  try {
    const q = new URLSearchParams(location.search)
    if (q.has('t') || q.has('harness') || q.has('thread')) {
      id = q.get('thread') || ''
      if (id) sessionStorage.setItem(THREAD_KEY, id)
      else sessionStorage.removeItem(THREAD_KEY)
    } else id = sessionStorage.getItem(THREAD_KEY) || ''
  } catch {}
  return /^[A-Za-z0-9][A-Za-z0-9:._%~-]{0,511}$/.test(id) ? id : ''
}

// Whether quotes may go to Claude Code's prompt box through the mod: only for a page
// Claude Code opened (or an old link that names no host). A page another app opened
// copies the reference instead, so a Claude Code session elsewhere never takes it.
t3Thread()

export function usesComposer() {
  const h = harness()
  return !t3Thread() && (!h || h.startsWith('claude'))
}

// 'auto' follows the host: Claude and Codex get their own palette, any other
// host (or none) gets neutral.
export function resolveScheme(scheme = prefs.scheme) {
  if (scheme !== 'auto') return scheme
  const h = harness()
  return h.startsWith('claude') ? 'claude' : h.startsWith('codex') ? 'codex' : 'neutral'
}

const systemDark = matchMedia('(prefers-color-scheme: dark)')

// The look in effect, written to <html data-theme="light|dark" data-scheme="…">.
// A change to either is announced as the window event 'mir-theme', so parts that
// paint their own colors (code blocks, Mermaid diagrams) can redraw.
export function applyTheme() {
  const root = document.documentElement
  const theme = prefs.theme === 'system' ? (systemDark.matches ? 'dark' : 'light') : prefs.theme
  const scheme = resolveScheme()
  const changed = root.dataset.theme !== theme || root.dataset.scheme !== scheme
  root.dataset.theme = theme
  root.dataset.scheme = scheme
  if (changed) dispatchEvent(new CustomEvent('mir-theme', { detail: theme }))
  return theme
}

export function applyReadingPrefs() {
  document.documentElement.dataset.size = prefs.size
  document.documentElement.dataset.width = prefs.width
}

export const isDark = () => document.documentElement.dataset.theme === 'dark'

systemDark.addEventListener('change', () => prefs.theme === 'system' && applyTheme())
applyTheme()
applyReadingPrefs()
