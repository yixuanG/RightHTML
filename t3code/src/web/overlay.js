// Mounts RightHTML's editor overlay inside T3 Code's native right-hand panel
// ([data-workspace-area="panel"] [data-right-panel-surface-content]) whenever
// the active thread's active surface is an editable HTML file (.html / .htm).
// Uses container.moveBefore (Chrome 133+ / Electron 44) when re-attaching across
// containers so the preview iframe is NEVER accidentally reloaded, sets `inert`
// only on non-extension siblings, and provides a per-file "T3 Source" toggle +
// floating "Edit in RightHTML" pill to switch right back.
import { resolveFileAbs, toRelativePath } from './thread.js'

const EDITABLE_FILE_RE = /\.html?$/i

export function isEditableSurface(surface) {
  return (
    !!surface &&
    surface.kind === 'file' &&
    typeof surface.relativePath === 'string' &&
    EDITABLE_FILE_RE.test(surface.relativePath)
  )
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

export function createOverlayManager({
  editorPanel,
  getT3,
  getThread,
  isActive = () => true,
  timeline,
  t,
}) {
  const previewBypass = new Set() // `${threadKey}::${relativePath}`
  let activeKey = '' // `${threadKey}::${absPath}`
  let lastRevealId = null
  let mountedContainer = null
  let observer = null
  let returnPill = null
  let remoteBanner = null
  let unsubPanel = null
  let pendingLocate = null // { absPath, text, lines, selector }
  let rafId = null
  let alive = true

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
    if (mountedContainer) {
      setSiblingsInert(mountedContainer, editorPanel.el, false)
      mountedContainer.classList.remove('rht-host-surface')
      mountedContainer = null
    }
    if (editorPanel.el.parentElement) editorPanel.el.remove()
    if (activeKey) {
      void editorPanel.flushSave()
      editorPanel.clearWatch()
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

  function getActiveSurface(thread) {
    const store = getT3()?.rightPanelStore
    if (!store || !thread?.threadKey) return null
    const panelState = store.getState().byThreadKey?.[thread.threadKey]
    if (!panelState?.isOpen || !panelState.activeSurfaceId) return null
    return panelState.surfaces?.find((s) => s.id === panelState.activeSurfaceId) ?? null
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
    const surface = getActiveSurface(thread)
    const container = findRightPanelSurfaceContent()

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

    const absPath = resolveFileAbs(thread.cwd, surface.relativePath)
    const nextKey = `${thread.threadKey}::${absPath}`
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
      void editorPanel.openFile(thread.cwd, absPath).then((ok) => {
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

  function openInRightPanel(relOrAbs, { text, lines, selector } = {}) {
    const thread = getThread()
    const store = getT3()?.rightPanelStore
    if (!thread?.ref || !thread.cwd || !store) return false
    const rel = toRelativePath(thread.cwd, relOrAbs)
    const absPath = resolveFileAbs(thread.cwd, rel)
    previewBypass.delete(`${thread.threadKey}::${rel}`)
    if (text || lines || selector) {
      pendingLocate = { absPath, text: text || '', lines, selector: selector || '' }
    }
    const parsedFirst = lines ? Number(String(lines).split('-')[0]) : NaN
    const firstLine = Number.isInteger(parsedFirst) && parsedFirst > 0 ? parsedFirst : undefined
    store.getState().openFile(thread.ref, rel, firstLine)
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
    await editorPanel.flushSave()
    const thread = getThread()
    const store = getT3()?.rightPanelStore
    const surface = getActiveSurface(thread)
    if (thread?.ref && surface?.id && typeof store?.getState?.().closeSurface === 'function') {
      store.getState().closeSurface(thread.ref, surface.id)
    }
  }

  function start() {
    const store = getT3()?.rightPanelStore
    if (store && !unsubPanel) {
      unsubPanel = store.subscribe(() => scheduleSync())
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
    if (rafId != null) cancelAnimationFrame(rafId)
    rafId = null
    unsubPanel?.()
    unsubPanel = null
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
    dispose,
  }
}
