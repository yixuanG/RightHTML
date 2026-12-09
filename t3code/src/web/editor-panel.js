// Self-contained, container-scoped RightHTML visual + source editor panel for T3 Code.
// Reuses RightHTML's byte-preserving html-core, preview-runtime (served via the
// extension's on-demand ephemeral loopback listener), CodeMirror 6 (mounted inside
// a ShadowRoot so zero <style> tags leak into T3's <head>), and native T3 composer chips.
import { EditorView, basicSetup } from 'codemirror'
import { Compartment, EditorState, StateEffect, StateField } from '@codemirror/state'
import { Decoration } from '@codemirror/view'
import { html as htmlLang } from '@codemirror/lang-html'
import { oneDark } from '@codemirror/theme-one-dark'

import {
  applyEdit,
  EditError,
  elementAtLines,
  elementAtRange,
  hasScripts,
  headingBefore,
  indexElements,
  instrumentRange,
  lineOf,
  lineRange,
  lineStarts,
  textEditable,
  textOf,
} from '../../../html-core/index.mjs'
import { lineDiff } from '../../../web/src/diff.js'
import {
  iconClose,
  iconCode,
  iconFiles,
  iconOutline,
  iconPointer,
  iconSend,
  iconSettings,
  iconSpark,
} from '../../../web/src/icons.js'

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)
const MOD = isMac ? '⌘' : 'Ctrl'

// Electron-hardened sandbox: no allow-same-origin, no allow-popups (T3 opens external
// browser), no allow-modals (blocks Electron window), no allow-downloads.
const SANDBOX = 'allow-scripts allow-forms'

const setSourceFlash = StateEffect.define()
const sourceFlashField = StateField.define({
  create: () => Decoration.none,
  update(decos, tr) {
    decos = decos.map(tr.changes)
    for (const e of tr.effects) {
      if (e.is(setSourceFlash)) return e.value ?? Decoration.none
    }
    return decos
  },
  provide: (f) => EditorView.decorations.from(f),
})

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v)
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) {
    if (k != null && k !== false) node.append(k.nodeType ? k : document.createTextNode(k))
  }
  return node
}

function iconPreview() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('width', '15')
  s.setAttribute('height', '15')
  s.innerHTML =
    '<path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.8" fill="none" stroke="currentColor" stroke-width="1.8"/>'
  return s
}

export function computeChangedLineRange(oldText, newText) {
  if (typeof oldText !== 'string' || typeof newText !== 'string' || oldText === newText) return null
  const rows = lineDiff(oldText, newText)
  let newLine = 0
  let addFirst = null
  let addLast = null
  let delFirst = null
  let delLast = null
  for (const r of rows) {
    if (r.t === ' ') {
      newLine += 1
    } else if (r.t === '+') {
      newLine += 1
      if (addFirst === null) addFirst = newLine
      addLast = newLine
    } else if (r.t === '-') {
      const anchor = Math.max(1, newLine + 1)
      if (delFirst === null) delFirst = anchor
      delLast = Math.max(delLast ?? anchor, anchor)
    }
  }
  const first = addFirst ?? delFirst
  const last = addFirst !== null ? addLast : delLast
  if (first === null) return null
  const totalLines = newText.split('\n').length
  const clampedFirst = Math.min(first, totalLines)
  const clampedLast = Math.min(last, totalLines)
  return clampedFirst === clampedLast ? String(clampedFirst) : `${clampedFirst}-${clampedLast}`
}

export function fuzzyScore(q, s) {
  q = q.toLowerCase()
  s = s.toLowerCase()
  let i = 0
  let score = 0
  let last = -1
  for (const c of q) {
    const j = s.indexOf(c, i)
    if (j < 0) return -1
    score += j === last + 1 ? 3 : 1
    last = j
    i = j + 1
  }
  return score - s.length * 0.01
}

function sourceOffset(doc, offset, starts) {
  const line = doc.lineAt(offset)
  return starts[line.number - 1] + offset - line.from
}

function editorOffset(doc, offset, starts) {
  const number = lineOf(starts, offset)
  return doc.line(number).from + offset - starts[number - 1]
}

function applySourceChanges(source, update) {
  const starts = lineStarts(source)
  const newline = source.match(/\r\n?|\n/)?.[0] ?? '\n'
  let text = ''
  let end = 0
  update.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    const start = sourceOffset(update.startState.doc, from, starts)
    text += source.slice(end, start) + inserted.sliceString(0, inserted.length, newline)
    end = sourceOffset(update.startState.doc, to, starts)
  })
  return text + source.slice(end)
}

