// Chat <-> Editor 1:1 bridges for RightHTML:
// 1. Capture clicks on .html/.htm links in replies to preserve full line ranges
//    (:12-14 / #L12-L14) since T3's openFile() only carries a single revealLine.
// 2. Inject crisp "Open in RightHTML" / "Locate edit" buttons on completed
//    file_change tool rows for HTML files (coexists with RightMD buttons on mixed rows).
// 3. Watch threadState turnItems so newly completed file_change items on the active
//    HTML file automatically flash the edited element, and react to legacy html_open /
//    html_locate dynamic_tool calls if invoked by an agent.

const EDITABLE_RE = /\.html?$/i
const TRUNCATED_SUFFIX_RE = /\r?\n…\s*output truncated for transport\s*$/

export function cleanTransportText(str) {
  if (typeof str !== 'string') return ''
  return str.replace(TRUNCATED_SUFFIX_RE, '')
}

export function parseLinkRange(hrefOrText) {
  const s = String(hrefOrText || '').trim()
  if (!s) return null
  const mHash = /#L(\d+)(?:-L?(\d+))?/i.exec(s)
  if (mHash && mHash[2]) return `${mHash[1]}-${mHash[2]}`
  const mColon = /\.html?:(\d+)(?::\d+)?-(\d+)(?::\d+)?/i.exec(s)
  if (mColon) return `${mColon[1]}-${mColon[2]}`
  return null
}

