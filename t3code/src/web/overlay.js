// Mounts RightHTML's editor overlay inside T3 Code's native right-hand panel
// ([data-workspace-area="panel"] [data-right-panel-surface-content]) whenever
// the active thread's active surface is an editable HTML file (.html / .htm).
// Uses container.moveBefore (Chrome 133+ / Electron 44) when re-attaching across
// containers so the preview iframe is NEVER accidentally reloaded, sets `inert`
// only on non-extension siblings, tracks which thread (main vs side chat) opened
// each file surface, and provides a per-file "T3 Source" toggle + floating
// "Edit in RightHTML" pill to switch right back.
import {
  getThreadShell,
  getThreadTitle,
  makeThreadKey,
  resolveFileAbs,
  resolveThreadContext,
  toRelativePath,
} from './thread.js'

const EDITABLE_FILE_RE = /\.html?$/i
const OPEN_FILE_HOOK_SYM = Symbol.for('right-editors.openFileHook.v1')
const ORIGIN_STORAGE_KEY = 'righthtml:surface-origin'
const ROOT_STORAGE_KEY = 'righthtml:surface-root'
const MAX_ORIGIN_ENTRIES = 100

export function isEditableSurface(surface) {
  return (
    !!surface &&
    surface.kind === 'file' &&
    typeof surface.relativePath === 'string' &&
    EDITABLE_FILE_RE.test(surface.relativePath)
  )
}

// Shared idempotent wrapper around T3's rightPanelStore.openFile so both RightMD
// and RightHTML can observe the true callerThreadRef before T3 redirects side-chat
// file opens into the parent thread's right panel. Cleanly unwraps when the last
// subscriber disposes.
export function subscribeOpenFile(rightPanelStore, listener) {
  if (!rightPanelStore || typeof rightPanelStore.getState !== 'function' || typeof listener !== 'function') {
    return () => {}
  }
  const initialState = rightPanelStore.getState()
  const curFn = initialState?.openFile
  if (typeof curFn !== 'function') return () => {}

  let hook = curFn[OPEN_FILE_HOOK_SYM]
  if (!hook) {
    hook = {
      orig: curFn,
      wrapped: null,
      listeners: new Set(),
    }
    hook.wrapped = function rightEditorsOpenFileWrapper(callerRef, relativePath, ...rest) {
      const beforeState = rightPanelStore.getState()
      const beforeRevs = { ...(beforeState?.userActionRevisionByThreadKey || {}) }
      const res = hook.orig.call(this, callerRef, relativePath, ...rest)
      const afterState = rightPanelStore.getState()
      const afterRevs = afterState?.userActionRevisionByThreadKey || {}
      const callerKey = makeThreadKey(callerRef)

      let panelKey = null
      for (const key of Object.keys(afterRevs)) {
        if ((afterRevs[key] ?? 0) !== (beforeRevs[key] ?? 0)) {
          panelKey = key
          break
        }
      }
      if (!panelKey && beforeState?.byThreadKey && afterState?.byThreadKey) {
        for (const key of Object.keys(afterState.byThreadKey)) {
          if (afterState.byThreadKey[key] !== beforeState.byThreadKey[key]) {
            panelKey = key
            break
          }
        }
      }
      if (!panelKey && callerKey && afterState?.byThreadKey?.[callerKey]) {
        panelKey = callerKey
      }

      const panelState = panelKey ? afterState?.byThreadKey?.[panelKey] : null
      const surface = panelState?.activeSurfaceId
        ? panelState.surfaces?.find((s) => s.id === panelState.activeSurfaceId) ?? null
        : null

      if (panelKey && surface?.kind === 'file') {
        const event = {
          callerRef: callerKey ? { environmentId: callerRef.environmentId, threadId: callerRef.threadId } : null,
          callerKey,
          panelKey,
          surface,
          relativePath: surface.relativePath,
        }
        for (const fn of [...hook.listeners]) {
          try {
            fn(event)
          } catch {}
        }
      }
      return res
    }
    hook.wrapped[OPEN_FILE_HOOK_SYM] = hook
    if (typeof rightPanelStore.setState === 'function') {
      rightPanelStore.setState({ openFile: hook.wrapped })
    } else {
      initialState.openFile = hook.wrapped
    }
  }

  hook.listeners.add(listener)
  let subscribed = true
  return () => {
    if (!subscribed) return
    subscribed = false
    hook.listeners.delete(listener)
    if (hook.listeners.size === 0) {
      try {
        const cur = rightPanelStore.getState?.()
        if (cur?.openFile === hook.wrapped) {
          if (typeof rightPanelStore.setState === 'function') {
            rightPanelStore.setState({ openFile: hook.orig })
          } else {
            cur.openFile = hook.orig
          }
        }
      } catch {}
    }
  }
}

