// Resilient discovery of T3 Code renderer internals (stores & atoms).
// Tries known 0.1.14 chunk paths first, then falls back to scanning loaded
// scripts / modulepreload links / performance resource entries by prefix and
// matching exports by structural shape so minor hash shifts degrade safely.

const KNOWN = {
  button: '/assets/button-Dbe1jNP_.js',
  issuePresentation: '/assets/issuePresentation-B5GmOMfm.js',
}

function collectAssetUrls(prefix) {
  const found = new Set()
  const add = (raw) => {
    if (typeof raw !== 'string') return
    try {
      const u = new URL(raw, location.href)
      const base = u.pathname.split('/').pop() || ''
      if (base.startsWith(prefix) && base.endsWith('.js')) found.add(u.pathname)
    } catch {}
  }
  if (typeof document !== 'undefined') {
    for (const el of document.querySelectorAll('link[rel="modulepreload"][href], script[src]')) {
      add(el.getAttribute('href') || el.getAttribute('src'))
    }
  }
  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    for (const entry of performance.getEntriesByType('resource')) add(entry?.name)
  }
  return [...found]
}

async function importFirst(urls) {
  for (const url of urls) {
    if (!url) continue
    try {
      const mod = await import(/* @vite-ignore */ url)
      if (mod) return { url, mod }
    } catch {}
  }
  return null
}

function findExport(mod, fastKey, predicate) {
  if (!mod || typeof mod !== 'object') return null
  if (fastKey && Object.hasOwn(mod, fastKey)) {
    try {
      if (predicate(mod[fastKey])) return mod[fastKey]
    } catch {}
  }
  for (const key of Object.keys(mod)) {
    if (key === fastKey) continue
    try {
      const v = mod[key]
      if (predicate(v)) return v
    } catch {}
  }
  return null
}

export function isDraftStore(v) {
  if (typeof v?.getState !== 'function' || typeof v?.subscribe !== 'function') return false
  const s = v.getState()
  return (
    !!s &&
    typeof s.addReviewComment === 'function' &&
    typeof s.removeReviewComment === 'function' &&
    typeof s.setPrompt === 'function' &&
    typeof s.getComposerDraft === 'function'
  )
}

export function isRightPanelStore(v) {
  if (typeof v?.getState !== 'function' || typeof v?.subscribe !== 'function') return false
  const s = v.getState()
  return (
    !!s &&
    typeof s.openFile === 'function' &&
    typeof s.openBrowser === 'function' &&
    typeof s.byThreadKey === 'object' &&
    s.byThreadKey !== null
  )
}

export function isProjectsCollection(v) {
  return (
    !!v &&
    typeof v === 'object' &&
    typeof v.projectAtom === 'function' &&
    typeof v.projectsAtom === 'object'
  )
}

let cachedPromise = null

export function resetDiscoveryCache() {
  cachedPromise = null
}

export function discoverT3Internals() {
  cachedPromise ??= (async () => {
    const buttonUrls = [...new Set([KNOWN.button, ...collectAssetUrls('button-')])]
    const issueUrls = [...new Set([KNOWN.issuePresentation, ...collectAssetUrls('issuePresentation-')])]

    const [btnRes, issRes] = await Promise.all([importFirst(buttonUrls), importFirst(issueUrls)])

    const draftStore = findExport(btnRes?.mod, 'z', isDraftStore)
    const rightPanelStore = findExport(issRes?.mod, 'Kp', isRightPanelStore)
    const projectsAtoms = findExport(issRes?.mod, 'nf', isProjectsCollection)

    return {
      draftStore,
      rightPanelStore,
      projectsAtoms,
      diagnostics: {
        buttonUrl: btnRes?.url ?? null,
        issuePresentationUrl: issRes?.url ?? null,
        hasDraftStore: !!draftStore,
        hasRightPanelStore: !!rightPanelStore,
        hasProjectsAtoms: !!projectsAtoms,
      },
    }
  })()
  return cachedPromise
}
