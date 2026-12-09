// RightHTML T3 Code Extension web entry point.
// Compiled by t3code/build.mjs into an IIFE executed inside t3code-extensions'
// `function(host) { "use strict"; ... }` wrapper; returns a cleanup function.
import { createComposerBridge } from './composer.js'
import { discoverT3Internals } from './discover.js'
import { createEditorPanel, fuzzyScore } from './editor-panel.js'
import { createTranslator } from './i18n.js'
import { createOverlayManager } from './overlay.js'
import { createSettingsComponent, DEFAULT_PREFS } from './settings-ui.js'
import { attachSlashCommands } from './slash.js'
import { makeThreadKey, resolveFileAbs, resolveThreadContext } from './thread.js'
import { createTimelineBridge } from './timeline.js'
import { createTransport } from './transport.js'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

export function activateRightHtml(host) {
  let alive = true
  let slotActive = false
  let t3 = null
  let latestChat = null
  let currentThread = null

  const getPrefs = () => ({ ...DEFAULT_PREFS, ...(host.storage.get('prefs', DEFAULT_PREFS) || {}) })
  const getLang = () => {
    const p = getPrefs().lang
    if (p === 'zh' || p === 'en') return p
    return host.lang?.() === 'zh' ? 'zh' : 'en'
  }
  const t = createTranslator(getLang)
  const transport = createTransport(host)

  const getT3 = () => t3
  const getThread = () => (slotActive ? currentThread : null)
  const isActiveSlot = () => {
    if (!alive || !slotActive || !currentThread) return false
    const last = host.chat?.last?.()
    if (last?.threadKey && currentThread.threadKey && last.threadKey !== currentThread.threadKey) {
      return false
    }
    return true
  }

  let overlay = null
  let editorPanel = null
  let chipBar = null
  let timeline = null
  let offChipClick = null
  let offSlash = null
  let offStorage = null
  let offSlot = null
  let quickPickerClose = null

  function refreshThread(chatState) {
    if (chatState && !chatState.embedded) latestChat = chatState
    const next = slotActive && latestChat ? resolveThreadContext(host, t3, latestChat) : null
    const prevKey = currentThread?.threadKey
    currentThread = next
    if (prevKey && prevKey !== next?.threadKey) {
      void editorPanel?.flushSave()
    }
    timeline?.syncThreadSubscription()
    overlay?.sync()
    chipBar?.refresh()
  }

  function resolveCwdForRef(ref) {
    if (!ref || !currentThread) return currentThread?.cwd || ''
    if (ref.threadId === currentThread.threadId && ref.environmentId === currentThread.environmentId) {
      return currentThread.cwd || ''
    }
    const sideKey = makeThreadKey(ref)
    if (!sideKey) return currentThread.cwd || ''
    return (
      resolveThreadContext(host, t3, {
        threadKey: sideKey,
        environmentId: ref.environmentId,
        projectId: currentThread.projectId,
        fallbackCwd: currentThread.cwd,
      }).cwd ||
      currentThread.cwd ||
      ''
    )
  }

  function resolveSourceRootForLocate(targetAbs, targetThreadRef, explicitSourceRoot) {
    if (explicitSourceRoot) return explicitSourceRoot
    const targetCwd = resolveCwdForRef(targetThreadRef)
    if (!targetAbs || !targetAbs.startsWith('/')) return targetCwd
    const candidates = []
    const addCandidate = (dir) => {
      if (!dir) return
      const clean = dir.replace(/\/+$/, '')
      if (clean && (targetAbs === clean || targetAbs.startsWith(`${clean}/`))) candidates.push(clean)
    }
    addCandidate(targetCwd)
    addCandidate(currentThread?.cwd)
    const panelState = currentThread?.threadKey
      ? t3?.rightPanelStore?.getState?.()?.byThreadKey?.[currentThread.threadKey]
      : null
    if (Array.isArray(panelState?.surfaces) && currentThread?.environmentId) {
      for (const s of panelState.surfaces) {
        if (s.kind !== 'thread' || !s.threadId) continue
        addCandidate(resolveCwdForRef({ environmentId: currentThread.environmentId, threadId: s.threadId }))
      }
    }
    if (candidates.length) {
      candidates.sort((a, b) => b.length - a.length)
      return candidates[0]
    }
    return targetCwd
  }

  const composer = createComposerBridge(host, {
    getT3,
    getThread,
    getQuoteTarget: () => overlay?.getQuoteTarget?.() ?? getThread(),
    isActive: isActiveSlot,
    t,
    onLocate: ({ absPath, rel, sourceRoot, text, lines, selector, targetThreadRef }) => {
      const targetCwd = resolveCwdForRef(targetThreadRef)
      const target = absPath || (rel ? resolveFileAbs(sourceRoot || targetCwd, rel) : '')
      if (!target) return
      const resolvedRoot = resolveSourceRootForLocate(target, targetThreadRef, sourceRoot)
      overlay?.openInRightPanel(target, {
        text,
        lines,
        selector,
        targetThreadRef,
        sourceRoot: resolvedRoot,
        sourceRootInferred: !sourceRoot,
      })
    },
  })

  timeline = createTimelineBridge(host, {
    getT3,
    getThread,
    isActive: isActiveSlot,
    t,
    isAutoFlashEnabled: () => getPrefs().autoFlash !== false,
    onOpenAndLocate: ({ fileName, text, lines, selector, targetThreadRef }) => {
      const baseCwd = resolveCwdForRef(targetThreadRef)
      const target = fileName
        ? resolveFileAbs(baseCwd, fileName)
        : editorPanel?.state?.path || editorPanel?.state?.rel
      if (!target) return
      const sourceRoot = fileName ? baseCwd : editorPanel?.state?.root || baseCwd
      overlay?.openInRightPanel(target, { text, lines, selector, targetThreadRef, sourceRoot })
    },
    onAutoFollowChange: ({ fileName, newStr, threadRef }) => {
      const baseCwd = resolveCwdForRef(threadRef)
      if (!editorPanel || !baseCwd) return
      const targetAbs = resolveFileAbs(baseCwd, fileName)
      if (editorPanel.state.path === targetAbs && !editorPanel.state.loading && newStr?.trim()) {
        setTimeout(() => {
          if (alive && isActiveSlot() && editorPanel.state.path === targetAbs && !editorPanel.state.loading) {
            void editorPanel.locate(newStr)
          }
        }, 460)
      }
    },
  })

  editorPanel = createEditorPanel({
    host,
    transport,
    composer,
    getPrefs,
    getQuoteTarget: () => overlay?.getQuoteTarget?.() ?? getThread(),
    getAvailableTargets: () => overlay?.getAvailableTargets?.() ?? [],
    setQuoteTarget: (ref) => overlay?.setQuoteTarget?.(ref),
    onDetachedToast: (msg, kind, ms) => showNotice(msg, kind, ms),
    t,
    onSwitchFile: (rel, opts) => {
      const explicit = opts && 'targetThreadRef' in opts ? opts.targetThreadRef : undefined
      const activeTarget = explicit === undefined ? overlay?.getQuoteTarget?.() : null
      const targetThreadRef =
        explicit !== undefined ? explicit : activeTarget?.isSideChat ? activeTarget.ref : currentThread?.ref
      const sourceRoot = opts?.rootDir || resolveCwdForRef(targetThreadRef)
      overlay?.openInRightPanel(resolveFileAbs(sourceRoot, rel), { targetThreadRef, sourceRoot })
    },
    onToggleT3Preview: () => {
      overlay?.toggleT3PreviewForCurrent()
    },
    onCloseSurface: () => overlay?.closeActiveSurface(),
  })

  overlay = createOverlayManager({
    host,
    editorPanel,
    getT3,
    getThread,
    isActive: isActiveSlot,
    timeline,
    t,
  })

  chipBar = composer.createChipBarController({
    isEnabled: () => isActiveSlot() && getPrefs().chipBar !== false,
  })

  // Quick global .html picker when RightHTML overlay isn't currently focused/mounted (⌘⌥⇧H or /html)
  async function openGlobalHtmlPicker(targetThreadRef) {
    if (!isActiveSlot() || !currentThread?.cwd || !currentThread.isLocal) return
    const rootDir = resolveCwdForRef(targetThreadRef) || currentThread.cwd
    if (editorPanel.el.isConnected) {
      void editorPanel.openPicker(rootDir, targetThreadRef !== undefined ? { targetThreadRef } : undefined)
      return
    }
    quickPickerClose?.()
    const backdrop = document.createElement('div')
    backdrop.className = 'rht-overlay rht-standalone-modal'
    backdrop.dataset.theme = editorPanel.resolveTheme()
    backdrop.dataset.scheme = getPrefs().scheme || 't3'
    backdrop.dataset.keybindingCapture = 'true'

    const close = () => {
      if (quickPickerClose === close) quickPickerClose = null
      backdrop.remove()
      window.removeEventListener('keydown', onEsc, true)
    }
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    quickPickerClose = close

    const input = document.createElement('input')
    input.className = 'rht-pick-input'
    input.placeholder = t('picker.placeholder')
    input.spellcheck = false

    const errEl = document.createElement('div')
    errEl.className = 'rht-pick-error'
    errEl.hidden = true

    const listEl = document.createElement('div')
    listEl.className = 'rht-pick-list'
    const loading = document.createElement('div')
    loading.className = 'rht-pick-none'
    loading.textContent = t('picker.loading')
    listEl.append(loading)

    const head = document.createElement('div')
    head.className = 'rht-modal-head'
    const b = document.createElement('b')
    b.textContent = `RightHTML · ${t('file.open')}`
    const xBtn = document.createElement('button')
    xBtn.type = 'button'
    xBtn.className = 'rht-btn ghost icon'
    xBtn.textContent = '✕'
    xBtn.onclick = close
    head.append(b, xBtn)

    const picker = document.createElement('div')
    picker.className = 'rht-picker'
    picker.append(input, errEl, listEl)

    const modal = document.createElement('div')
    modal.className = 'rht-modal'
    modal.append(head, picker)

    const wrap = document.createElement('div')
    wrap.className = 'rht-modal-backdrop'
    wrap.onclick = (e) => e.target === wrap && close()
    wrap.append(modal)
    backdrop.append(wrap)
    document.body.append(backdrop)
    window.addEventListener('keydown', onEsc, true)
    input.focus()

    let files = []
    let sel = 0

    async function pick(rel, create = false) {
      try {
        let targetRel = rel
        if (create) {
          const created = await transport.createFile(rootDir, rel)
          targetRel = created.rel
        }
        close()
        overlay.openInRightPanel(resolveFileAbs(rootDir, targetRel), { targetThreadRef, sourceRoot: rootDir })
      } catch (err) {
        errEl.textContent = err?.message || String(err)
        errEl.hidden = false
      }
    }

    function render() {
      const rawQ = input.value.trim()
      const matched = rawQ
        ? files
            .map((f) => [fuzzyScore(rawQ, f.rel), f])
            .filter(([score]) => score >= 0)
            .sort((a, b) => b[0] - a[0])
            .map(([, f]) => f)
        : files
      const shown = matched.slice(0, 60)
      const creatable = /\.html?$/i.test(rawQ) && !files.some((f) => f.rel === rawQ)
      const nodes = shown.map((f, i) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `rht-pick-item${i === sel ? ' sel' : ''}`
        btn.onclick = () => void pick(f.rel)
        const nameEl = document.createElement('span')
        nameEl.className = 'rht-pick-name'
        nameEl.textContent = f.name
        btn.append(nameEl)
        const dir = f.rel.slice(0, f.rel.lastIndexOf('/') + 1)
        if (dir) {
          const relEl = document.createElement('span')
          relEl.className = 'rht-pick-rel'
          relEl.textContent = dir
          btn.append(relEl)
        }
        return btn
      })
      if (creatable) {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = `rht-pick-item create${sel === shown.length ? ' sel' : ''}`
        btn.textContent = t('picker.create', { name: rawQ })
        btn.onclick = () => void pick(rawQ, true)
        nodes.push(btn)
      } else if (!shown.length) {
        const none = document.createElement('div')
        none.className = 'rht-pick-none'
        none.textContent = rawQ ? t('picker.noMatch') : t('picker.typeToCreate')
        nodes.push(none)
      }
      listEl.replaceChildren(...nodes)
    }

    input.addEventListener('input', () => {
      sel = 0
      render()
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const opts = listEl.querySelectorAll('.rht-pick-item')
      if (!opts.length) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        sel = Math.max(0, Math.min(sel + (e.key === 'ArrowDown' ? 1 : -1), opts.length - 1))
        render()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        opts[sel]?.click()
      }
    })

    try {
      const res = await transport.listFiles(rootDir)
      const seen = new Set()
      const merged = []
      for (const r of editorPanel.state.recent) {
        if (r.path.startsWith(`${rootDir}/`)) {
          seen.add(r.path)
          merged.push({ ...r, recent: true })
        }
      }
      for (const f of res.files || []) {
        if (!seen.has(f.path)) merged.push(f)
      }
      files = merged
      if (input.isConnected) render()
    } catch (err) {
      errEl.textContent = err?.message || String(err)
      errEl.hidden = false
      listEl.replaceChildren()
    }
  }

  function showNotice(msg, kind = '', ms = 2400) {
    if (editorPanel.el.isConnected) {
      editorPanel.toast(msg, kind, ms)
      return
    }
    const toast = document.createElement('div')
    toast.className = 'rht-overlay rht-standalone-toast'
    toast.dataset.theme = editorPanel.resolveTheme()
    toast.dataset.scheme = getPrefs().scheme || 't3'
    toast.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:200;pointer-events:none;width:auto;height:auto;inset:auto;background:transparent'
    const pill = document.createElement('div')
    pill.className = `rht-toast${kind ? ` ${kind}` : ''}`
    pill.textContent = msg
    toast.append(pill)
    document.body.append(toast)
    setTimeout(() => pill.classList.add('out'), ms)
    setTimeout(() => toast.remove(), ms + 400)
  }

  async function handleSlashCommand(cmd, { targetThreadRef } = {}) {
    if (!isActiveSlot() || !currentThread?.cwd || !currentThread.isLocal) return
    const rootDir = resolveCwdForRef(targetThreadRef) || currentThread.cwd
    if (cmd.kind === 'status') {
      host.openSettings?.()
      return
    }
    if (cmd.kind === 'locate-usage') {
      showNotice(t('t3.slashUsage'))
      return
    }
    if (cmd.kind === 'open') {
      if (!cmd.path) {
        if (editorPanel.state.path && editorPanel.state.root === rootDir) {
          overlay.openInRightPanel(editorPanel.state.path, { targetThreadRef, sourceRoot: rootDir })
        } else {
          void openGlobalHtmlPicker(targetThreadRef)
        }
        return
      }
      try {
        let targetPath = resolveFileAbs(rootDir, cmd.path)
        if (cmd.create) {
          const created = await transport.createFile(rootDir, cmd.path)
          targetPath = created.path || resolveFileAbs(rootDir, created.rel)
        }
        overlay.openInRightPanel(targetPath, { targetThreadRef, sourceRoot: rootDir })
      } catch (err) {
        showNotice(t('toast.openFailed', { msg: err?.message || String(err) }))
      }
      return
    }
    if (cmd.kind === 'locate') {
      const target = cmd.path ? resolveFileAbs(rootDir, cmd.path) : editorPanel.state.path || editorPanel.state.rel
      if (!target) return
      const sourceRoot = cmd.path ? rootDir : editorPanel.state.root || rootDir
      overlay.openInRightPanel(target, { text: cmd.text, lines: cmd.lines, targetThreadRef, sourceRoot })
    }
  }

  // Global shortcut: ⌘⌥⇧H / Ctrl+Alt+Shift+H opens RightHTML quick file picker.
  // Matched on `e.code === 'KeyH'` because macOS Option alters `e.key`.
  const onGlobalKey = (e) => {
    if (e.isComposing || e.keyCode === 229) return
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (mod && e.altKey && e.shiftKey && e.code === 'KeyH') {
      if (!isActiveSlot() || !currentThread?.cwd || !currentThread.isLocal) return
      e.preventDefault()
      e.stopPropagation()
      const sidePane = document.activeElement instanceof Element ? document.activeElement.closest('[data-side-chat-pane]') : null
      const sideId = sidePane?.getAttribute('data-side-chat-pane') || null
      const targetThreadRef =
        sideId && currentThread.environmentId && sideId !== currentThread.threadId
          ? { environmentId: currentThread.environmentId, threadId: sideId }
          : currentThread.ref
      void openGlobalHtmlPicker(targetThreadRef)
    }
  }
  window.addEventListener('keydown', onGlobalKey, true)

  offChipClick = composer.attachChipClickListener()
  offSlash = attachSlashCommands(host, {
    isEnabled: () => isActiveSlot() && getPrefs().slashCommands !== false,
    getT3,
    getThread,
    onCommand: handleSlashCommand,
  })
  offStorage = host.storage.subscribe('prefs', () => {
    editorPanel.applyPrefs()
    chipBar.refresh()
    timeline.refreshLabels()
  })

  let retryInternalsTimer = null
  function ensureInternals({ fromSlot = false } = {}) {
    if (t3?.draftStore && t3?.rightPanelStore && t3?.projectsAtoms) return
    void discoverT3Internals()
      .then((found) => {
        if (!alive) return
        t3 = found
        if (slotActive) refreshThread(latestChat)
        overlay.start()
        chipBar.start()
        const complete = !!(found?.draftStore && found?.rightPanelStore && found?.projectsAtoms)
        if (!complete && fromSlot && slotActive && retryInternalsTimer == null) {
          retryInternalsTimer = setTimeout(() => {
            retryInternalsTimer = null
            if (alive && slotActive) ensureInternals()
          }, 300)
        }
      })
      .catch((err) => {
        console.error('[righthtml] failed to initialize T3 internals:', err)
      })
  }

  // Invisible controller mounted into chat.overlay slot.
  // Respects t3code-extensions per-project / per-environment scope enablement.
  const { React } = host
  function RightHtmlSlot(props) {
    host.useLang()
    React.useEffect(() => {
      if (props.embedded) {
        timeline?.refreshLabels?.()
        chipBar?.refresh?.()
        return
      }
      slotActive = true
      refreshThread(props)
      ensureInternals({ fromSlot: true })
      return () => {
        slotActive = false
        clearTimeout(retryInternalsTimer)
        retryInternalsTimer = null
        quickPickerClose?.()
        void editorPanel?.flushSave()
        currentThread = null
        latestChat = null
        timeline?.syncThreadSubscription()
        overlay?.sync()
        chipBar?.refresh()
      }
    }, [props.threadKey, props.environmentId, props.projectId, props.embedded, props.draftId])
    React.useEffect(() => {
      editorPanel.applyPrefs()
      timeline.refreshLabels()
      chipBar.refresh()
    }, [host.lang()])
    return null
  }

  offSlot = host.register('chat.overlay', RightHtmlSlot)

  const SettingsComponent = createSettingsComponent(host, {
    transport,
    t,
    getDiagnostics: () => ({
      ...(t3?.diagnostics ?? { hasDraftStore: false, hasRightPanelStore: false, hasProjectsAtoms: false }),
      cwd: currentThread?.cwd || '',
    }),
  })
  host.settings(SettingsComponent)

  ensureInternals()
  void transport.ping().catch(() => {})

  const dispose = () => {
    if (!alive) return
    alive = false
    clearTimeout(retryInternalsTimer)
    retryInternalsTimer = null
    window.removeEventListener('keydown', onGlobalKey, true)
    quickPickerClose?.()
    offSlot?.()
    offStorage?.()
    offSlash?.()
    offChipClick?.()
    timeline?.dispose()
    chipBar?.dispose()
    overlay?.dispose()
    editorPanel?.dispose()
    transport.dispose()
  }

  host.onDispose?.(dispose)
  return dispose
}

// Auto-activate when executed inside t3code-extensions `function(host) { ... }`
if (typeof host !== 'undefined' && host && typeof host.register === 'function') {
  activateRightHtml(host)
}
