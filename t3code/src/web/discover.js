// Resilient, chunk-name-agnostic discovery of T3 Code renderer internals
// (draftStore, rightPanelStore, projectsAtoms).
// Prioritizes known chunk prefixes, then falls back to scanning already-loaded
// `/assets/*.js` modules sorted by size so Vite/Rolldown chunk renames across
// T3 Code releases (0.1.14, 0.1.15, ...) keep working automatically.

const PRIORITY_PREFIXES = [
  'diffRendering-',
  'collapsible-',
  'button-',
  'issuePresentation-',
]

const SKIP_SCAN_PREFIXES = [
  'lazy-',
  'rolldown-runtime-',
  'preload-helper-',
  'chunkReloadGuard-',
  'ElectronManagedAuthShell-',
]

const WORKER_ASSET_RE = /(?:^|[./_-])worker[-.]|Worker[-.]/i

export function isRendererModuleCandidate(pathname) {
  if (typeof pathname !== 'string' || !pathname) return false
  const base = pathname.split('/').pop() || ''
  if (!base.endsWith('.js')) return false
  if (SKIP_SCAN_PREFIXES.some((p) => base.startsWith(p))) return false
  if (WORKER_ASSET_RE.test(base)) return false
  return true
}

const LEGACY_KNOWN = {
  stores: [
    '/assets/diffRendering-DymrpUg7.js',
    '/assets/collapsible-DDFZ63O2.js',
    '/assets/button-Dbe1jNP_.js',
    '/assets/issuePresentation-B5GmOMfm.js',
  ],
}

function normalizeAssetPath(raw) {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const baseHref = typeof location !== 'undefined' && location?.href ? location.href : 'http://localhost/'
    const baseUrl = new URL(baseHref)
    const u = new URL(raw, baseUrl)
    if (u.protocol !== baseUrl.protocol || u.host !== baseUrl.host) return null
    if (!u.pathname.includes('/assets/') || !u.pathname.endsWith('.js')) return null
    return u.pathname
  } catch {
    return null
  }
}

export function collectAssetUrls(prefix = '') {
  const sizes = new Map() // pathname -> best known byte size
  const record = (raw, size = 0) => {
    const pathname = normalizeAssetPath(raw)
    if (!pathname) return
    const base = pathname.split('/').pop() || ''
    if (prefix && !base.startsWith(prefix)) return
    const prev = sizes.get(pathname) ?? -1
    if (size > prev) sizes.set(pathname, size)
  }

  if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
    for (const entry of performance.getEntriesByType('resource')) {
      // Skip non-renderer fetches (e.g. Web Worker script loads have initiatorType "other"/"worker")
      if (entry?.initiatorType && entry.initiatorType !== 'script' && entry.initiatorType !== 'link') continue
      const size = Number(entry?.decodedBodySize || entry?.transferSize || 0)
      record(entry?.name, size)
    }
  }
  if (typeof document !== 'undefined') {
    for (const el of document.querySelectorAll('link[rel="modulepreload"][href], script[src]')) {
      record(el.getAttribute('href') || el.getAttribute('src'), 0)
    }
  }

  return [...sizes.entries()]
    .sort((a, b) => {
      const baseA = a[0].split('/').pop() || ''
      const baseB = b[0].split('/').pop() || ''
      const priA = PRIORITY_PREFIXES.findIndex((p) => baseA.startsWith(p))
      const priB = PRIORITY_PREFIXES.findIndex((p) => baseB.startsWith(p))
      const rankA = priA >= 0 ? priA : 999
      const rankB = priB >= 0 ? priB : 999
      if (rankA !== rankB) return rankA - rankB
      return b[1] - a[1]
    })
    .map(([pathname]) => pathname)
}

function findExport(mod, fastKeys, predicate) {
  if (!mod || typeof mod !== 'object') return null
  for (const fastKey of fastKeys) {
    if (fastKey && Object.hasOwn(mod, fastKey)) {
      try {
        if (predicate(mod[fastKey])) return mod[fastKey]
      } catch {}
    }
  }
  for (const key of Object.keys(mod)) {
    if (fastKeys.includes(key)) continue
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
let cachedComplete = false
let inFlightPromise = null
let pendingRefresh = false

export function resetDiscoveryCache() {
  cachedPromise = null
  cachedComplete = false
  inFlightPromise = null
  pendingRefresh = false
}

export function discoverT3Internals({ importModule, useCache } = {}) {
  const loader = importModule || ((url) => import(/* @vite-ignore */ url))
  const cacheable = useCache ?? !importModule
  if (cacheable) {
    if (cachedPromise && cachedComplete) return cachedPromise
    if (inFlightPromise) {
      pendingRefresh = true
      return inFlightPromise
    }
  }

  const run = (async () => {
    const probed = new Set()
    let draftStore = null
    let rightPanelStore = null
    let projectsAtoms = null
    let draftUrl = null
    let rightPanelUrl = null

    const inspectModule = (url, mod) => {
      if (!mod || typeof mod !== 'object') return
      if (!draftStore) {
        const found = findExport(mod, ['No', 'z'], isDraftStore)
        if (found) {
          draftStore = found
          draftUrl = url
        }
      }
      if (!rightPanelStore) {
        const found = findExport(mod, ['yb', 'Kp'], isRightPanelStore)
        if (found) {
          rightPanelStore = found
          rightPanelUrl = url
        }
      }
      if (!projectsAtoms) {
        const found = findExport(mod, ['Nv', 'nf'], isProjectsCollection)
        if (found) projectsAtoms = found
      }
    }

    const scanPass = async () => {
      const loaded = collectAssetUrls('').filter(isRendererModuleCandidate)
      const candidates = [...new Set([...loaded, ...LEGACY_KNOWN.stores])].filter((u) => !probed.has(u))
      const BATCH = 4
      for (let i = 0; i < candidates.length; i += BATCH) {
        if (draftStore && rightPanelStore && projectsAtoms) break
        const slice = candidates.slice(i, i + BATCH)
        for (const u of slice) probed.add(u)
        const mods = await Promise.all(
          slice.map(async (url) => {
            try {
              return { url, mod: await loader(url) }
            } catch {
              return { url, mod: null }
            }
          }),
        )
        for (const { url, mod } of mods) {
          inspectModule(url, mod)
        }
      }
    }

    await scanPass()
    let extraPasses = 0
    while (extraPasses < 2 && !(draftStore && rightPanelStore && projectsAtoms)) {
      const wantRetry = pendingRefresh
      pendingRefresh = false
      const hasNew = collectAssetUrls('').some((u) => isRendererModuleCandidate(u) && !probed.has(u))
      if (!wantRetry && !hasNew) break
      extraPasses += 1
      await scanPass()
    }
    pendingRefresh = false

    const complete = !!(draftStore && rightPanelStore && projectsAtoms)
    if (cacheable) {
      if (inFlightPromise === run) inFlightPromise = null
      if (complete) {
        cachedComplete = true
        cachedPromise = run
      } else if (cachedPromise === run) {
        cachedPromise = null
      }
    }

    return {
      draftStore,
      rightPanelStore,
      projectsAtoms,
      diagnostics: {
        buttonUrl: draftUrl,
        issuePresentationUrl: rightPanelUrl,
        hasDraftStore: !!draftStore,
        hasRightPanelStore: !!rightPanelStore,
        hasProjectsAtoms: !!projectsAtoms,
      },
    }
  })()

  if (cacheable) inFlightPromise = run
  return run
}