export function findRightPanelSurfaceContent() {
  if (typeof document === 'undefined') return null
  const panels = document.querySelectorAll('[data-workspace-area="panel"]')
  for (const panel of panels) {
    if (panel.closest('[data-side-chat-pane]')) continue
    const content = panel.querySelector('[data-right-panel-surface-content]')
    if (content) return content
  }
  return null
}

function attachPreservingIframe(container, el) {
  if (el.parentElement === container) return true
  if (el.isConnected && typeof container.moveBefore === 'function') {
    try {
      container.moveBefore(el, null)
      return true
    } catch {}
  }
  container.append(el)
  return false
}

function loadStoredOrigins() {
  const map = new Map()
  try {
    if (typeof sessionStorage === 'undefined') return map
    const raw = sessionStorage.getItem(ORIGIN_STORAGE_KEY)
    if (!raw) return map
    const entries = JSON.parse(raw)
    if (!Array.isArray(entries)) return map
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2) continue
      const [k, ref] = pair
      if (typeof k === 'string' && ref && typeof ref.environmentId === 'string' && typeof ref.threadId === 'string') {
        map.set(k, { environmentId: ref.environmentId, threadId: ref.threadId })
      }
    }
  } catch {}
  return map
}

function serializeBoundedMap(map, openKeys) {
  const openEntries = []
  const closedEntries = []
  for (const entry of map.entries()) {
    if (openKeys && openKeys.has(entry[0])) openEntries.push(entry)
    else closedEntries.push(entry)
  }
  return JSON.stringify([...closedEntries.slice(-MAX_ORIGIN_ENTRIES), ...openEntries])
}

function saveStoredOrigins(map, openKeys) {
  try {
    if (typeof sessionStorage === 'undefined') return
    sessionStorage.setItem(ORIGIN_STORAGE_KEY, serializeBoundedMap(map, openKeys))
  } catch {}
}

function loadStoredRoots() {
  const map = new Map()
  try {
    if (typeof sessionStorage === 'undefined') return map
    const raw = sessionStorage.getItem(ROOT_STORAGE_KEY)
    if (!raw) return map
    const entries = JSON.parse(raw)
    if (!Array.isArray(entries)) return map
    for (const pair of entries) {
      if (!Array.isArray(pair) || pair.length !== 2) continue
      const [k, val] = pair
      if (typeof k !== 'string') continue
      if (typeof val === 'string' && val) {
        map.set(k, { root: val, base: val })
      } else if (val && typeof val === 'object' && typeof val.root === 'string' && val.root) {
        map.set(k, { root: val.root, base: typeof val.base === 'string' && val.base ? val.base : val.root })
      }
    }
  } catch {}
  return map
}

function saveStoredRoots(map, openKeys) {
  try {
    if (typeof sessionStorage === 'undefined') return
    sessionStorage.setItem(ROOT_STORAGE_KEY, serializeBoundedMap(map, openKeys))
  } catch {}
}