// Parses a reply link href (including file:// URLs and percent-encoded paths) into
// { pathHint, lines } or null if it is not an HTML multi-line range link.
export function extractLinkTarget(hrefOrText) {
  const raw = String(hrefOrText || '').trim()
  if (!raw) return null
  const lines = parseLinkRange(raw)
  if (!lines) return null

  const noScheme = raw.replace(/^file:\/\/(?:localhost)?/i, '')
  const beforeQueryHash = noScheme.split(/[?#]/)[0]
  const pathWithoutLine = beforeQueryHash.replace(/:(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/, '')
  let decoded = pathWithoutLine
  try {
    decoded = decodeURIComponent(pathWithoutLine)
  } catch {}
  const normalized = decoded.replace(/\\/g, '/').trim()
  if (!EDITABLE_RE.test(normalized)) return null
  return { pathHint: normalized.toLowerCase(), lines }
}

export function extractFileChangesFromThreadState(stateVal) {
  const map = new Map() // itemId -> { id, fileName, newStr, oldStr, files, status }
  const data = stateVal?.value?.data?.value ?? stateVal?.data?.value ?? null
  if (!data) return map
  const lists = [data.visibleTurnItems, data.turnItems].filter(Array.isArray)
  for (const list of lists) {
    for (const raw of list) {
      const item = raw?.item ?? raw
      if (!item || item.type !== 'file_change') continue
      const id = item.id || raw?.id
      if (!id) continue

      const files = []
      if (Array.isArray(item.changes) && item.changes.length > 0) {
        for (const ch of item.changes) {
          const fileName = ch?.path || ch?.fileName || ch?.filePath || ''
          if (!fileName || !EDITABLE_RE.test(fileName)) continue
          files.push({
            fileName,
            newStr: cleanTransportText(ch?.newStr || item.newStr || ''),
            oldStr: cleanTransportText(ch?.oldStr || item.oldStr || ''),
          })
        }
      } else {
        const fileName = item.fileName || item.path || item.filePath || ''
        if (fileName && EDITABLE_RE.test(fileName)) {
          files.push({
            fileName,
            newStr: cleanTransportText(item.newStr || ''),
            oldStr: cleanTransportText(item.oldStr || ''),
          })
        }
      }

      if (files.length === 0) continue
      const primary = files[0]
      map.set(id, {
        id,
        fileName: primary.fileName,
        newStr: primary.newStr,
        oldStr: primary.oldStr,
        files,
        status: item.status || 'completed',
      })
    }
  }
  return map
}

export function extractHtmlToolCallsFromThreadState(stateVal) {
  const map = new Map() // itemId -> { id, kind: 'open'|'locate', path, lines, selector, text, status }
  const data = stateVal?.value?.data?.value ?? stateVal?.data?.value ?? null
  if (!data) return map
  const lists = [data.visibleTurnItems, data.turnItems].filter(Array.isArray)
  for (const list of lists) {
    for (const raw of list) {
      const item = raw?.item ?? raw
      if (!item || item.type !== 'dynamic_tool') continue
      const id = item.id || raw?.id
      if (!id) continue
      const toolName = String(item.toolName || item.name || '')
      const isOpen = /(?:^|__)html_open$/.test(toolName)
      const isLocate = /(?:^|__)html_locate$/.test(toolName)
      if (!isOpen && !isLocate) continue
      const input = item.input && typeof item.input === 'object' ? item.input : {}
      map.set(id, {
        id,
        kind: isOpen ? 'open' : 'locate',
        path: typeof input.path === 'string' ? input.path : '',
        lines: typeof input.lines === 'string' ? input.lines : undefined,
        selector: typeof input.selector === 'string' ? input.selector : '',
        text: typeof input.text === 'string' ? input.text : '',
        status: item.status || 'completed',
      })
    }
  }
  return map
}

export function matchPendingRange(pending, relOrAbs) {
  if (!pending) return false
  const norm = String(relOrAbs || '').replace(/\\/g, '/').toLowerCase()
  const hint = pending.pathHint
  if (!hint) return false
  if (hint === norm || hint.endsWith(`/${norm}`) || norm.endsWith(`/${hint}`)) return true
  if (!hint.includes('/')) {
    return norm.split('/').pop() === hint
  }
  return false
}

export function createTimelineBridge(
  host,
  { getT3, getThread, isActive = () => true, onOpenAndLocate, onAutoFollowChange, isAutoFlashEnabled, t },
) {
  let pendingRange = null // { pathHint, lines, at }
  // threadKey -> { ref, unsub, items: Map, seenCompleted: Set, seenTools: Set }
  const subscriptions = new Map()
  let observer = null
  let scanTimer = null
  let alive = true

  function consumePendingRange(relOrAbs) {
    if (!pendingRange) return null
    if (Date.now() - pendingRange.at > 4000) {
      pendingRange = null
      return null
    }
    if (!matchPendingRange(pendingRange, relOrAbs)) return null
    const lines = pendingRange.lines
    pendingRange = null
    return lines
  }

  // 1. Capture-phase click listener to salvage endLine from :12-14 / #L12-L14 links
  const onLinkClick = (e) => {
    if (!isActive()) return
    const target = e.target
    if (!(target instanceof Element)) return
    const link = target.closest('a, [data-markdown-copy], button')
    if (!link || link.closest('.rht-overlay, .rmd-overlay')) return
    const href = link.getAttribute('href') || link.getAttribute('data-markdown-copy') || link.textContent || ''
    const parsed = extractLinkTarget(href)
    if (!parsed) return
    pendingRange = { ...parsed, at: Date.now() }
  }
  window.addEventListener('click', onLinkClick, true)

  // 2. Inject "RightHTML" / "Locate edit" buttons onto HTML file_change rows in both main and side-chat timelines
  function clearInjectedButtons() {
    if (typeof document === 'undefined') return
    for (const btn of document.querySelectorAll('.rht-timeline-btn')) btn.remove()
  }

  function hasAnyItems() {
    for (const sub of subscriptions.values()) {
      if (sub.items.size > 0) return true
    }
    return false
  }

  function injectButtons() {
    if (!alive || typeof document === 'undefined') return
    const mainThread = isActive() ? getThread() : null
    if (!mainThread || !hasAnyItems()) {
      clearInjectedButtons()
      return
    }
    const rows = document.querySelectorAll('[data-work-entry-id][data-v2-item-type="file_change"]')
    for (const row of rows) {
      const sidePane = row.closest('[data-side-chat-pane]')
      const sideThreadId = sidePane?.getAttribute('data-side-chat-pane') || null
      const subKey =
        sideThreadId && mainThread.environmentId && sideThreadId !== mainThread.threadId
          ? `${mainThread.environmentId}:${sideThreadId}`
          : mainThread.threadKey
      const sub = subKey ? subscriptions.get(subKey) : null
      const entryId = row.getAttribute('data-work-entry-id')
      const info = entryId && sub ? sub.items.get(entryId) : null
      if (!info) continue
      let btn = row.querySelector('.rht-timeline-btn')
      if (!btn) {
        btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'rht-timeline-btn'
        const hostEl = row.querySelector('[role="button"]') || row.firstElementChild || row
        hostEl.append(btn)
      }
      const nextLabel = info.newStr ? `⌖ ${t('t3.locateChange')}` : t('t3.openRightHtml')
      if (btn.textContent !== nextLabel) btn.textContent = nextLabel
      const nextTitle = `${t('t3.openRightHtml')}: ${info.fileName}`
      if (btn.title !== nextTitle) btn.title = nextTitle
      const targetThreadRef = sub.ref
      btn.onclick = (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        onOpenAndLocate?.({ fileName: info.fileName, text: info.newStr || '', targetThreadRef })
      }
    }
  }

  function scheduleInject() {
    clearTimeout(scanTimer)
    scanTimer = setTimeout(injectButtons, 120)
  }

  function unsubscribeKey(key) {
    const sub = subscriptions.get(key)
    if (!sub) return
    sub.unsub?.()
    subscriptions.delete(key)
  }

  function subscribeThread(key, ref) {
    if (!ref || !host.t3?.atoms?.threadState) return
    const entry = { ref, unsub: null, items: new Map(), seenCompleted: new Set(), seenTools: new Set() }
    subscriptions.set(key, entry)
    try {
      const atom = host.t3.atoms.threadState(ref.environmentId, ref.threadId)
      const readAndSync = (initial) => {
        if (!alive || !isActive() || subscriptions.get(key) !== entry) return
        try {
          const val = host.t3.get(atom)
          const items = extractFileChangesFromThreadState(val)
          entry.items = items
          for (const [id, item] of items) {
            if (item.status === 'completed' || item.status === 'succeeded' || !item.status) {
              if (!entry.seenCompleted.has(id)) {
                entry.seenCompleted.add(id)
                if (!initial && isAutoFlashEnabled?.()) {
                  for (const f of item.files) {
                    if (f.newStr) onAutoFollowChange?.({ fileName: f.fileName, newStr: f.newStr, threadRef: ref })
                  }
                }
              }
            }
          }
          const tools = extractHtmlToolCallsFromThreadState(val)
          for (const [id, tool] of tools) {
            if (tool.status === 'completed' || tool.status === 'succeeded' || !tool.status) {
              if (!entry.seenTools.has(id)) {
                entry.seenTools.add(id)
                if (!initial && (tool.path || tool.text || tool.lines || tool.selector)) {
                  onOpenAndLocate?.({
                    fileName: tool.path,
                    text: tool.text,
                    lines: tool.lines,
                    selector: tool.selector,
                    targetThreadRef: ref,
                  })
                }
              }
            }
          }
          scheduleInject()
        } catch {}
      }
      readAndSync(true)
      entry.unsub = host.t3.subscribe(atom, () => readAndSync(false))
    } catch {
      subscriptions.delete(key)
    }
  }

  function syncThreadSubscription() {
    if (!alive) return
    const thread = isActive() ? getThread() : null
    const desired = new Map()
    if (thread?.ref && thread.threadKey) {
      desired.set(thread.threadKey, thread.ref)
      const panelState = getT3?.()?.rightPanelStore?.getState?.().byThreadKey?.[thread.threadKey]
      if (Array.isArray(panelState?.surfaces) && thread.environmentId) {
        for (const s of panelState.surfaces) {
          if (s.kind !== 'thread' || typeof s.threadId !== 'string' || !s.threadId) continue
          if (s.threadId === thread.threadId) continue
          desired.set(`${thread.environmentId}:${s.threadId}`, {
            environmentId: thread.environmentId,
            threadId: s.threadId,
          })
        }
      }
    }

    let changed = false
    for (const key of [...subscriptions.keys()]) {
      if (!desired.has(key)) {
        unsubscribeKey(key)
        changed = true
      }
    }
    for (const [key, ref] of desired) {
      if (!subscriptions.has(key)) {
        subscribeThread(key, ref)
        changed = true
      }
    }
    if (desired.size === 0) {
      clearInjectedButtons()
    } else if (changed) {
      scheduleInject()
    }
  }

  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver((records) => {
      if (!isActive() || !hasAnyItems()) return
      for (const r of records) {
        const target = r.target
        if (target instanceof Element) {
          if (target.closest('.rht-overlay, .rht-chip-bar, .rht-timeline-btn, .rmd-overlay, .rmd-chip-bar, .rmd-timeline-btn')) continue
        }
        scheduleInject()
        return
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }

  function dispose() {
    alive = false
    clearTimeout(scanTimer)
    window.removeEventListener('click', onLinkClick, true)
    for (const key of [...subscriptions.keys()]) unsubscribeKey(key)
    observer?.disconnect()
    observer = null
    clearInjectedButtons()
  }

  return {
    consumePendingRange,
    syncThreadSubscription,
    refreshLabels: injectButtons,
    dispose,
  }
}
