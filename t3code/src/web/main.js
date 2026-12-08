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
import { resolveFileAbs, resolveThreadContext, toRelativePath } from './thread.js'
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

  const composer = createComposerBridge(host, {
    getT3,
    getThread,
    isActive: isActiveSlot,
    t,
    onLocate: ({ absPath, rel, text, lines, selector }) => {
      const target = absPath || rel
      if (!target) return
      overlay?.openInRightPanel(target, { text, lines, selector })
    },
  })

  timeline = createTimelineBridge(host, {
    getThread,
    isActive: isActiveSlot,
    t,
    isAutoFlashEnabled: () => getPrefs().autoFlash !== false,
    onOpenAndLocate: ({ fileName, text, lines, selector }) => {
      const target = fileName || editorPanel?.state?.rel
      if (!target) return
      overlay?.openInRightPanel(target, { text, lines, selector })
    },
    onAutoFollowChange: ({ fileName, newStr }) => {
      if (!editorPanel || !currentThread?.cwd) return
      const targetAbs = resolveFileAbs(currentThread.cwd, fileName)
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
    t,
    onSwitchFile: (rel) => {
      overlay?.openInRightPanel(rel)
    },
    onToggleT3Preview: () => {
      overlay?.toggleT3PreviewForCurrent()
    },
    onCloseSurface: () => overlay?.closeActiveSurface(),
  })

  overlay = createOverlayManager({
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
  async function openGlobalHtmlPicker() {
    if (!isActiveSlot() || !currentThread?.cwd || !currentThread.isLocal) return
    if (editorPanel.el.isConnected) {
      void editorPanel.openPicker(currentThread.cwd)
      return
    }
    quickPickerClose?.()
    const rootDir = currentThread.cwd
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
        overlay.openInRightPanel(targetRel)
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

  function showNotice(msg) {
    if (editorPanel.el.isConnected) {
      editorPanel.toast(msg)
      return
    }
    const toast = document.createElement('div')
    toast.className = 'rht-overlay rht-standalone-toast'
    toast.dataset.theme = editorPanel.resolveTheme()
    toast.dataset.scheme = getPrefs().scheme || 't3'
    toast.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:200;pointer-events:none;width:auto;height:auto;inset:auto;background:transparent'
    const pill = document.createElement('div')
    pill.className = 'rht-toast'
    pill.textContent = msg
    toast.append(pill)
    document.body.append(toast)
    setTimeout(() => pill.classList.add('out'), 2400)
    setTimeout(() => toast.remove(), 2800)
  }

  async function handleSlashCommand(cmd) {
    if (!isActiveSlot() || !currentThread?.cwd || !currentThread.isLocal) return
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
        if (editorPanel.state.rel && editorPanel.state.root === currentThread.cwd) {
          overlay.openInRightPanel(editorPanel.state.rel)
        } else {
          void openGlobalHtmlPicker()
        }
        return
      }
      try {
        let rel = toRelativePath(currentThread.cwd, cmd.path)
        if (cmd.create) {
          const created = await transport.createFile(currentThread.cwd, cmd.path)
          rel = created.rel
        }
        overlay.openInRightPanel(rel)
      } catch (err) {
        showNotice(t('toast.openFailed', { msg: err?.message || String(err) }))
      }
      return
    }
    if (cmd.kind === 'locate') {
      const target = cmd.path || editorPanel.state.rel
      if (!target) return
      overlay.openInRightPanel(target, { text: cmd.text, lines: cmd.lines })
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
      void openGlobalHtmlPicker()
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

  // Invisible controller mounted into chat.overlay slot.
  // Respects t3code-extensions per-project / per-environment scope enablement.
  const { React } = host
  function RightHtmlSlot(props) {
    host.useLang()
    React.useEffect(() => {
      if (props.embedded) return
      slotActive = true
      refreshThread(props)
      return () => {
        slotActive = false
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

  void discoverT3Internals()
    .then((found) => {
      if (!alive) return
      t3 = found
      if (slotActive) refreshThread(latestChat)
      overlay.start()
      chipBar.start()
      void transport.ping().catch(() => {})
    })
    .catch((err) => {
      console.error('[righthtml] failed to initialize T3 internals:', err)
    })

  const dispose = () => {
    if (!alive) return
    alive = false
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