export function createOverlayManager({
  host,
  editorPanel,
  getT3,
  getThread,
  isActive = () => true,
  timeline,
  t,
  onQuoteTargetChange,
}) {
  const previewBypass = new Set() // `${threadKey}::${relativePath}`
  const surfaceOrigin = loadStoredOrigins() // `${panelKey}::${surfaceId}` -> { environmentId, threadId }
  const surfaceFileRoot = loadStoredRoots() // `${panelKey}::${surfaceId}` -> rootDir (independent of quote destination)
  const knownFileSurfaces = new Map() // panelKey -> Set<surfaceId>
  const handledOpenFiles = new Map() // `${panelKey}::${surfaceId}` -> { revealRequestId, at }
  let activeKey = '' // `${threadKey}::${absPath}`
  let lastRevealId = null
  let lastQuoteTargetKey = null
  let mountedContainer = null
  let observer = null
  let returnPill = null
  let remoteBanner = null
  let unsubPanel = null
  let unsubOpenFile = null
  let offClickTracker = null
  let lastSideChatClick = null // { panelKey, ref, at }
  let pendingLocate = null // { absPath, text, lines, selector }
  let rafId = null
  let alive = true

  function originKey(panelKey, surfaceId) {
    return `${panelKey}::${surfaceId}`
  }

  function collectAllOpenFileKeys() {
    const open = new Set()
    const byThreadKey = getT3()?.rightPanelStore?.getState?.()?.byThreadKey
    if (!byThreadKey || typeof byThreadKey !== 'object') return open
    for (const [pk, ps] of Object.entries(byThreadKey)) {
      if (!Array.isArray(ps?.surfaces)) continue
      for (const s of ps.surfaces) {
        if (s?.kind === 'file' && s.id) open.add(originKey(pk, s.id))
      }
    }
    return open
  }

  // Never evict an entry belonging to a currently open file surface; only cap
  // historical entries from panels whose file tabs are not currently open.
  function trimClosedEntries(map, openKeys) {
    if (map.size <= MAX_ORIGIN_ENTRIES) return
    const closedKeys = []
    for (const k of map.keys()) {
      if (!openKeys.has(k)) closedKeys.push(k)
    }
    let excess = closedKeys.length - MAX_ORIGIN_ENTRIES
    for (let i = 0; i < closedKeys.length && excess > 0; i += 1, excess -= 1) {
      map.delete(closedKeys[i])
    }
  }

  function setOrigin(panelKey, surfaceId, ref) {
    if (!panelKey || !surfaceId) return
    const key = originKey(panelKey, surfaceId)
    const prev = surfaceOrigin.get(key)
    surfaceOrigin.delete(key)
    const refKey = makeThreadKey(ref)
    const openKeys = collectAllOpenFileKeys()
    if (refKey && refKey !== panelKey) {
      surfaceOrigin.set(key, { environmentId: ref.environmentId, threadId: ref.threadId })
      openKeys.add(key)
      trimClosedEntries(surfaceOrigin, openKeys)
    }
    const next = surfaceOrigin.get(key)
    if (makeThreadKey(prev) !== makeThreadKey(next)) {
      saveStoredOrigins(surfaceOrigin, openKeys)
    }
  }

  function setFileRoot(panelKey, surfaceId, rootDir, baseDir = rootDir) {
    if (!panelKey || !surfaceId) return
    const key = originKey(panelKey, surfaceId)
    const prev = surfaceFileRoot.get(key)
    surfaceFileRoot.delete(key)
    const openKeys = collectAllOpenFileKeys()
    if (typeof rootDir === 'string' && rootDir) {
      const normalizedBase = typeof baseDir === 'string' && baseDir ? baseDir : rootDir
      surfaceFileRoot.set(key, { root: rootDir, base: normalizedBase })
      openKeys.add(key)
      trimClosedEntries(surfaceFileRoot, openKeys)
    }
    const next = surfaceFileRoot.get(key)
    if (prev?.root !== next?.root || prev?.base !== next?.base) saveStoredRoots(surfaceFileRoot, openKeys)
  }

  function pathInRoot(rootDir, filePath) {
    if (!rootDir || !filePath) return false
    const clean = rootDir.replace(/\/+$/, '')
    return filePath === clean || filePath.startsWith(`${clean}/`)
  }

  function pickMostSpecificRoot(absPath, ...roots) {
    let best = ''
    for (const r of roots) {
      if (!r || !pathInRoot(r, absPath)) continue
      const clean = r.replace(/\/+$/, '')
      if (clean.length > best.length) best = clean
    }
    return best
  }

  function resolveWorkspaceRoot(mainThread, threadRef) {
    if (!mainThread) return ''
    const refKey = makeThreadKey(threadRef)
    if (!refKey || refKey === mainThread.threadKey) return mainThread.cwd || ''
    return (
      resolveThreadContext(host, getT3(), {
        threadKey: refKey,
        environmentId: threadRef.environmentId,
        projectId: mainThread.projectId,
        fallbackCwd: mainThread.cwd,
      }).cwd ||
      mainThread.cwd ||
      ''
    )
  }

  // Retain a file's side-chat origin independently of whether the side-chat tab
  // is still open (or deleted / read-only) so closing a side chat NEVER silently
  // reroutes quotes to the main conversation. Only prune once the file tab itself closes.
  function pruneOriginsForPanel(panelKey, panelState) {
    if (!panelKey || !panelState || !Array.isArray(panelState.surfaces)) return false
    const openFileIds = new Set(panelState.surfaces.filter((s) => s.kind === 'file').map((s) => s.id))
    const prefix = `${panelKey}::`
    let changed = false
    let rootsChanged = false
    for (const [key] of [...surfaceOrigin.entries()]) {
      if (!key.startsWith(prefix)) continue
      const sid = key.slice(prefix.length)
      if (!openFileIds.has(sid)) {
        surfaceOrigin.delete(key)
        changed = true
      }
    }
    for (const [key] of [...surfaceFileRoot.entries()]) {
      if (!key.startsWith(prefix)) continue
      const sid = key.slice(prefix.length)
      if (!openFileIds.has(sid)) {
        surfaceFileRoot.delete(key)
        rootsChanged = true
      }
    }
    for (const [key, meta] of [...handledOpenFiles.entries()]) {
      if (key.startsWith(prefix) && !openFileIds.has(key.slice(prefix.length))) {
        handledOpenFiles.delete(key)
      } else if (Date.now() - meta.at > 10_000) {
        handledOpenFiles.delete(key)
      }
    }
    if (changed || rootsChanged) {
      const openKeys = collectAllOpenFileKeys()
      if (changed) saveStoredOrigins(surfaceOrigin, openKeys)
      if (rootsChanged) saveStoredRoots(surfaceFileRoot, openKeys)
    }
    return changed || rootsChanged
  }

  function inspectSideThread(mainThread, sideRef, panelState) {
    if (!mainThread || !sideRef?.environmentId || !sideRef?.threadId) return null
    if (sideRef.threadId === mainThread.threadId && sideRef.environmentId === mainThread.environmentId) return null
    const sideThreadKey = makeThreadKey(sideRef)
    const sideCtx = resolveThreadContext(host, getT3(), {
      threadKey: sideThreadKey,
      environmentId: sideRef.environmentId,
      projectId: mainThread.projectId,
      fallbackCwd: mainThread.cwd,
    })
    const shell = getThreadShell(host, sideRef)
    const isDeleted = shell?.deletedAt != null
    const isReadOnly = shell?.lineage?.relationshipToParent === 'subagent' && shell?.creationSource === 'provider'
    const isTabOpen =
      Array.isArray(panelState?.surfaces) &&
      panelState.surfaces.some((s) => s.kind === 'thread' && s.threadId === sideRef.threadId)
    const unavailableReason = isDeleted ? 'deleted' : isReadOnly ? 'read-only' : !isTabOpen ? 'closed' : null
    const canStage = unavailableReason === null
    return {
      ...sideCtx,
      draftTarget: canStage ? sideCtx.draftTarget : null,
      isSideChat: true,
      canStage,
      unavailableReason,
      parentRef: mainThread.ref,
      parentThreadKey: mainThread.threadKey,
      sideSurfaceId: `thread:${sideRef.threadId}`,
      title: sideCtx.title || getThreadTitle(host, sideRef),
    }
  }

  function resolveSideTarget(mainThread, sideRef, panelState) {
    const info = inspectSideThread(mainThread, sideRef, panelState)
    return info?.canStage ? info : null
  }

  function getPanelState(thread) {
    const store = getT3()?.rightPanelStore
    if (!store || !thread?.threadKey) return null
    return store.getState().byThreadKey?.[thread.threadKey] ?? null
  }

  function getActiveSurface(thread) {
    const panelState = getPanelState(thread)
    if (!panelState?.isOpen || !panelState.activeSurfaceId) return null
    return panelState.surfaces?.find((s) => s.id === panelState.activeSurfaceId) ?? null
  }

  function getQuoteTarget() {
    const mainThread = getThread()
    if (!mainThread) return null
    const mainTarget = {
      ...mainThread,
      isSideChat: false,
      canStage: true,
      unavailableReason: null,
      title: mainThread.title || getThreadTitle(host, mainThread.ref),
    }
    const panelState = getPanelState(mainThread)
    const surface = getActiveSurface(mainThread)
    if (!surface || surface.kind !== 'file' || !panelState) return mainTarget
    const storedRef = surfaceOrigin.get(originKey(mainThread.threadKey, surface.id))
    if (!storedRef) return mainTarget
    return inspectSideThread(mainThread, storedRef, panelState) || mainTarget
  }

  function getAvailableTargets() {
    const mainThread = getThread()
    if (!mainThread) return []
    const mainTarget = {
      ...mainThread,
      isSideChat: false,
      canStage: true,
      unavailableReason: null,
      title: mainThread.title || getThreadTitle(host, mainThread.ref),
    }
    const out = [mainTarget]
    const panelState = getPanelState(mainThread)
    if (Array.isArray(panelState?.surfaces) && mainThread.environmentId) {
      for (const s of panelState.surfaces) {
        if (s.kind !== 'thread' || typeof s.threadId !== 'string' || !s.threadId) continue
        if (s.threadId === mainThread.threadId) continue
        const sideRef = { environmentId: mainThread.environmentId, threadId: s.threadId }
        const resolved = resolveSideTarget(mainThread, sideRef, panelState)
        if (resolved) out.push(resolved)
      }
    }
    return out
  }

  function setQuoteTarget(targetRef) {
    const mainThread = getThread()
    const panelState = getPanelState(mainThread)
    const surface = getActiveSurface(mainThread)
    if (!mainThread || !panelState || !surface || surface.kind !== 'file') return false
    // Lock the open file's current workspace root BEFORE changing its quote destination
    // so switching targets (even for a file opened before extension init) never reloads a different file.
    const fKey = originKey(mainThread.threadKey, surface.id)
    if (!surfaceFileRoot.has(fKey)) {
      const prevTarget = getQuoteTarget()
      const lockedRoot = prevTarget?.isSideChat && prevTarget.cwd ? prevTarget.cwd : mainThread.cwd
      if (lockedRoot) setFileRoot(mainThread.threadKey, surface.id, lockedRoot)
    }
    const targetKey = makeThreadKey(targetRef)
    if (!targetKey || targetKey === mainThread.threadKey) {
      setOrigin(mainThread.threadKey, surface.id, null)
      lastQuoteTargetKey = mainThread.threadKey
      onQuoteTargetChange?.(getQuoteTarget())
      return true
    }
    const resolved = resolveSideTarget(mainThread, targetRef, panelState)
    if (!resolved) return false
    setOrigin(mainThread.threadKey, surface.id, resolved.ref)
    lastQuoteTargetKey = resolved.threadKey
    onQuoteTargetChange?.(resolved)
    return true
  }

  function isExtensionNode(child, overlayEl) {
    if (child === overlayEl || child === returnPill || child === remoteBanner) return true
    if (child instanceof Element) {
      if (child.matches('.rht-overlay, .rht-return-pill, .rht-remote-notice, .rmd-overlay, .rmd-return-pill, .rmd-remote-notice')) {
        return true
      }
    }
    return false
  }

  function setSiblingsInert(container, overlayEl, inert) {
    for (const child of container.children) {
      if (isExtensionNode(child, overlayEl)) continue
      if (inert) {
        child.setAttribute('inert', '')
        child.dataset.rhtInert = '1'
      } else if (child.dataset.rhtInert === '1') {
        delete child.dataset.rhtInert
        if (!child.dataset.rmdInert && !container.querySelector('.rmd-overlay')) {
          child.removeAttribute('inert')
        }
      }
    }
  }

  function removeReturnPill() {
    returnPill?.remove()
    returnPill = null
  }

  function removeRemoteBanner() {
    remoteBanner?.remove()
    remoteBanner = null
  }

  function unmountOverlay() {
    editorPanel.closeQuotePopover?.(false)
    if (mountedContainer) {
      setSiblingsInert(mountedContainer, editorPanel.el, false)
      mountedContainer.classList.remove('rht-host-surface')
      mountedContainer = null
    }
    if (editorPanel.el.parentElement) editorPanel.el.remove()
    if (activeKey) {
      editorPanel.clearWatch() // (saves what is not on disk yet)
      activeKey = ''
    }
  }

  function showReturnPill(container, bypassKey) {
    if (!returnPill) {
      returnPill = document.createElement('button')
      returnPill.type = 'button'
      returnPill.className = 'rht-return-pill'
    }
    returnPill.textContent = `✎ ${t('t3.editInRightHtml')}`
    returnPill.onclick = () => {
      previewBypass.delete(bypassKey)
      removeReturnPill()
      sync()
    }
    container.classList.add('rht-host-surface')
    if (returnPill.parentElement !== container) container.append(returnPill)
  }

  function showRemoteNotice(container, envLabel) {
    if (!remoteBanner) {
      remoteBanner = document.createElement('div')
      remoteBanner.className = 'rht-remote-notice'
    }
    remoteBanner.textContent = t('t3.remoteNotice', { env: envLabel || 'remote' })
    container.classList.add('rht-host-surface')
    if (remoteBanner.parentElement !== container) container.append(remoteBanner)
  }

  function handleOpenFileEvent({ callerRef, callerKey, panelKey, surface }) {
    if (!alive || !panelKey || !surface?.id) return
    const oKey = originKey(panelKey, surface.id)
    handledOpenFiles.set(oKey, { revealRequestId: surface.revealRequestId ?? null, at: Date.now() })
    if (handledOpenFiles.size > 200) {
      const oldest = handledOpenFiles.keys().next().value
      if (oldest !== undefined) handledOpenFiles.delete(oldest)
    }
    const thread = getThread()
    if (callerKey && callerKey !== panelKey) {
      // Retain origin even for read-only/deleted side threads so quotes never silently reroute to main.
      setOrigin(panelKey, surface.id, callerRef)
      if (thread?.threadKey === panelKey) {
        setFileRoot(panelKey, surface.id, resolveWorkspaceRoot(thread, callerRef))
      }
    } else {
      setOrigin(panelKey, surface.id, null)
      if (thread?.threadKey === panelKey) {
        setFileRoot(panelKey, surface.id, thread.cwd || '')
      }
    }
    if (lastSideChatClick && lastSideChatClick.panelKey === panelKey) {
      lastSideChatClick = null
    }
    if (thread?.threadKey === panelKey) {
      const nextTarget = getQuoteTarget()
      const nextTargetKey = nextTarget?.threadKey ? `${nextTarget.threadKey}:${nextTarget.unavailableReason || 'ok'}` : null
      if (nextTargetKey !== lastQuoteTargetKey) {
        lastQuoteTargetKey = nextTargetKey
        onQuoteTargetChange?.(nextTarget)
      }
    }
  }

  function sync() {
    if (!alive) return
    if (!isActive()) {
      removeReturnPill()
      removeRemoteBanner()
      unmountOverlay()
      return
    }
    const thread = getThread()
    const panelState = getPanelState(thread)
    if (thread?.threadKey && panelState && Array.isArray(panelState.surfaces)) {
      const currentFileIds = new Set(panelState.surfaces.filter((s) => s.kind === 'file').map((s) => s.id))
      const prevFileIds = knownFileSurfaces.get(thread.threadKey)
      const activeSurf = panelState.isOpen && panelState.activeSurfaceId
        ? panelState.surfaces.find((s) => s.id === panelState.activeSurfaceId) ?? null
        : null
      if (prevFileIds && activeSurf?.kind === 'file' && !prevFileIds.has(activeSurf.id)) {
        const oKey = originKey(thread.threadKey, activeSurf.id)
        const handled = handledOpenFiles.get(oKey)
        const handledByHook =
          !!handled &&
          (handled.revealRequestId !== null
            ? handled.revealRequestId === (activeSurf.revealRequestId ?? null)
            : Date.now() - handled.at < 1500)
        if (
          !handledByHook &&
          lastSideChatClick &&
          lastSideChatClick.panelKey === thread.threadKey &&
          Date.now() - lastSideChatClick.at < 2500
        ) {
          setOrigin(thread.threadKey, activeSurf.id, lastSideChatClick.ref)
          setFileRoot(thread.threadKey, activeSurf.id, resolveWorkspaceRoot(thread, lastSideChatClick.ref))
          lastSideChatClick = null
        }
      }
      knownFileSurfaces.set(thread.threadKey, currentFileIds)
      pruneOriginsForPanel(thread.threadKey, panelState)
      timeline?.syncThreadSubscription?.()
    }

    const surface = getActiveSurface(thread)
    const container = findRightPanelSurfaceContent()
    const currentQuoteTarget = getQuoteTarget()
    const nextQuoteTargetKey = currentQuoteTarget?.threadKey
      ? `${currentQuoteTarget.threadKey}:${currentQuoteTarget.unavailableReason || 'ok'}`
      : null
    if (nextQuoteTargetKey !== lastQuoteTargetKey) {
      lastQuoteTargetKey = nextQuoteTargetKey
      onQuoteTargetChange?.(currentQuoteTarget)
    }

    if (!thread || !isEditableSurface(surface) || !container) {
      removeReturnPill()
      removeRemoteBanner()
      unmountOverlay()
      return
    }

    if (!thread.isLocal || !thread.cwd) {
      removeReturnPill()
      unmountOverlay()
      if (!thread.isLocal) showRemoteNotice(container, thread.envLabel)
      return
    }
    removeRemoteBanner()

    const bypassKey = `${thread.threadKey}::${surface.relativePath}`
    if (previewBypass.has(bypassKey)) {
      unmountOverlay()
      showReturnPill(container, bypassKey)
      return
    }
    removeReturnPill()

    const containerChanged = mountedContainer && mountedContainer !== container
    if (containerChanged) {
      setSiblingsInert(mountedContainer, editorPanel.el, false)
      mountedContainer.classList.remove('rht-host-surface')
    }
    mountedContainer = container
    container.classList.add('rht-host-surface')
    const preserved = attachPreservingIframe(container, editorPanel.el)
    setSiblingsInert(container, editorPanel.el, true)

    const fKey = originKey(thread.threadKey, surface.id)
    let rootEntry = surfaceFileRoot.get(fKey)
    if (!rootEntry?.root) {
      const fallbackRoot = currentQuoteTarget?.isSideChat && currentQuoteTarget.cwd ? currentQuoteTarget.cwd : thread.cwd
      if (fallbackRoot) {
        setFileRoot(thread.threadKey, surface.id, fallbackRoot, fallbackRoot)
        rootEntry = { root: fallbackRoot, base: fallbackRoot }
      }
    }
    const effectiveRoot = rootEntry?.root || thread.cwd
    const effectiveBase = rootEntry?.base || effectiveRoot
    const absPath = surface.relativePath.startsWith('/')
      ? surface.relativePath
      : resolveFileAbs(effectiveBase, surface.relativePath)
    const nextKey = `${thread.threadKey}::${effectiveRoot}::${absPath}`
    const revealChanged = surface.revealRequestId != null && surface.revealRequestId !== lastRevealId
    const linkedRange = timeline?.consumePendingRange?.(surface.relativePath) || null
    const revealLine =
      typeof surface.revealLine === 'number' && Number.isFinite(surface.revealLine) && surface.revealLine > 0
        ? String(surface.revealLine)
        : typeof surface.revealLine === 'string' && /^\d+(?:-\d+)?$/.test(surface.revealLine.trim())
          ? surface.revealLine.trim()
          : null
    const targetLines = linkedRange || revealLine

    if (nextKey !== activeKey) {
      activeKey = nextKey
      lastRevealId = surface.revealRequestId ?? null
      void editorPanel.openFile(effectiveRoot, absPath).then((ok) => {
        if (!ok || !alive || activeKey !== nextKey) return
        const pend = pendingLocate && pendingLocate.absPath === absPath ? pendingLocate : null
        if (pend) {
          pendingLocate = null
          requestAnimationFrame(() => void editorPanel.locate(pend.text, pend.lines, pend.selector))
        } else if (targetLines) {
          requestAnimationFrame(() => void editorPanel.locate('', targetLines))
        }
      })
    } else {
      if (!preserved) {
        // If React replaced our container or moveBefore fell back to append (which reloads the iframe),
        // treat the reload as a fresh load instead of pausing editing as "page away".
        editorPanel.onHostReattached?.()
      }
      if (pendingLocate && pendingLocate.absPath === absPath) {
        if (!editorPanel.state.loading) {
          const pend = pendingLocate
          pendingLocate = null
          if (surface.revealRequestId != null) lastRevealId = surface.revealRequestId
          requestAnimationFrame(() => void editorPanel.locate(pend.text, pend.lines, pend.selector))
        }
      } else if (revealChanged) {
        lastRevealId = surface.revealRequestId
        if (targetLines) requestAnimationFrame(() => void editorPanel.locate('', targetLines))
      }
    }
  }

  function toggleT3PreviewForCurrent() {
    const thread = getThread()
    const surface = getActiveSurface(thread)
    if (!thread || !isEditableSurface(surface)) return
    const bypassKey = `${thread.threadKey}::${surface.relativePath}`
    if (previewBypass.has(bypassKey)) previewBypass.delete(bypassKey)
    else previewBypass.add(bypassKey)
    sync()
  }

  function openInRightPanel(relOrAbs, { text, lines, selector, targetThreadRef, sourceRoot, sourceRootInferred = false } = {}) {
    const thread = getThread()
    const store = getT3()?.rightPanelStore
    if (!thread?.ref || !thread.cwd || !store) return false
    const explicitKey = makeThreadKey(targetThreadRef)
    let effectiveRoot = sourceRoot || thread.cwd
    if (!sourceRoot && explicitKey && explicitKey !== thread.threadKey) {
      const sideCtx = resolveThreadContext(host, getT3(), {
        threadKey: explicitKey,
        environmentId: targetThreadRef.environmentId,
        projectId: thread.projectId,
        fallbackCwd: thread.cwd,
      })
      if (sideCtx.cwd) effectiveRoot = sideCtx.cwd
    }
    const absPath = resolveFileAbs(effectiveRoot, relOrAbs)
    const mainRel = toRelativePath(thread.cwd, absPath)
    let finalRoot = effectiveRoot
    if (sourceRootInferred || !sourceRoot) {
      const panelState = getPanelState(thread)
      const surfacesById = new Map((panelState?.surfaces || []).map((s) => [s.id, s]))
      const exactFileRoots = []
      const otherSavedRoots = []
      const panelPrefix = `${thread.threadKey}::`
      for (const [k, entry] of surfaceFileRoot.entries()) {
        if (!k.startsWith(panelPrefix) || !entry?.root || !pathInRoot(entry.root, absPath)) continue
        const sid = k.slice(panelPrefix.length)
        const surf = surfacesById.get(sid)
        const surfRel = surf?.kind === 'file' ? surf.relativePath : sid.startsWith('file:') ? sid.slice(5) : ''
        const surfAbs = surfRel
          ? surfRel.startsWith('/')
            ? surfRel
            : resolveFileAbs(entry.base || entry.root, surfRel)
          : ''
        if (surfAbs === absPath) exactFileRoots.push(entry.root)
        else otherSavedRoots.push(entry.root)
      }
      if (exactFileRoots.length) {
        finalRoot = pickMostSpecificRoot(absPath, ...exactFileRoots) || effectiveRoot
      } else {
        finalRoot = pickMostSpecificRoot(absPath, effectiveRoot, ...otherSavedRoots) || effectiveRoot
      }
    }
    const sameWorkspace = !finalRoot || finalRoot.replace(/\/+$/, '') === thread.cwd.replace(/\/+$/, '')
    const rel = sameWorkspace ? mainRel : absPath
    previewBypass.delete(`${thread.threadKey}::${rel}`)
    if (text || lines || selector) {
      pendingLocate = { absPath, text: text || '', lines, selector: selector || '' }
    }
    const parsedFirst = lines ? Number(String(lines).split('-')[0]) : NaN
    const firstLine = Number.isInteger(parsedFirst) && parsedFirst > 0 ? parsedFirst : undefined
    // Always open against the main thread ref: T3 deletes its side-chat parent
    // redirect map entry whenever a side-chat pane unmounts.
    store.getState().openFile(thread.ref, rel, firstLine)

    const opened = getActiveSurface(thread)
    if (opened?.kind === 'file') {
      setFileRoot(thread.threadKey, opened.id, finalRoot, sameWorkspace ? thread.cwd : finalRoot)
      if (explicitKey && explicitKey !== thread.threadKey) {
        setOrigin(thread.threadKey, opened.id, targetThreadRef)
      } else {
        setOrigin(thread.threadKey, opened.id, null)
      }
    }
    requestAnimationFrame(() => sync())
    return true
  }

  function scheduleSync() {
    if (!alive || rafId != null) return
    rafId = requestAnimationFrame(() => {
      rafId = null
      sync()
    })
  }

  async function closeActiveSurface() {
    if (!(await editorPanel.flushSave())) return editorPanel.toast(t('toast.resolveFirst'), 'err')
    const thread = getThread()
    const store = getT3()?.rightPanelStore
    const surface = getActiveSurface(thread)
    if (thread?.ref && surface?.id && typeof store?.getState?.().closeSurface === 'function') {
      store.getState().closeSurface(thread.ref, surface.id)
    }
  }

  function start() {
    const store = getT3()?.rightPanelStore
    if (store && !unsubOpenFile) {
      unsubOpenFile = subscribeOpenFile(store, handleOpenFileEvent)
    }
    if (store && !unsubPanel) {
      unsubPanel = store.subscribe(() => scheduleSync())
    }
    if (!offClickTracker && typeof window !== 'undefined') {
      const onClick = (e) => {
        if (!alive || !isActive()) return
        const target = e.target
        if (!(target instanceof Element)) return
        if (target.closest('.rht-overlay, .rmd-overlay, .rht-chip-bar, .rmd-chip-bar')) return
        const mainThread = getThread()
        if (!mainThread?.threadKey || !mainThread.environmentId) return
        const sidePane = target.closest('[data-side-chat-pane]')
        if (sidePane) {
          const sid = sidePane.getAttribute('data-side-chat-pane')
          if (sid && sid !== mainThread.threadId) {
            lastSideChatClick = {
              panelKey: mainThread.threadKey,
              ref: { environmentId: mainThread.environmentId, threadId: sid },
              at: Date.now(),
            }
          }
        } else if (!target.closest('[data-workspace-area="panel"]')) {
          lastSideChatClick = null
        }
      }
      window.addEventListener('click', onClick, true)
      offClickTracker = () => window.removeEventListener('click', onClick, true)
    }
    if (!observer && typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver((records) => {
        for (const r of records) {
          const target = r.target
          if (target instanceof Element) {
            if (
              target.closest(
                '.rht-overlay, .rht-chip-bar, .rht-return-pill, .rht-remote-notice, .rmd-overlay, .rmd-chip-bar, .rmd-return-pill, .rmd-remote-notice',
              )
            ) {
              continue
            }
          }
          scheduleSync()
          return
        }
      })
      observer.observe(document.body, { childList: true, subtree: true })
    }
    sync()
  }

  function dispose() {
    alive = false
    if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
    rafId = null
    unsubOpenFile?.()
    unsubOpenFile = null
    unsubPanel?.()
    unsubPanel = null
    offClickTracker?.()
    offClickTracker = null
    observer?.disconnect()
    observer = null
    removeReturnPill()
    removeRemoteBanner()
    unmountOverlay()
  }

  return {
    start,
    sync,
    openInRightPanel,
    toggleT3PreviewForCurrent,
    closeActiveSurface,
    getQuoteTarget,
    getAvailableTargets,
    setQuoteTarget,
    dispose,
  }
}