export function createEditorPanel({
  host,
  transport,
  composer,
  getPrefs,
  getQuoteTarget,
  getAvailableTargets,
  setQuoteTarget,
  onDetachedToast,
  t,
  onSwitchFile,
  onToggleT3Preview,
  onCloseSurface,
}) {
  const state = {
    root: '',
    path: '',
    rel: '',
    name: '',
    text: null,
    savedText: '',
    baseHash: null,
    previewUrl: null,
    previewRoot: '',
    mode: 'edit',
    scripted: false,
    noScripts: false,
    pageAway: false,
    pageStale: false,
    pageDraft: false,
    selected: null,
    selectedInfo: null,
    dirty: false,
    saving: false,
    saveTimer: null,
    dirtyTimer: null,
    readOnly: null,
    pendingDisk: null,
    loading: false,
    inflight: null,
    saveAgain: false,
    forceAfter: false,
    opening: null,
    recent: [],
    outlineOpen: false,
    sourceOpen: false,
    disposed: false,
  }

  let cachedIndex = { text: null, index: null, starts: null }
  function indexFor(text = state.text ?? '') {
    if (cachedIndex.text !== text) cachedIndex = { text, index: indexElements(text), starts: lineStarts(text) }
    return cachedIndex
  }

  let frame = null
  let frameReady = false
  let queue = []
  let lastY = 0
  let restoreY = null
  let reqSeq = 0
  const waiting = new Map()
  let loadId = null
  let loads = 0
  let connected = false
  let port = null
  let activeEdit = null
  let realigns = 0
  let previewExpired = false
  let previewNeedsRefresh = false
  let previewRefreshSeq = 0
  let consent = null
  const allowed = new Set()
  const blocked = new Set()
  const declined = new Set()
  let undos = []
  let undoToast = null
  let undoTimer = 0
  let refusedAt = 0
  let hintedAt = 0

  let quoteUi = null
  let modalClose = null
  let themeObserver = null
  let cmView = null
  let cmShadow = null
  let cmLoadedPath = null
  let cmEdited = false
  let cmLeaving = false
  const cmTheme = new Compartment()
  const cmReadOnly = new Compartment()

  let noticeBanner = null // { kids, kind }
  let messageBanner = false

  // ---- DOM Shell (completely scoped inside overlayRoot) ----
  const overlayRoot = el('div', {
    class: 'rht-overlay',
    'data-righthtml-overlay': 'true',
    'data-keybinding-capture': 'true',
  })

  const fnameEl = el('span', { class: 'rht-fname' }, t('file.open'))
  const dirtyDot = el('span', { class: 'rht-dirty', title: t('unsaved'), hidden: true })
  const selInfoEl = el('span', { class: 'rht-selinfo', hidden: true })
  const statusEl = el('span', { class: 'rht-status', role: 'status' })

  const btnFiles = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost rht-btn-files',
      title: `${t('file.open')} (${MOD}P)`,
      onclick: () => void openPicker(),
    },
    iconFiles(),
    fnameEl,
    dirtyDot,
  )
  const btnQuote = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost rht-btn-quote',
      title: `${t('ai.edit')} (${MOD}L)`,
      'aria-label': t('ai.edit'),
      onpointerdown: (e) => e.preventDefault(),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => void openQuotePopover(),
    },
    iconSpark(),
    el('span', {}, t('ai.edit')),
  )
  const btnMode = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost icon rht-btn-mode',
      title: t('mode.toInteract'),
      'aria-pressed': 'false',
      onpointerdown: (e) => e.preventDefault(),
      onmousedown: (e) => e.preventDefault(),
      onclick: () => setMode(state.mode === 'edit' ? 'interact' : 'edit'),
    },
    iconPointer(),
  )
  const btnOutline = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost icon',
      title: t('outline'),
      'aria-pressed': 'false',
      onclick: () => toggleOutline(),
    },
    iconOutline(),
  )
  const btnSource = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost icon',
      title: t('source.view'),
      'aria-pressed': 'false',
      onclick: () => void toggleSource(),
    },
    iconCode(),
  )
  const btnPreview = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost rht-btn-preview',
      title: t('t3.previewMode'),
      onclick: () => void handleSwitchToT3Preview(),
    },
    iconPreview(),
    el('span', {}, t('t3.previewMode')),
  )
  const btnSettings = el(
    'button',
    {
      type: 'button',
      class: 'rht-btn ghost icon',
      title: t('settings'),
      'aria-label': t('settings'),
      onclick: () => host.openSettings?.(),
    },
    iconSettings(),
  )

  const headerBar = el(
    'header',
    { class: 'rht-bar' },
    btnFiles,
    el('div', { class: 'rht-spacer' }),
    selInfoEl,
    statusEl,
    btnQuote,
    btnMode,
    btnOutline,
    btnSource,
    btnPreview,
    btnSettings,
  )
  const bannerEl = el('div', { class: 'rht-banner', hidden: true })
  const outlineEl = el('nav', { class: 'rht-outline', 'aria-label': t('outline.aria'), hidden: true })
  const editorHost = el('div', { class: 'rht-editor' })
  const sourceHost = el('div', { class: 'rht-source', hidden: true })
  const stageEl = el('main', { class: 'rht-stage' }, editorHost, sourceHost)
  const bodyEl = el('div', { class: 'rht-body' }, outlineEl, stageEl)
  const toastHost = el('div', { class: 'rht-toasts', role: 'status' })
  const shellEl = el('div', { class: 'rht-shell' }, headerBar, bannerEl, bodyEl, toastHost)
  overlayRoot.append(shellEl)

  // ---- Theme & Preferences ----
  function resolveTheme() {
    const p = getPrefs()
    if (p.theme === 'light' || p.theme === 'dark') return p.theme
    return document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  }
  const isDark = () => resolveTheme() === 'dark'

  function applyPrefs() {
    const p = getPrefs()
    const theme = resolveTheme()
    const scheme = p.scheme || 't3'
    const prevTheme = overlayRoot.dataset.theme
    overlayRoot.dataset.theme = theme
    overlayRoot.dataset.scheme = scheme
    overlayRoot.dataset.size = p.size || 'medium'
    if (prevTheme !== theme && cmView) {
      try {
        cmView.dispatch({ effects: cmTheme.reconfigure(theme === 'dark' ? oneDark : []) })
      } catch {}
    }
    refreshLabels()
  }

  function refreshLabels() {
    btnFiles.title = state.rel ? `${state.rel} · ${t('file.open')} (${MOD}P)` : `${t('file.open')} (${MOD}P)`
    dirtyDot.title = t('unsaved')
    btnQuote.title = `${t('ai.edit')} (${MOD}L)`
    btnQuote.setAttribute('aria-label', t('ai.edit'))
    const qSpan = btnQuote.querySelector('span')
    if (qSpan) qSpan.textContent = t('ai.edit')
    btnMode.title = state.mode === 'interact' ? t('mode.toEdit') : t('mode.toInteract')
    btnOutline.title = t('outline')
    btnSource.title = t('source.view')
    btnPreview.title = t('t3.previewMode')
    const pSpan = btnPreview.querySelector('span')
    if (pSpan) pSpan.textContent = t('t3.previewMode')
    btnSettings.title = t('settings')
    btnSettings.setAttribute('aria-label', t('settings'))
    if (state.selected) showSelection(state.selected, state.selectedInfo)
    if (state.outlineOpen) renderOutline()
    showNotice()
  }

  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (getPrefs().theme === 'system') applyPrefs()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  }

  // ---- Status, Banner, Toast ----
  function setStatus(text, kind = '') {
    statusEl.textContent = text
    statusEl.className = kind ? `rht-status ${kind}` : 'rht-status'
  }

  function setDirty(on) {
    state.dirty = !!on
    dirtyDot.hidden = !on
  }

  function renderBanner(kids, kind = '') {
    bannerEl.className = kind ? `rht-banner ${kind}` : 'rht-banner'
    bannerEl.replaceChildren(...kids)
    bannerEl.hidden = false
  }

  function showBanner(kids, kind = '') {
    messageBanner = true
    renderBanner(kids, kind)
  }

  function hideBanner() {
    messageBanner = false
    if (noticeBanner) renderBanner(noticeBanner.kids, noticeBanner.kind)
    else bannerEl.hidden = true
  }

  function setNoticeBanner(kids, kind = '') {
    noticeBanner = kids ? { kids, kind } : null
    if (!messageBanner) hideBanner()
  }

  function toast(msg, kind = '', ms = 2600) {
    if (!overlayRoot.isConnected && onDetachedToast) {
      onDetachedToast(msg, kind, ms)
      return
    }
    const node = el('div', { class: `rht-toast ${kind}`.trim() }, msg)
    toastHost.append(node)
    setTimeout(() => node.classList.add('out'), ms)
    setTimeout(() => node.remove(), ms + 320)
  }

  // ---- Preview Frame Messaging & Security Gate ----
  const unlocked = () => state.noScripts || allowed.has(state.path)
  const canReadPreview = () => frame !== null && frameReady && !state.pageAway && !state.pageStale
  const usesLocation = (m) => m.type === 'locate' || m.type === 'select-loc'
  const pressedInPage = () => frame !== null && document.activeElement === frame && !state.sourceOpen

  const newLoadId = () =>
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '')

  function send(type, data = {}) {
    const msg = { rh: 1, type, ...data }
    if (frame && frameReady) {
      if (!usesLocation(msg) || canReadPreview()) frame.contentWindow?.postMessage(msg, '*')
    } else {
      queue.push({ msg, path: state.path, text: state.text })
    }
  }

  function ask(type, data = {}, ms = 1500) {
    const id = ++reqSeq
    return new Promise((resolve) => {
      waiting.set(id, resolve)
      send(type, { ...data, id })
      setTimeout(() => {
        if (waiting.delete(id)) resolve(null)
      }, ms)
    })
  }

  function dropPort() {
    if (!port) return
    port.onmessage = null
    port.close()
    port = null
  }

  function takePort(p) {
    port = p
    p.onmessage = (ev) => port === p && receive(ev.data, true)
  }

  // Electron-hardened teardown on unexpected navigation: T3's renderer CSP allows
  // http:/https: in frame-src, so destroy the navigated iframe immediately and offer
  // a clean "Reload file" button.
  function leave() {
    dropPort()
    if (state.pageAway) return
    state.pageAway = true
    frameReady = false
    activeEdit = null
    state.pageDraft = false
    cancelConsent()
    if (frame) {
      try {
        frame.src = 'about:blank'
      } catch {}
      frame.remove()
      frame = null
    }
    const card = el(
      'div',
      { class: 'rht-page-card' },
      el('p', {}, t('t3.awayDetail')),
      el(
        'button',
        {
          type: 'button',
          class: 'rht-btn primary',
          onclick: () => setMode('edit'),
        },
        t('t3.reloadPage'),
      ),
    )
    editorHost.replaceChildren(card)
    setStatus(t('preview.away'), 'warn')
  }

  function loadFrame(url) {
    dropPort()
    frameReady = false
    state.pageAway = false
    loads = 0
    connected = false
    queue = queue.filter(({ msg }) => usesLocation(msg))
    const text = state.text ?? ''
    state.scripted = hasScripts(text, indexFor(text).index.doc)
    state.noScripts = !state.scripted || blocked.has(state.path)
    loadId = newLoadId()
    consent = null

    const f = el('iframe', {
      class: 'rht-frame',
      sandbox: SANDBOX,
      title: state.name || 'page',
      referrerpolicy: 'no-referrer',
    })
    const u = new URL(url)
    if (state.baseHash) u.searchParams.set('__rhrev', state.baseHash)
    u.searchParams.set('__rh', loadId)
    if (state.noScripts) u.searchParams.set('__rhns', '1')
    f.src = u.href
    f.addEventListener('load', () => {
      if (frame !== f) return
      if (++loads > 1) return leave()
      setTimeout(() => {
        if (frame !== f || frameReady || state.pageAway) return
        leave()
      }, 800)
    })
    editorHost.replaceChildren(f)
    frame = f
    showNotice()
  }

  function showNotice() {
    const name = state.name || ''
    const btn = (act, label, onclick, primary = false) =>
      el(
        'button',
        {
          type: 'button',
          class: `rht-btn ${primary ? 'primary' : 'secondary'}`,
          'data-act': act,
          onclick,
        },
        label,
      )
    if (consent && consent.frame === frame && frame) {
      setNoticeBanner(
        [
          el('span', {}, t('edit.consent', { name })),
          el('div', { class: 'rht-spacer' }),
          btn('cancel', t('edit.cancel'), () => cancelConsent({ fromUser: true })),
          btn('block', t('edit.blockScripts'), blockScripts),
          btn('allow', t('edit.allowFile'), allowScripts, true),
        ],
        'warn',
      )
    } else if (frame && state.noScripts && state.scripted) {
      setNoticeBanner([
        el('span', {}, t('preview.noScripts', { name })),
        el('div', { class: 'rht-spacer' }),
        btn('run-scripts', t('preview.runScripts'), runScripts),
      ])
    } else {
      setNoticeBanner(null)
    }
  }

  function askConsent(loc) {
    if (document.activeElement !== frame) return
    consent = { loc, frame, path: state.path }
    showNotice()
  }

  function cancelConsent({ fromUser = false } = {}) {
    if (!consent) return
    const p = consent.path
    consent = null
    if (fromUser && p) declined.add(p)
    showNotice()
    if (fromUser && state.selected) showSelection(state.selected, state.selectedInfo)
  }

  function endUntypedEdit() {
    if (activeEdit !== null && !state.pageDraft) {
      send('cancel-untyped', { loc: activeEdit })
      activeEdit = null
      return true
    }
    return activeEdit === null && !state.pageDraft
  }

  function allowScripts() {
    const c = consent
    cancelConsent()
    if (!c || c.frame !== frame || c.path !== state.path) return
    if (activeEdit !== null || !canReadPreview() || state.mode !== 'edit' || state.sourceOpen || state.readOnly || state.pendingDisk) {
      return
    }
    if (!describeLoc(c.loc)?.editable) return
    declined.delete(c.path)
    allowed.add(c.path)
    frame.focus()
    beginEdit(c.loc)
  }

  function blockScripts() {
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    consent = null
    declined.delete(state.path)
    blocked.add(state.path)
    reloadSaved()
  }

  function runScripts() {
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    declined.delete(state.path)
    blocked.delete(state.path)
    reloadSaved()
  }

  function reloadSaved({ reacquire = false } = {}) {
    const pending = state.text !== state.savedText ? save({ quiet: true }) : null
    void Promise.resolve(pending)
      .catch(() => {})
      .finally(() => void refreshPreview({ keepScroll: true, reacquire }))
  }

  function beginEdit(loc) {
    activeEdit = loc
    send('edit-begin', { loc })
  }

  const hasLocalEdits = () => !state.loading && !!state.path && (state.text !== state.savedText || state.pageDraft)

  function checkRevision(rev) {
    const inStep = rev != null && rev === state.baseHash && state.text === state.savedText
    state.pageStale = !inStep
    if (inStep) {
      realigns = 0
      return true
    }
    if (++realigns > 3) {
      setStatus(t('preview.stale'), 'warn')
      return false
    }
    if (state.saving || hasLocalEdits()) {
      if (unlocked()) void save({ quiet: true })
      else if (!state.saving) setStatus(t('preview.saveToShow'), 'warn')
    } else {
      void openFile(state.root, state.path, { refresh: true, keepScroll: true })
    }
    return false
  }

  function onSaved() {
    if (state.pageStale && !state.pageAway && !hasLocalEdits() && state.previewUrl) refreshPreview()
  }

  // ---- Visual Undo Toast Stack ----
  const UNDO_KEEP = 10
  const UNDO_MS = 8000

  function hideUndo() {
    clearTimeout(undoTimer)
    undoToast?.remove()
    undoToast = null
  }

  function showUndo() {
    hideUndo()
    const top = undos.at(-1)
    if (!top) return
    undoToast = el(
      'div',
      { class: 'rht-toast undo' },
      el('span', {}, t('undo.edited', { tag: top.tag })),
      el('span', { class: 'rht-toast-sep', 'aria-hidden': 'true' }, '·'),
      el(
        'button',
        {
          type: 'button',
          onpointerdown: (e) => e.preventDefault(),
          onmousedown: (e) => e.preventDefault(),
          onclick: () => undo(),
        },
        t('undo.action'),
      ),
    )
    toastHost.append(undoToast)
    undoTimer = setTimeout(hideUndo, UNDO_MS)
  }

  function clearUndo() {
    undos = []
    hideUndo()
  }

  function undo() {
    const top = undos.at(-1)
    if (!top) return hideUndo()
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    if (state.text !== top.after) {
      clearUndo()
      return toast(t('undo.changed'), 'err')
    }
    undos.pop()
    const after = state.text
    state.text = top.before
    const { index } = indexFor(top.before)
    const e = index.byLoc.get(top.loc)
    if (e && frame && frameReady && !state.pageAway && !state.pageStale) {
      const delta = top.before.length - after.length
      const html = instrumentRange(top.before, e.innerStart, e.innerEnd, index, { root: state.previewRoot })
      send('reloc', { from: e.innerEnd - delta, delta, inner: { loc: top.loc, html } })
    } else {
      state.pageStale = true
    }
    if (state.sourceOpen) loadSource(state.text)
    scheduleDirtyCheck()
    void save({ quiet: true })
    showUndo()
  }

  function refuseForged() {
    if (Date.now() - refusedAt < 3000) return
    refusedAt = Date.now()
    toast(t('edit.untrusted'), 'err')
  }

  function restoreElement(loc) {
    const { index } = indexFor()
    const e = index.byLoc.get(loc)
    if (!e || !frameReady) return refreshPreview()
    const html = instrumentRange(state.text, e.innerStart, e.innerEnd, index, { root: state.previewRoot })
    send('reloc', { from: e.innerEnd, delta: 0, inner: { loc, html } })
  }

  function describeLoc(loc) {
    if (loc == null) return null
    const { index, starts } = indexFor()
    const e = index.byLoc.get(loc)
    if (!e) return null
    return { entry: e, lines: lineRange(starts, e), heading: headingBefore(index, e), editable: textEditable(e, index) }
  }

  function resolveEditCandidate(m) {
    const list = Array.isArray(m.candidates) && m.candidates.length ? m.candidates : [{ loc: m.loc, tag: m.tag }]
    for (let i = list.length - 1; i >= 0; i--) {
      const c = list[i]
      const info = describeLoc(c?.loc)
      if (!info) continue
      if (c.tag && info.entry.tag !== c.tag) continue
      if (info.editable) return { loc: c.loc, info }
    }
    const info = describeLoc(m.loc)
    if (info && m.tag && info.entry.tag !== m.tag) return { staleTag: true }
    return { loc: m.loc, info }
  }

  function commitVisualEdit(loc, items) {
    if (state.readOnly) return toast(t('file.readOnly'), 'err')
    const before = state.text
    const { index } = indexFor(before)
    const e = index.byLoc.get(loc)
    if (!e) {
      toast(t('edit.stale'), 'err')
      return refreshPreview()
    }
    let after
    try {
      after = applyEdit(before, { type: 'content', loc, tag: e.tag, items }, index)
    } catch (err) {
      toast(err instanceof EditError ? t('edit.refused', { msg: err.message }) : String(err), 'err')
      return refreshPreview()
    }
    if (after === before) return
    undos.push({ before, after, loc, tag: e.tag })
    if (undos.length > UNDO_KEEP) undos.shift()
    showUndo()
    const delta = after.length - before.length
    state.text = after
    const next = indexFor(after)
    const innerEnd = e.innerEnd + delta
    const html = instrumentRange(after, e.innerStart, innerEnd, next.index, { root: state.previewRoot })
    send('reloc', { from: e.innerEnd, delta, inner: { loc, html } })
    scheduleDirtyCheck()
  }

  function saveFromPage() {
    if (unlocked()) return void save()
    if (!hasLocalEdits() && !state.saving) return setStatus(t('status.saved'), 'ok')
    if (Date.now() - hintedAt < 3000) return
    hintedAt = Date.now()
    toast(t('save.outsidePage'))
  }

  function showSelection(selEl, info) {
    if (!selEl) {
      selInfoEl.hidden = true
      return
    }
    selInfoEl.hidden = false
    const hint = info?.editable
      ? ` · ${t(!unlocked() && declined.has(state.path) ? 'sel.editHintLocked' : 'sel.editHint')}`
      : ''
    selInfoEl.textContent = info
      ? `${selEl.label} · ${t('sel.lines', { lines: info.lines })}${hint}`
      : `${selEl.label} · ${t('sel.generated')}`
  }

  function onMessage(ev) {
    if (!frame || ev.source !== frame.contentWindow) return
    const m = ev.data
    if (!m || m.rh !== 1 || m.load !== loadId) return
    if (m.type === 'connect' && ev.ports.length === 1) {
      const p = ev.ports[0]
      if (connected || state.pageAway) {
        p.close()
        leave()
        return
      }
      connected = true
      takePort(p)
    } else if (m.type === 'edit-request' || m.type === 'edit-commit') {
      receive(m, false)
    }
  }

  function receive(m, bound) {
    if (!m || m.rh !== 1 || m.load !== loadId) return
    switch (m.type) {
      case 'leaving':
        if (bound) leave()
        break
      case 'ready': {
        if (!bound) break
        if (frameReady) {
          leave()
          break
        }
        frameReady = true
        const inStep = checkRevision(m.rev)
        send('mode', { mode: state.mode })
        if (inStep) {
          for (const { msg, path, text } of queue.splice(0)) {
            if (path === state.path && text === state.text) frame?.contentWindow?.postMessage(msg, '*')
          }
        }
        if (restoreY != null) {
          send('scroll-to', { y: restoreY })
          restoreY = null
        }
        break
      }
      case 'scroll':
        lastY = m.y || 0
        break
      case 'select': {
        if (!canReadPreview()) break
        state.selected = m.element
        const info = m.element?.loc != null ? describeLoc(m.element.loc) : null
        state.selectedInfo = info
        showSelection(m.element, info)
        break
      }
      case 'edit-request': {
        if (activeEdit !== null || !frameReady || state.mode !== 'edit' || state.sourceOpen) break
        if (!bound || m.trusted !== true) {
          refuseForged()
          break
        }
        const fromClick = m.via === 'click'
        if (state.pageStale) {
          if (!fromClick) toast(t('preview.stale'), 'err')
          break
        }
        const resolved = resolveEditCandidate(m)
        if (resolved.staleTag) break
        const { loc, info } = resolved
        if (state.readOnly) {
          if (!fromClick) toast(t('file.readOnly'), 'err')
        } else if (!info?.editable) {
          if (!fromClick) toast(t('edit.notText'))
        } else if (!unlocked()) {
          if (!fromClick || !declined.has(state.path)) askConsent(loc)
        } else {
          beginEdit(loc)
        }
        break
      }
      case 'edit-denied':
        toast(t(m.reason === 'ambiguous' ? 'edit.ambiguous' : 'edit.generated'))
        break
      case 'edit-dirty':
        if (bound && activeEdit !== null && m.loc === activeEdit) state.pageDraft = true
        break
      case 'edit-cancel':
        if (bound && activeEdit !== null && m.loc === activeEdit) {
          activeEdit = null
          state.pageDraft = false
        }
        break
      case 'edit-commit': {
        const settle = () => {
          if (bound && m.commitSeq) send('edit-settled', { commitSeq: m.commitSeq })
        }
        const open = activeEdit !== null && m.loc === activeEdit
        if (!bound || !unlocked()) {
          refuseForged()
          if (open) {
            activeEdit = null
            state.pageDraft = false
            if (canReadPreview()) restoreElement(m.loc)
          }
          settle()
          break
        }
        if (!open) {
          if (canReadPreview()) restoreElement(m.loc)
          settle()
          break
        }
        activeEdit = null
        state.pageDraft = false
        if (!canReadPreview()) {
          settle()
          break
        }
        if (m.trusted !== true) {
          refuseForged()
          restoreElement(m.loc)
          settle()
          break
        }
        commitVisualEdit(m.loc, m.items)
        settle()
        break
      }
      case 'quote':
        if (m.id && waiting.has(m.id)) {
          waiting.get(m.id)(canReadPreview() ? m.quote : null)
          waiting.delete(m.id)
        } else if (bound && !m.silent && canReadPreview() && pressedInPage()) {
          openQuoteWith(m.quote, { mayWrite: unlocked() })
        }
        break
      case 'located':
        if (m.id && waiting.has(m.id)) {
          waiting.get(m.id)(canReadPreview() && m.ok)
          waiting.delete(m.id)
        }
        break
      case 'key':
        // Strict allowlist of keys forwarded from the iframe; never forward mod+z or mod+shift+s
        if (!bound || !frameReady || !pressedInPage()) break
        if (m.key === 's') saveFromPage()
        else if (m.key === 'p') void openPicker()
        else if (m.key === 'e' && !state.pageAway) setMode(state.mode === 'edit' ? 'interact' : 'edit')
        break
    }
  }
  window.addEventListener('message', onMessage)

  function setMode(mode) {
    if (mode === 'interact') cancelConsent()
    if (state.pageAway) {
      const pending = state.text !== state.savedText ? save({ quiet: true }) : null
      void Promise.resolve(pending)
        .catch(() => {})
        .finally(() => void refreshPreview({ keepScroll: true, reacquire: true }))
    }
    state.mode = mode === 'interact' ? 'interact' : 'edit'
    send('mode', { mode: state.mode })
    btnMode.classList.toggle('on', state.mode === 'interact')
    btnMode.setAttribute('aria-pressed', String(state.mode === 'interact'))
    btnMode.title = state.mode === 'interact' ? t('mode.toEdit') : t('mode.toInteract')
    setStatus(state.mode === 'interact' ? t('mode.interacting') : '', state.mode === 'interact' ? 'warn' : '')
  }

  async function refreshPreview({ keepScroll = true, reacquire = false } = {}) {
    activeEdit = null
    state.pageDraft = false
    previewNeedsRefresh = false
    if (!state.path || state.disposed) return
    const seq = ++previewRefreshSeq
    const forPath = state.path
    if (reacquire || previewExpired || !state.previewUrl) {
      const prevInfo = await transport.acquirePreview(state.root, forPath).catch(() => null)
      if (state.disposed || state.path !== forPath || seq !== previewRefreshSeq) return
      if (!prevInfo?.previewUrl) {
        state.previewUrl = null
        state.previewRoot = ''
        dropPort()
        if (frame) {
          try {
            frame.src = 'about:blank'
          } catch {}
          frame.remove()
          frame = null
        }
        frameReady = false
        editorHost.replaceChildren(el('div', { class: 'rht-page-card' }, el('p', {}, t('preview.unavailable'))))
        showNotice()
        return
      }
      state.previewUrl = prevInfo.previewUrl
      state.previewRoot = prevInfo.previewRoot || ''
      previewExpired = false
    }
    if (!state.previewUrl) return
    restoreY = keepScroll ? lastY : 0
    loadFrame(state.previewUrl)
  }

  function onHostReattached() {
    if (!state.path || !state.previewUrl) return
    if (state.sourceOpen) {
      dropPort()
      if (frame) {
        try {
          frame.src = 'about:blank'
        } catch {}
        frame.remove()
        frame = null
      }
      frameReady = false
      state.pageAway = false
      previewNeedsRefresh = true
      return
    }
    void refreshPreview({ keepScroll: true })
  }

  // ---- CodeMirror 6 Source View (mounted in ShadowRoot -> zero <head> <style> leak) ----
  let sourceFlashTimer = null
  let sourceFlashAlt = false

  function makeSourceState(text) {
    cmLoadedPath = state.path
    return EditorState.create({
      doc: text,
      extensions: [
        basicSetup,
        htmlLang(),
        EditorView.lineWrapping,
        sourceFlashField,
        cmTheme.of(isDark() ? oneDark : []),
        cmReadOnly.of(EditorState.readOnly.of(!!state.readOnly)),
        EditorView.updateListener.of((u) => {
          if (!u.docChanged) return
          state.text = applySourceChanges(state.text ?? '', u)
          cmEdited = true
          scheduleDirtyCheck()
        }),
      ],
    })
  }

  function ensureSource() {
    if (cmView) return cmView
    if (!cmShadow) {
      cmShadow = sourceHost.attachShadow({ mode: 'open' })
      const css = document.createElement('style')
      css.textContent = `
        :host { display: flex; flex: 1; min-height: 0; overflow: hidden; }
        .cm-host { flex: 1; min-height: 0; display: flex; overflow: hidden; }
        .cm-editor { flex: 1; height: 100%; font-size: calc(var(--rht-doc-size, 15px) * 13 / 15); }
        .cm-scroller { font-family: var(--rht-mono, ui-monospace, Menlo, monospace); line-height: 1.6; }
        .cm-editor.cm-focused { outline: none; }
        .cm-selectionBackground { background: var(--rht-selected) !important; }
        .rht-cm-flash-line { background-color: rgba(245, 158, 11, 0.34); animation: rht-cm-flash-a 2.4s ease-in-out forwards; }
        .rht-cm-flash-line.rht-cm-flash-alt { animation-name: rht-cm-flash-b; }
        .rht-cm-flash-mark { background-color: rgba(250, 204, 21, 0.44); border-radius: 3px; box-shadow: 0 0 0 1.5px rgba(245, 158, 11, 0.85); animation: rht-cm-flash-a 2.4s ease-in-out forwards; }
        .rht-cm-flash-mark.rht-cm-flash-alt { animation-name: rht-cm-flash-b; }
        @keyframes rht-cm-flash-a {
          0%, 28%, 58%, 100% { background-color: transparent; box-shadow: none; }
          14%, 44%, 74% { background-color: rgba(245, 158, 11, 0.38); box-shadow: 0 0 0 1.5px rgba(245, 158, 11, 0.85), 0 0 12px rgba(245, 158, 11, 0.45); }
        }
        @keyframes rht-cm-flash-b {
          0%, 28%, 58%, 100% { background-color: transparent; box-shadow: none; }
          14%, 44%, 74% { background-color: rgba(245, 158, 11, 0.38); box-shadow: 0 0 0 1.5px rgba(245, 158, 11, 0.85), 0 0 12px rgba(245, 158, 11, 0.45); }
        }
        @media (prefers-reduced-motion: reduce) {
          .rht-cm-flash-line, .rht-cm-flash-mark { animation: none; background-color: rgba(245, 158, 11, 0.34); }
        }
      `
      const mount = document.createElement('div')
      mount.className = 'cm-host'
      cmShadow.append(css, mount)
      cmView = new EditorView({ root: cmShadow, parent: mount, state: makeSourceState(state.text ?? '') })
    }
    return cmView
  }

  function loadSource(text) {
    if (!cmView) return
    if (cmLoadedPath !== state.path || !cmView.state.doc.eq(cmView.state.toText(text))) {
      cmView.setState(makeSourceState(text))
      cmEdited = false
    } else if (cmView.state.readOnly !== !!state.readOnly) {
      cmView.dispatch({ effects: cmReadOnly.reconfigure(EditorState.readOnly.of(!!state.readOnly)) })
    }
  }

  function sourceSelection() {
    if (!cmView || !state.sourceOpen) return null
    const { from: start, to: end } = cmView.state.selection.main
    if (start === end) return null
    const { index, starts } = indexFor()
    const from = sourceOffset(cmView.state.doc, start, starts)
    const to = sourceOffset(cmView.state.doc, end, starts)
    const text = (state.text ?? '').slice(from, to)
    if (!text.trim()) return null
    const a = lineOf(starts, from)
    const b = lineOf(starts, Math.max(from, to - 1))
    const e = elementAtRange(index, from, to)
    const r = cmView.coordsAtPos(start)
    return {
      kind: 'source',
      text,
      lines: a === b ? `${a}` : `${a}-${b}`,
      heading: e ? headingBefore(index, e) : undefined,
      rect: r ? { left: r.left, top: r.top, width: 0, height: r.bottom - r.top } : null,
      inShell: true,
    }
  }

  function revealSourceLines(a, b = a, text = '') {
    const v = ensureSource()
    let startLine = Math.min(Math.max(1, a), v.state.doc.lines)
    let endLine = Math.min(Math.max(startLine, b), v.state.doc.lines)
    let line = v.state.doc.line(startLine)
    let last = v.state.doc.line(endLine)
    sourceFlashAlt = !sourceFlashAlt
    const alt = sourceFlashAlt ? ' rht-cm-flash-alt' : ''
    const decos = []
    const needle = String(text || '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean)
    let matchedMark = false
    if (needle) {
      const probe = needle.slice(0, 80)
      const slice = v.state.doc.sliceString(line.from, last.to)
      let hitFrom = -1
      const inRange = slice.indexOf(probe)
      if (inRange >= 0) {
        hitFrom = line.from + inRange
      } else {
        // Line numbers may have shifted slightly since quote creation: find nearest match in doc
        const full = v.state.doc.toString()
        let best = -1
        let bestDist = Infinity
        let pos = 0
        while ((pos = full.indexOf(probe, pos)) >= 0) {
          const dist = Math.abs(pos - line.from)
          if (dist < bestDist) {
            bestDist = dist
            best = pos
          }
          pos += probe.length
        }
        if (best >= 0) {
          hitFrom = best
          line = v.state.doc.lineAt(hitFrom)
          last = v.state.doc.lineAt(Math.min(v.state.doc.length, hitFrom + needle.length))
          startLine = line.number
          endLine = last.number
        }
      }
      if (hitFrom >= 0) {
        const mTo = Math.min(v.state.doc.length, hitFrom + needle.length)
        if (mTo > hitFrom) {
          decos.push(Decoration.mark({ class: `rht-cm-flash-mark${alt}` }).range(hitFrom, mTo))
          matchedMark = true
        }
      }
    }
    if (!matchedMark) {
      for (let ln = startLine; ln <= endLine; ln++) {
        const lObj = v.state.doc.line(ln)
        decos.push(Decoration.line({ class: `rht-cm-flash-line${alt}` }).range(lObj.from))
      }
    }
    clearTimeout(sourceFlashTimer)
    v.dispatch({
      selection: { anchor: line.from, head: last.to },
      effects: [EditorView.scrollIntoView(line.from, { y: 'center' }), setSourceFlash.of(Decoration.set(decos, true))],
    })
    sourceFlashTimer = setTimeout(() => {
      if (cmView && !state.disposed) {
        cmView.dispatch({ effects: setSourceFlash.of(Decoration.none) })
      }
    }, 2500)
  }

  async function toggleSource(show = !state.sourceOpen) {
    if (show === state.sourceOpen || cmLeaving) return
    if (show) {
      cancelConsent()
      closeQuotePopover()
      state.sourceOpen = true
      sourceHost.hidden = false
      editorHost.hidden = true
      const v = ensureSource()
      loadSource(state.text ?? '')
      cmEdited = false
      const start = state.selectedInfo?.entry?.start
      if (start != null && start <= (state.text ?? '').length) {
        const at = editorOffset(v.state.doc, start, lineStarts(state.text ?? ''))
        v.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'center' }) })
      }
      v.focus()
    } else {
      let refreshed = false
      if (cmEdited) {
        const forPath = state.path
        cmLeaving = true
        try {
          await save({ quiet: true })
        } finally {
          cmLeaving = false
        }
        if (forPath !== state.path || state.pendingDisk || hasLocalEdits()) return
        cmEdited = false
        void refreshPreview({ keepScroll: true })
        refreshed = true
      }
      state.sourceOpen = false
      sourceHost.hidden = true
      editorHost.hidden = false
      if (!refreshed && (previewNeedsRefresh || !frame)) {
        void refreshPreview({ keepScroll: true })
      }
      const head = cmView && sourceOffset(cmView.state.doc, cmView.state.selection.main.head, lineStarts(state.text ?? ''))
      if (head != null && state.text) {
        const e = elementAtRange(indexFor().index, head, head)
        if (e && e.tag !== 'body') send('select-loc', { loc: e.loc, scroll: true })
      }
    }
    btnSource.classList.toggle('on', state.sourceOpen)
    btnSource.setAttribute('aria-pressed', String(state.sourceOpen))
  }

  // ---- Outline ----
  function renderOutline() {
    if (!state.outlineOpen || state.text == null) return
    const { index } = indexFor()
    const items = index.list
      .filter((e) => /^h[1-6]$/.test(e.tag))
      .map((e) => ({ level: Number(e.tag[1]), text: textOf(e.node).replace(/\s+/g, ' ').trim(), loc: e.loc }))
      .filter((i) => i.text)
    const min = items.length ? Math.min(...items.map((i) => i.level)) : 1
    outlineEl.replaceChildren(
      el('div', { class: 'rht-ol-head' }, t('outline')),
      ...(items.length
        ? items.map((it) =>
            el(
              'button',
              {
                type: 'button',
                class: 'rht-ol-item',
                style: `padding-left: ${10 + (it.level - min) * 12}px`,
                title: it.text,
                onclick: async () => {
                  const p = state.path
                  if (state.sourceOpen) await toggleSource(false)
                  if (state.sourceOpen || state.path !== p) return
                  send('select-loc', { loc: it.loc, scroll: true })
                },
              },
              it.text,
            ),
          )
        : [el('div', { class: 'rht-ol-none' }, t('outline.none'))]),
    )
  }

  function toggleOutline(show = !state.outlineOpen) {
    state.outlineOpen = !!show
    outlineEl.hidden = !state.outlineOpen
    btnOutline.classList.toggle('on', state.outlineOpen)
    btnOutline.setAttribute('aria-pressed', String(state.outlineOpen))
    if (state.outlineOpen) renderOutline()
  }

  // ---- Locate ----
  function parseLines(lines) {
    if (lines == null || lines === '') return null
    const [a, b = a] = String(lines).split('-').map(Number)
    if (!Number.isInteger(a) || a < 1 || b < a) return null
    return [a, b]
  }

  function sourceHit(text) {
    const src = state.text ?? ''
    const first = String(text || '')
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean)
    if (!first) return null
    const at = src.indexOf(first.slice(0, 80))
    if (at < 0) return null
    return elementAtRange(indexFor().index, at, at + Math.min(first.length, 80))
  }

  async function locate(text, lines, selector) {
    if (state.text == null || state.loading) return false
    closeQuotePopover()
    const range = parseLines(lines)
    if (lines && !range) {
      toast(t('locate.noLine'))
      return false
    }
    const total = (state.text.match(/\n/g)?.length ?? 0) + 1
    if (range && range[0] > total) {
      toast(t('locate.noLine'))
      return false
    }
    if (state.sourceOpen) {
      if (range) {
        revealSourceLines(range[0], range[1], text)
        return true
      }
      const e = sourceHit(text)
      if (!e) {
        toast(t('locate.notFound'))
        return false
      }
      const { starts } = indexFor()
      const ln = lineOf(starts, e.start)
      revealSourceLines(ln, ln, text)
      return true
    }

    const locateIn = (target) => (frameReady && !canReadPreview() ? Promise.resolve(false) : ask('locate', target, 2500))
    const { index } = indexFor()
    if (selector && (await locateIn({ selector, text }))) return true
    if (range) {
      const e = elementAtLines(state.text, index, range[0], range[1])
      if (e && (await locateIn({ loc: e.loc, text }))) return true
    }
    if (text) {
      if (await locateIn({ text })) return true
      const e = sourceHit(text)
      if (e && (await locateIn({ loc: e.loc, text }))) return true
    }
    toast(range && !text ? t('locate.noText') : t('locate.notFound'))
    return false
  }

  // ---- Quote Popover -> T3 Composer ----
  function quoteFields(q) {
    if (q.kind === 'source') return { text: q.text, lines: q.lines, heading: q.heading, selector: undefined }
    const info = q.loc != null ? describeLoc(q.loc) : null
    const src = state.text ?? ''
    let text = q.text
    let lines = info?.lines
    if (q.kind === 'element') {
      text = q.exact && info ? src.slice(info.entry.start, info.entry.end) : q.html || q.text
      if (text.length > 6000) text = `${text.slice(0, 6000)}…`
    } else if (info) {
      const first = (q.text || '').split('\n')[0].trim().slice(0, 40)
      const at = first ? src.indexOf(first, info.entry.start) : -1
      if (at >= 0 && at < info.entry.end) {
        const { starts } = indexFor()
        const last = (q.text || '').trim().split('\n').pop().trim().slice(-40)
        const end = last ? src.indexOf(last, at) : -1
        const a = lineOf(starts, at)
        const b = end >= 0 && end < info.entry.end ? lineOf(starts, end) : a
        lines = a === b ? `${a}` : `${a}-${b}`
      }
    }
    return { text, lines, heading: info?.heading, selector: q.exact ? undefined : q.selector || undefined }
  }

  function closeQuotePopover(refocus = false) {
    if (!quoteUi) return
    const { box, lifecycle } = quoteUi
    quoteUi = null
    lifecycle.abort()
    box.remove()
    if (refocus) {
      if (state.sourceOpen) cmView?.focus()
      else frame?.focus()
    }
  }

  async function openQuotePopover() {
    if (quoteUi) {
      quoteUi.input.focus()
      return
    }
    if (!state.path) return toast(t('quote.selectFirst'))
    const q = state.sourceOpen
      ? sourceSelection()
      : canReadPreview()
        ? await ask('get-quote', { silent: true })
        : null
    if (!q) return toast(t('quote.selectFirst'))
    openQuoteWith(q, { mayWrite: true })
  }

  function openQuoteWith(q, { mayWrite = true } = {}) {
    if (quoteUi) {
      quoteUi.input.focus()
      return
    }
    if (!q || !state.path) return toast(t('quote.selectFirst'))
    const { text, lines, heading, selector } = quoteFields(q)
    if (!text?.trim()) return toast(t('quote.selectFirst'))
    const forRoot = state.root
    const forPath = state.path
    const textAtOpen = state.text

    const shellRect = shellEl.getBoundingClientRect()
    const frameRect = q.inShell ? { left: 0, top: 0 } : frame?.getBoundingClientRect() ?? shellRect
    const anchor = q.rect
      ? {
          left: (q.inShell ? q.rect.left : frameRect.left + q.rect.left) - shellRect.left,
          top: (q.inShell ? q.rect.top : frameRect.top + q.rect.top) - shellRect.top,
          bottom: (q.inShell ? q.rect.top + q.rect.height : frameRect.top + q.rect.top + q.rect.height) - shellRect.top,
        }
      : { left: 20, top: 56, bottom: 56 }

    const lifecycle = new AbortController()
    const { signal } = lifecycle

    const input = el('textarea', {
      rows: 2,
      'aria-label': t('quote.inputAria'),
      placeholder: t('quote.placeholder'),
    })
    const errorEl = el('div', { class: 'rht-qp-error', role: 'status', hidden: true })
    const addBtn = el(
      'button',
      { type: 'button', class: 'rht-btn primary', title: `${t('quote.add')} (↵)`, onclick: () => void submit('insert') },
      t('quote.add'),
    )
    const sendBtn = el(
      'button',
      { type: 'button', class: 'rht-btn ghost', title: `${t('quote.send')} (${MOD}↵)`, onclick: () => void submit('send') },
      iconSend(),
      t('quote.send'),
    )
    let targets = getAvailableTargets?.() || []
    let selectedTarget = getQuoteTarget?.() || targets[0] || null
    if (selectedTarget && selectedTarget.canStage !== false && targets.length > 0) {
      const matched = targets.find((x) => x.threadKey && x.threadKey === selectedTarget.threadKey)
      if (matched) selectedTarget = matched
    }

    const unavailableMessage = (reason) => {
      if (reason === 'deleted') return t('t3.targetUnavailableDeleted')
      if (reason === 'read-only') return t('t3.targetUnavailableReadOnly')
      return t('t3.targetUnavailableClosed')
    }

    let targetBtn = null
    let syncTargetBtn = () => {}
    if (selectedTarget?.isSideChat || targets.length > 1) {
      const formatTarget = (tgt) => {
        if (!tgt?.isSideChat) return { text: `↳ ${t('t3.targetMainChat')}`, full: t('t3.targetMainChat') }
        if (tgt.canStage === false) {
          const reasonLabel =
            tgt.unavailableReason === 'deleted'
              ? t('t3.targetDeleted')
              : tgt.unavailableReason === 'read-only'
                ? t('t3.targetReadOnly')
                : t('t3.targetClosed')
          return { text: `⚠ ${reasonLabel}`, full: reasonLabel }
        }
        const raw = (tgt.title || '').trim()
        const clipped = raw.length > 18 ? `${raw.slice(0, 18)}…` : raw
        const full = raw ? `${t('t3.targetSideChat')} · ${raw}` : t('t3.targetSideChat')
        return { text: `↳ ${clipped ? `${t('t3.targetSideChat')} · ${clipped}` : t('t3.targetSideChat')}`, full }
      }
      targetBtn = el('button', {
        type: 'button',
        class: 'rht-qp-target',
        onclick: () => {
          if (addBtn.disabled) return
          targets = getAvailableTargets?.() || []
          if (!targets.length) return
          if (selectedTarget?.canStage === false) {
            selectedTarget = targets[0]
          } else if (targets.length >= 2) {
            const curIdx = targets.findIndex((x) => x.threadKey && x.threadKey === selectedTarget?.threadKey)
            selectedTarget = targets[(curIdx + 1) % targets.length]
          } else {
            return
          }
          setQuoteTarget?.(selectedTarget.ref)
          errorEl.hidden = true
          syncTargetBtn()
          if (box.isConnected) place()
        },
      })
      syncTargetBtn = () => {
        const { text: labelText, full } = formatTarget(selectedTarget)
        const unavailable = selectedTarget?.canStage === false
        targetBtn.textContent = labelText
        targetBtn.classList.toggle('side', !!selectedTarget?.isSideChat && !unavailable)
        targetBtn.classList.toggle('warn', unavailable)
        const canCycle = unavailable ? targets.length > 0 : targets.length > 1
        targetBtn.disabled = !canCycle
        targetBtn.title = canCycle ? `${full} · ${t('t3.targetSwitchHint')}` : full
      }
      syncTargetBtn()
    }

    const locLabel = `${state.name}${lines ? `:${lines}` : ''}${selector ? ` · ${selector}` : ''}`
    const box = el(
      'div',
      {
        class: 'rht-qp',
        role: 'dialog',
        'aria-label': t('ai.edit'),
        'data-keybinding-capture': 'true',
      },
      el(
        'div',
        { class: 'rht-qp-head' },
        el('div', { class: 'rht-qp-head-left' }, el('strong', {}, t('ai.edit')), targetBtn),
        el(
          'button',
          {
            type: 'button',
            class: 'rht-btn ghost icon',
            title: `${t('close')} (Esc)`,
            'aria-label': t('quote.closeAria'),
            onclick: () => closeQuotePopover(true),
          },
          iconClose(),
        ),
      ),
      el(
        'blockquote',
        { class: 'rht-qp-quote' },
        el('div', { class: 'rht-qp-loc', title: state.rel }, locLabel),
        el('div', { class: 'rht-qp-text' }, text.replace(/\s+/g, ' ').slice(0, 240)),
      ),
      input,
      errorEl,
      el(
        'div',
        { class: 'rht-qp-footer' },
        el('span', { class: 'rht-qp-hint' }, t('quote.newline')),
        el('div', { class: 'rht-qp-actions' }, sendBtn, addBtn),
      ),
    )

    quoteUi = { box, input, lifecycle }
    shellEl.append(box)

    function place() {
      const w = shellEl.clientWidth || 420
      const h = shellEl.clientHeight || 500
      const minTop = (headerBar.offsetHeight || 40) + 8
      box.style.maxHeight = `${Math.max(140, h - minTop - 12)}px`
      const left = Math.max(10, Math.min(anchor.left, w - box.offsetWidth - 10))
      const maxTop = Math.max(minTop, h - box.offsetHeight - 10)
      const top = anchor.bottom + 8 <= maxTop ? anchor.bottom + 8 : anchor.top - box.offsetHeight - 8
      box.style.left = `${left}px`
      box.style.top = `${Math.max(minTop, Math.min(top, maxTop))}px`
    }

    input.addEventListener('input', () => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(132, input.scrollHeight)}px`
      errorEl.hidden = true
      place()
    })
    box.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeQuotePopover(true)
        return
      }
      if (e.target !== input || e.key !== 'Enter' || e.shiftKey) return
      e.preventDefault()
      e.stopPropagation()
      void submit(e.metaKey || e.ctrlKey ? 'send' : 'insert')
    })
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (!box.contains(e.target)) closeQuotePopover()
      },
      { capture: true, signal },
    )
    window.addEventListener('resize', place, { signal })
    place()
    input.focus({ preventScroll: true })

    function showError(msg) {
      if (!box.isConnected || !overlayRoot.isConnected) {
        toast(msg, 'err')
        return
      }
      errorEl.textContent = msg
      errorEl.hidden = false
      place()
    }

    if (selectedTarget?.canStage === false) {
      showError(unavailableMessage(selectedTarget.unavailableReason))
    }

    function revalidateTarget(candidate) {
      targets = getAvailableTargets?.() || []
      if (!candidate) return null
      if (!candidate.isSideChat) {
        const liveMain = targets.find((x) => !x.isSideChat && (!candidate.threadKey || x.threadKey === candidate.threadKey))
        return liveMain || candidate
      }
      const liveMatch = targets.find((x) => x.threadKey && x.threadKey === candidate.threadKey)
      if (liveMatch) return liveMatch
      const cur = getQuoteTarget?.()
      if (cur && cur.threadKey === candidate.threadKey) return cur
      return { ...candidate, canStage: false, unavailableReason: 'closed', draftTarget: null }
    }

    async function submit(mode) {
      if (addBtn.disabled) return
      const intendedTarget = revalidateTarget(selectedTarget)
      selectedTarget = intendedTarget
      syncTargetBtn()
      if (intendedTarget?.canStage === false) {
        showError(unavailableMessage(intendedTarget.unavailableReason))
        return
      }
      const prompt = input.value.trim()
      if (mode === 'send' && !prompt) {
        showError(t('quote.needInstruction'))
        input.focus()
        return
      }
      addBtn.disabled = sendBtn.disabled = true
      if (targetBtn) targetBtn.disabled = true
      box.setAttribute('aria-busy', 'true')
      errorEl.hidden = true
      try {
        if (state.path === forPath && hasLocalEdits()) {
          if (!mayWrite) return showError(t('quote.saveFirst'))
          await save({ quiet: true })
        }
        if (signal.aborted) return
        if (state.path !== forPath || state.text !== textAtOpen || (q.kind !== 'source' && !canReadPreview())) {
          return showError(t('quote.stale'))
        }
        if (state.pendingDisk || hasLocalEdits()) {
          return showError(t('quote.resolveFirst'))
        }
        const liveTarget = revalidateTarget(intendedTarget)
        if (liveTarget?.canStage === false) {
          selectedTarget = liveTarget
          syncTargetBtn()
          showError(unavailableMessage(liveTarget.unavailableReason))
          return
        }
        const res = await composer.stageQuote({
          absPath: state.path,
          rel: state.rel,
          sourceRoot: forRoot,
          text,
          prompt,
          heading,
          selector,
          lines,
          mode,
          targetThread: liveTarget || undefined,
        })
        if (res.mode === 'target-unavailable') {
          selectedTarget = revalidateTarget(intendedTarget)
          syncTargetBtn()
          showError(unavailableMessage(res.reason))
          return
        }
        if (res.mode === 'removed-before-send') {
          toast(t('t3.sendCancelledRemoved'), '', 4200)
        } else if (res.mode === 'send') {
          toast(res.isSideChat ? t('t3.sentToSideChat') : t('t3.sentToThread'), 'ok')
        } else if (res.mode === 'staged-existing-draft') {
          toast(res.isSideChat ? t('t3.sendSideChatWithDraft') : t('t3.sendWithDraftConfirm'), '', 4200)
        } else if (res.mode === 'staged-no-form') {
          toast(res.isSideChat ? t('t3.sendSideChatNoComposer') : t('t3.sendNoComposer'), '', 4200)
        } else {
          toast(res.isSideChat ? t('t3.addedToSideChat') : t('t3.addedToComposer'), 'ok')
        }
        if (quoteUi?.box === box) closeQuotePopover(!(res.isSideChat && res.mode === 'send'))
      } catch (err) {
        showError(t('quote.failed', { msg: err?.message || String(err) }))
      } finally {
        addBtn.disabled = sendBtn.disabled = false
        syncTargetBtn()
        box.removeAttribute('aria-busy')
      }
    }
  }

  // ---- Modal / Conflict Diff / File Picker ----
  function closeModal() {
    modalClose?.()
    modalClose = null
  }

  function openModal(title, bodyNode) {
    closeModal()
    const onEsc = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeModal()
      }
    }
    const close = () => {
      if (modalClose === close) modalClose = null
      backdrop.remove()
      window.removeEventListener('keydown', onEsc, true)
    }
    const backdrop = el(
      'div',
      {
        class: 'rht-modal-backdrop',
        'data-keybinding-capture': 'true',
        onclick: (e) => e.target === backdrop && close(),
      },
      el(
        'div',
        { class: 'rht-modal' },
        el(
          'div',
          { class: 'rht-modal-head' },
          el('b', {}, title),
          el('button', { type: 'button', class: 'rht-btn ghost icon', onclick: close }, iconClose()),
        ),
        bodyNode,
      ),
    )
    modalClose = close
    shellEl.append(backdrop)
    window.addEventListener('keydown', onEsc, true)
    return close
  }

  function showConflictBanner(msg) {
    showBanner(
      [
        el('span', {}, msg),
        el('div', { class: 'rht-spacer' }),
        el('button', { type: 'button', class: 'rht-btn secondary', onclick: () => showDiffModal() }, t('banner.diff')),
        el(
          'button',
          { type: 'button', class: 'rht-btn secondary', onclick: () => void openFile(state.root, state.path, { keepScroll: true }) },
          t('banner.takeDisk'),
        ),
        el('button', { type: 'button', class: 'rht-btn primary', onclick: () => void save({ force: true }) }, t('banner.keepMine')),
      ],
      'warn',
    )
  }

  function showDiffModal() {
    const mine = state.text ?? ''
    const disk = state.pendingDisk?.content ?? ''
    const rows = lineDiff(disk, mine)
    const context = 2
    const keep = rows.map(
      (r, i) => r.t !== ' ' || rows.slice(Math.max(0, i - context), i + context + 1).some((x) => x.t !== ' '),
    )
    const pre = el('pre', { class: 'rht-diff' })
    let gap = false
    rows.forEach((r, i) => {
      if (!keep[i]) {
        if (!gap) pre.append(el('div', { class: 'gap' }, '⋯'))
        gap = true
        return
      }
      gap = false
      pre.append(el('div', { class: r.t === '+' ? 'add' : r.t === '-' ? 'del' : '' }, `${r.t} ${r.s}`))
    })
    openModal(t('banner.diffTitle'), pre)
  }

  async function openPicker(rootOverride, opts = {}) {
    const rootDir = rootOverride || state.root
    if (!rootDir) return
    const input = el('input', {
      class: 'rht-pick-input',
      placeholder: t('picker.placeholder'),
      'aria-label': t('picker.aria'),
      spellcheck: 'false',
    })
    const errEl = el('div', { class: 'rht-pick-error', hidden: true })
    const listEl = el('div', { class: 'rht-pick-list' }, el('div', { class: 'rht-pick-none' }, t('picker.loading')))
    const picker = el('div', { class: 'rht-picker' }, input, errEl, listEl)
    const close = openModal(t('file.open'), picker)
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
        onSwitchFile?.(targetRel, { ...opts, rootDir })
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
        const dir = f.rel.slice(0, f.rel.lastIndexOf('/') + 1)
        return el(
          'button',
          {
            type: 'button',
            class: `rht-pick-item${i === sel ? ' sel' : ''}`,
            onclick: () => void pick(f.rel),
          },
          el('span', { class: 'rht-pick-name' }, f.name),
          dir ? el('span', { class: 'rht-pick-rel' }, dir) : null,
        )
      })
      if (creatable) {
        nodes.push(
          el(
            'button',
            {
              type: 'button',
              class: `rht-pick-item create${sel === shown.length ? ' sel' : ''}`,
              onclick: () => void pick(rawQ, true),
            },
            t('picker.create', { name: rawQ }),
          ),
        )
      } else if (!shown.length) {
        nodes.push(el('div', { class: 'rht-pick-none' }, rawQ ? t('picker.noMatch') : t('picker.typeToCreate')))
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
      for (const r of state.recent) {
        if (r.path.startsWith(`${rootDir}/`)) {
          seen.add(r.path)
          merged.push(r)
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

  // ---- File Open & Save ----
  function touchRecent(file) {
    state.recent = [{ path: file.path, rel: file.rel, name: file.name }, ...state.recent.filter((r) => r.path !== file.path)].slice(0, 12)
  }

  function scheduleDirtyCheck() {
    clearTimeout(state.dirtyTimer)
    state.dirtyTimer = setTimeout(() => {
      if (state.text == null || state.loading) return
      const d = state.text !== state.savedText
      setDirty(d)
      if (state.outlineOpen) renderOutline()
      clearTimeout(state.saveTimer)
      if (d && !state.pendingDisk) {
        state.saveTimer = setTimeout(() => void save({ quiet: true }), 1200)
      }
    }, 120)
  }

  async function save(opts = {}) {
    if (state.inflight) {
      if (opts.force) state.forceAfter = true
      state.saveAgain = true
      return state.inflight
    }
    state.inflight = doSave(opts).finally(() => {
      state.inflight = null
    })
    await state.inflight
    if (state.saveAgain || state.forceAfter) {
      const force = !!state.forceAfter
      state.saveAgain = state.forceAfter = false
      if (!state.pendingDisk || force) return save({ quiet: true, force })
    }
  }

  async function doSave({ quiet = false, force = false } = {}) {
    if (!state.path || state.text == null || state.loading || state.readOnly) return
    clearTimeout(state.saveTimer)
    const content = state.text
    if (content === state.savedText && !force) {
      setDirty(false)
      if (!quiet) setStatus(t('status.saved'), 'ok')
      return
    }
    const forPath = state.path
    const conflictAtStart = state.pendingDisk
    state.saving = true
    setStatus(t('status.saving'))
    try {
      const r = await transport.writeFile(state.root, forPath, content, { baseHash: state.baseHash, force })
      if (state.path !== forPath) return
      if (!r.ok) {
        if (r.conflict) {
          let diskContent = r.diskContent ?? ''
          if (r.oversized && !r.missing) {
            const full = await transport.readFile(state.root, forPath).catch(() => null)
            if (full?.content != null) diskContent = full.content
          }
          state.pendingDisk = { content: diskContent, hash: r.diskHash }
          showConflictBanner(r.missing ? t('save.blockedMissing') : t('save.blockedChanged'))
          setStatus(t('status.conflict'), 'err')
        } else {
          setStatus(t('status.saveFailed'), 'err')
          toast(t('toast.saveFailed', { msg: r.error || 'write failed' }), 'err')
        }
        return
      }
      state.baseHash = r.hash
      state.savedText = content
      if (!state.pendingDisk || state.pendingDisk === conflictAtStart) {
        state.pendingDisk = null
        hideBanner()
      }
      setDirty(state.text !== state.savedText)
      setStatus(t('status.saved'), 'ok')
      setTimeout(() => statusEl.textContent === t('status.saved') && setStatus(''), 1500)
      onSaved()
    } catch (err) {
      if (state.path !== forPath) return
      setStatus(t('status.saveFailed'), 'err')
      toast(t('toast.saveFailed', { msg: err?.message || String(err) }), 'err')
    } finally {
      state.saving = false
    }
  }

  async function flushSave() {
    if (state.path && hasLocalEdits() && !state.pendingDisk && !state.readOnly) {
      await save({ quiet: true }).catch(() => {})
    }
  }

  function openFile(rootDir, absPath, opts = {}) {
    if (state.opening?.path === absPath && !opts.refresh) return state.opening.promise
    const prev = state.opening?.promise
    const req = { rootDir, path: absPath, options: { ...opts } }
    req.promise = Promise.resolve(prev)
      .then(() => (state.opening === req ? openFileNow(req) : false))
      .catch((err) => {
        toast(t('toast.openFailed', { msg: err?.message || String(err) }), 'err')
        return false
      })
      .finally(() => {
        if (state.opening === req) state.opening = null
      })
    state.opening = req
    return req.promise
  }

  async function openFileNow(req) {
    const { rootDir, path: absPath, options } = req
    if (options.refresh && state.path !== absPath) return false
    const file = await transport.readFile(rootDir, absPath)
    if (state.opening !== req || state.disposed) return false

    const sameFile = state.path === file.path && state.text != null
    if (options.refresh && sameFile && hasLocalEdits()) {
      state.pendingDisk = { content: file.content, hash: file.hash }
      clearTimeout(state.saveTimer)
      showConflictBanner(t('conflict.unsaved'))
      return false
    }
    if (state.path && !sameFile && (state.saving || hasLocalEdits())) {
      await save({ quiet: true })
      if (state.opening !== req || state.disposed) return false
      if (hasLocalEdits()) {
        toast(t('toast.resolveFirst'), 'err')
        return false
      }
    }

    const prevInfo = await transport.acquirePreview(rootDir, file.path).catch(() => null)
    if (state.opening !== req || state.disposed) return false

    if (!options.refresh) closeQuotePopover()
    clearTimeout(state.dirtyTimer)
    clearTimeout(state.saveTimer)
    state.loading = true
    try {
      state.root = rootDir
      state.path = file.path
      state.rel = file.rel
      state.name = file.name
      state.baseHash = file.hash
      state.savedText = file.content
      state.text = file.content
      state.pendingDisk = null
      state.readOnly = file.readOnly || null
      state.selected = null
      state.selectedInfo = null
      state.pageDraft = false
      state.pageStale = false
      state.previewUrl = prevInfo?.previewUrl || null
      state.previewRoot = prevInfo?.previewRoot || ''
      previewExpired = false
      previewNeedsRefresh = false
      previewRefreshSeq += 1
      activeEdit = null
      if (!sameFile) {
        clearUndo()
        realigns = 0
        lastY = 0
        restoreY = null
      } else {
        restoreY = options.keepScroll !== false ? lastY : 0
      }

      if (state.previewUrl) {
        loadFrame(state.previewUrl)
      } else {
        dropPort()
        frame = null
        editorHost.replaceChildren(el('div', { class: 'rht-page-card' }, el('p', {}, t('preview.unavailable'))))
        showNotice()
      }
      loadSource(file.content)
      transport.setWatchedPaths([file.path])
    } finally {
      state.loading = false
    }

    setDirty(false)
    hideBanner()
    if (file.readOnly) showBanner([el('span', {}, t('file.notUtf8'))], 'warn')
    fnameEl.textContent = file.name
    selInfoEl.hidden = true
    refreshLabels()
    setStatus('')
    touchRecent(file)
    if (state.outlineOpen) renderOutline()
    return true
  }

  function clearWatch() {
    transport.setWatchedPaths([])
    transport.releasePreview()
    dropPort()
    if (frame) {
      try {
        frame.src = 'about:blank'
      } catch {}
      frame.remove()
      frame = null
    }
    frameReady = false
    activeEdit = null
    state.pageDraft = false
    previewExpired = false
    previewNeedsRefresh = false
    previewRefreshSeq += 1
    closeQuotePopover()
    closeModal()
  }

  async function handleSwitchToT3Preview() {
    await flushSave()
    onToggleT3Preview?.()
  }

  // ---- External file events from background server ----
  const offEvents = transport.onEvent((ev) => {
    if (state.disposed || !state.path) return
    if (ev.type === 'resync') {
      void openFile(state.root, state.path, { refresh: true, keepScroll: true })
      return
    }
    if (ev.type === 'preview-expired') {
      previewExpired = true
      if (!state.loading) {
        const forPath = state.path
        void transport
          .acquirePreview(state.root, forPath)
          .then((prevInfo) => {
            if (state.disposed || state.path !== forPath || !prevInfo?.previewUrl) return
            state.previewUrl = prevInfo.previewUrl
            state.previewRoot = prevInfo.previewRoot || ''
            previewExpired = false
            if (state.pageAway && !state.sourceOpen) void refreshPreview({ keepScroll: true })
          })
          .catch(() => {})
      }
      return
    }
    if (ev.path !== state.path) return
    if (ev.type === 'file-removed') {
      clearTimeout(state.saveTimer)
      state.pendingDisk = { content: '', hash: null }
      showBanner(
        [
          el('span', {}, t('file.removed')),
          el('div', { class: 'rht-spacer' }),
          el('button', { type: 'button', class: 'rht-btn primary', onclick: () => void save({ force: true }) }, t('file.resave')),
        ],
        'warn',
      )
      return
    }
    if (ev.type === 'file-changed') {
      if (ev.hash === state.baseHash) return
      void (async () => {
        let nextContent = ev.content
        let nextHash = ev.hash
        let nextReadOnly = ev.readOnly || null
        if (ev.oversized || nextContent == null) {
          const full = await transport.readFile(state.root, state.path).catch(() => null)
          if (!full || state.path !== ev.path) return
          nextContent = full.content
          nextHash = full.hash ?? ev.hash
          nextReadOnly = full.readOnly || null
          if (nextHash === state.baseHash) return
        }
        if (hasLocalEdits()) {
          state.pendingDisk = { content: nextContent, hash: nextHash }
          clearTimeout(state.saveTimer)
          showConflictBanner(t('conflict.external'))
          return
        }
        const prevText = state.text ?? ''
        const changedRange = getPrefs().autoFlash !== false ? computeChangedLineRange(prevText, nextContent) : null
        state.text = nextContent
        state.savedText = nextContent
        state.baseHash = nextHash
        state.pendingDisk = null
        state.readOnly = nextReadOnly
        setDirty(false)
        hideBanner()
        if (state.readOnly) showBanner([el('span', {}, t('file.notUtf8'))], 'warn')
        loadSource(nextContent)
        if (state.outlineOpen) renderOutline()
        void refreshPreview({ keepScroll: true })
        editorHost.classList.remove('synced')
        void editorHost.offsetWidth
        editorHost.classList.add('synced')
        toast(t('toast.synced'))
        if (changedRange) {
          setTimeout(() => {
            if (!state.disposed && state.path === ev.path && !state.loading) {
              void locate('', changedRange)
            }
          }, 360)
        }
      })()
    }
  })

  // ---- Panel-scoped keyboard shortcuts ----
  overlayRoot.addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing || e.keyCode === 229) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod || e.altKey) return
      const k = e.key.toLowerCase()
      if (k === 'l') {
        e.preventDefault()
        e.stopPropagation()
        void openQuotePopover()
      } else if (k === 's') {
        e.preventDefault()
        e.stopPropagation()
        void save()
      } else if (k === 'p') {
        e.preventDefault()
        e.stopPropagation()
        void openPicker()
      } else if (k === 'e' && !state.sourceOpen) {
        e.preventDefault()
        e.stopPropagation()
        setMode(state.mode === 'edit' ? 'interact' : 'edit')
      } else if (k === 'w') {
        e.preventDefault()
        e.stopPropagation()
        void onCloseSurface?.()
      }
    },
    true,
  )

  applyPrefs()

  function dispose() {
    if (state.disposed) return
    state.disposed = true
    clearTimeout(state.saveTimer)
    clearTimeout(state.dirtyTimer)
    clearTimeout(undoTimer)
    clearTimeout(sourceFlashTimer)
    window.removeEventListener('message', onMessage)
    offEvents?.()
    themeObserver?.disconnect()
    themeObserver = null
    clearWatch()
    cmView?.destroy()
    cmView = null
    overlayRoot.remove()
  }

  return {
    el: overlayRoot,
    state,
    openFile,
    openPicker,
    openQuotePopover,
    openQuoteWith,
    closeQuotePopover,
    locate,
    flushSave,
    clearWatch,
    onHostReattached,
    applyPrefs,
    resolveTheme,
    toast,
    dispose,
  }
}
