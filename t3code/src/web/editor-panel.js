// Self-contained, container-scoped RightHTML visual + source editor panel for T3 Code.
// Reuses RightHTML's byte-preserving html-core, preview-runtime (served via the
// extension's on-demand ephemeral loopback listener), CodeMirror 6 (mounted inside
// a ShadowRoot so zero <style> tags leak into T3's <head>), and native T3 composer chips.
import { EditorView, basicSetup } from 'codemirror'
import { Annotation, Compartment, EditorState, StateEffect, StateField, Transaction } from '@codemirror/state'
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
import { blockInfo, nameOf, planBlockEdit, planElementEdit, rememberHint, uiMessage, wordsOf } from '../../../web/src/block-edits.js'
import { diffView, lineChanges, lineDiff } from '../../../web/src/diff.js'
import { fuzzy, pickRows } from '../../../web/src/filelist.js'
import { fileName } from '../../../web/src/filename.js'
import { headingAt, headings } from '../../../web/src/headings.js'
import { createEditHistory } from '../../../web/src/history.js'
import { mergeEdits } from '../../../web/src/merge.js'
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

// T3 Code's own view of the file: a window with its side panel.
function iconPanel() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  s.setAttribute('viewBox', '0 0 24 24')
  s.setAttribute('width', '15')
  s.setAttribute('height', '15')
  s.innerHTML = '<g fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M14 5v14"/></g>'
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

export const fuzzyScore = fuzzy

// A change of the source view's text that comes from the panel, not from typing there.
const fromOutside = Annotation.define()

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
    overwriteAfter: null,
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
  const history = createEditHistory()
  let undoToast = null
  let undoTimer = 0
  let refusedAt = 0
  let hintedAt = 0

  let draft = null // { loc, items }, or { loc, changes } from a field of the properties panel: what is typed in the page so far
  let pageNote = null // { text, action: [label, run] }: why the page cannot be edited now
  // Text that could not be saved when its file was left (a conflict, a full disk), by
  // path. It is there again when the file is opened.
  const kept = new Map() // path -> { root, text, savedText, baseHash }
  let review = null // the open conflict view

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

  let noticeBanner = null // { text, actions, kind }
  let messageBanner = false

  // ---- DOM Shell (completely scoped inside overlayRoot) ----
  const overlayRoot = el('div', {
    class: 'rht-overlay',
    'data-righthtml-overlay': 'true',
    'data-keybinding-capture': 'true',
  })

  const fnameEl = el('span', { class: 'rht-fname' }, t('file.open'))
  const saveText = el('span', { class: 'rht-save-text' })
  const saveEl = el('span', { class: 'rht-save', role: 'status', 'data-state': '' }, el('i', { 'aria-hidden': 'true' }), saveText)
  const selInfoEl = el('span', { class: 'rht-selinfo', hidden: true })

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
      'aria-label': t('mode.interacting'),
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
      'aria-label': t('outline'),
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
      'aria-label': t('source.view'),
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
      title: t('t3.previewModeHint'),
      'aria-label': t('t3.previewModeHint'),
      onclick: () => void handleSwitchToT3Preview(),
    },
    iconPanel(),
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
    saveEl,
    el('div', { class: 'rht-spacer' }),
    selInfoEl,
    btnQuote,
    btnMode,
    btnOutline,
    btnSource,
    btnPreview,
    btnSettings,
  )
  const modeText = el('span', {}, t('mode.interacting'))
  const modeBack = el('span', {}, t('mode.back'))
  const modeBar = el(
    'div',
    { class: 'rht-modebar', hidden: true },
    modeText,
    el('button', { type: 'button', class: 'rht-btn ghost', onclick: () => setMode('edit') }, modeBack, el('kbd', {}, `${MOD}E`)),
  )
  const bannerEl = el('div', { class: 'rht-banner', hidden: true })
  const shadeEl = el('div', { class: 'rht-shade', hidden: true, onclick: () => dismissOutline() })
  const outlineEl = el('nav', { class: 'rht-outline', 'aria-label': t('outline.aria'), hidden: true })
  const editorHost = el('div', { class: 'rht-editor' })
  const sourceHost = el('div', { class: 'rht-source', hidden: true })
  const stageEl = el('main', { class: 'rht-stage' }, editorHost, sourceHost)
  const bodyEl = el('div', { class: 'rht-body' }, outlineEl, shadeEl, stageEl)
  const toastHost = el('div', { class: 'rht-toasts', role: 'status' })
  const shellEl = el('div', { class: 'rht-shell' }, headerBar, modeBar, bannerEl, bodyEl, toastHost)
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
    setSave(saveEl.dataset.state)
    modeText.textContent = t('mode.interacting')
    modeBack.textContent = t('mode.back')
    btnQuote.title = `${t('ai.edit')} (${MOD}L)`
    btnQuote.setAttribute('aria-label', t('ai.edit'))
    const qSpan = btnQuote.querySelector('span')
    if (qSpan) qSpan.textContent = t('ai.edit')
    btnMode.title = state.mode === 'interact' ? t('mode.toEdit') : t('mode.toInteract')
    btnOutline.title = t('outline')
    btnSource.title = state.sourceOpen ? t('source.back') : t('source.view')
    btnPreview.title = t('t3.previewModeHint')
    const pSpan = btnPreview.querySelector('span')
    if (pSpan) pSpan.textContent = t('t3.previewMode')
    btnSettings.title = t('settings')
    btnSettings.setAttribute('aria-label', t('settings'))
    if (state.selected) showSelection(state.selected, state.selectedInfo)
    if (state.outlineOpen) renderOutline()
    showNotice()
    if (frameReady) sendUi()
  }

  if (typeof MutationObserver !== 'undefined') {
    themeObserver = new MutationObserver(() => {
      if (getPrefs().theme === 'system') applyPrefs()
    })
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
  }

  // ---- Save state, Banner, Toast ----
  // '' | 'unsaved' | 'saving' | 'saved' (goes by itself) | 'failed' (the bar below says why)
  let saveTimer = 0
  function setSave(kind) {
    clearTimeout(saveTimer)
    const key = { unsaved: 'unsaved', saving: 'status.saving', saved: 'status.saved' }[kind]
    saveEl.dataset.state = kind
    saveText.textContent = key ? t(key) : ''
    saveEl.title = kind === 'failed' ? t('unsaved') : saveText.textContent
    if (kind === 'saved') saveTimer = setTimeout(() => setSave(''), 1500)
  }

  function setDirty(on) {
    state.dirty = !!on
    const now = saveEl.dataset.state
    if (on ? now !== 'failed' && now !== 'saving' : now === 'unsaved' || now === 'failed') setSave(on ? 'unsaved' : '')
  }

  const button = (label, onclick, kind = 'secondary', attrs = {}) => el('button', { type: 'button', class: `rht-btn ${kind}`, onclick, ...attrs }, label)

  // `actions`: buttons, kept together when the bar wraps
  function renderBanner({ text, actions = [], kind = '' }) {
    passFocus(bannerEl)
    bannerEl.className = kind ? `rht-banner ${kind}` : 'rht-banner'
    bannerEl.replaceChildren(el('span', {}, text), el('div', { class: 'rht-banner-acts' }, actions))
    bannerEl.hidden = false
  }

  function showBanner(text, actions = [], kind = '') {
    messageBanner = true
    renderBanner({ text, actions, kind })
  }

  function hideBanner() {
    messageBanner = false
    review?.close()
    if (noticeBanner) renderBanner(noticeBanner)
    else {
      passFocus(bannerEl)
      bannerEl.hidden = true
    }
  }

  function setNoticeBanner(text, actions = [], kind = '') {
    noticeBanner = text ? { text, actions, kind } : null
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
    takeDraft()
    editEnded()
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
    pageNote = null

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
    const focused = frame !== null && document.activeElement === frame
    editorHost.replaceChildren(f)
    frame = f
    if (focused) f.focus({ preventScroll: true }) // ⌘Z and the like go on working
    showNotice()
  }

  function note(text, action = null) {
    pageNote = text ? { text, action } : null
    showNotice()
  }

  function showNotice() {
    const name = state.name || ''
    const btn = (act, label, onclick, kind) => button(label, onclick, kind, { 'data-act': act })
    if (consent && consent.frame === frame && frame) {
      setNoticeBanner(
        t('edit.consent', { name }),
        [
          btn('cancel', t('edit.cancel'), () => cancelConsent({ fromUser: true }), 'ghost'),
          btn('block', t('edit.blockScripts'), blockScripts, 'secondary'),
          btn('allow', t('edit.allowFile'), allowScripts, 'primary'),
        ],
        'warn',
      )
    } else if (pageNote) {
      const { text, action } = pageNote
      setNoticeBanner(text, action ? [btn('note', action[0], action[1], 'primary')] : [], 'warn')
    } else if (frame && state.noScripts && state.scripted) {
      setNoticeBanner(t('preview.noScripts', { name }), [btn('run-scripts', t('preview.runScripts'), runScripts, 'secondary')])
    } else {
      setNoticeBanner(null)
    }
  }

  // `run`: what to do once allowed, when it is not a text edit; `refuse`: when not.
  function askConsent(loc, { run = null, refuse = null } = {}) {
    if (document.activeElement !== frame) return refuse?.()
    consent?.refuse?.()
    consent = { loc, frame, path: state.path, run, refuse }
    showNotice()
  }

  function cancelConsent({ fromUser = false } = {}) {
    if (!consent) return
    const { path: p, refuse } = consent
    consent = null
    refuse?.()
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
    consent = null
    showNotice()
    if (!c) return
    const open = c.frame === frame && c.path === state.path && activeEdit === null && canReadPreview()
    const free = state.mode === 'edit' && !state.sourceOpen && !state.readOnly && !state.pendingDisk
    if (!open || !free || (!c.run && !describeLoc(c.loc)?.editable)) return c.refuse?.()
    declined.delete(c.path)
    allowed.add(c.path)
    frame.focus()
    if (c.run) c.run()
    else beginEdit(c.loc)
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
      note(null)
      return true
    }
    if (++realigns > 3) {
      note(t('preview.stale'), [t('preview.reload'), () => ((realigns = 0), void openFile(state.root, state.path, { refresh: true, keepScroll: true }))])
      return false
    }
    if (state.saving || hasLocalEdits()) {
      if (unlocked()) void save({ quiet: true })
      else if (!state.saving) note(t('preview.saveToShow'), [t('preview.save'), () => void save()])
    } else {
      void openFile(state.root, state.path, { refresh: true, keepScroll: true })
    }
    return false
  }

  function onSaved() {
    if (state.pageStale && !state.pageAway && !hasLocalEdits() && state.previewUrl) refreshPreview()
  }

  // ---- Undo and redo of finished edits (see web/src/editor.js) ----
  const TOAST_MS = 8000

  // A control that has the focus is about to go: the keys go on in the page.
  function passFocus(from) {
    const at = document.activeElement
    if (at && from?.contains(at)) frame?.focus({ preventScroll: true })
  }

  function hideUndo() {
    clearTimeout(undoTimer)
    passFocus(undoToast)
    undoToast?.remove()
    undoToast = null
  }

  // A message with something to do about it: [label, what it does] for each action.
  function offer(text, ...actions) {
    hideUndo()
    undoToast = el('div', { class: 'rht-toast undo' }, el('span', {}, text))
    for (const [label, run] of actions) {
      undoToast.append(
        el('button', { type: 'button', onpointerdown: (e) => e.preventDefault(), onmousedown: (e) => e.preventDefault(), onclick: () => (hideUndo(), run()) }, label),
      )
    }
    toastHost.append(undoToast)
    undoTimer = setTimeout(hideUndo, TOAST_MS)
  }

  // Typed text that did not go in: back into its element as an open edit, or, where that is
  // not as it was any more, to the clipboard.
  function putBack(items, index = indexFor().index) {
    const words = wordsOf(items, index)
    const run = async () => {
      frame?.focus()
      if ((await ask('restore-edit', {}, 700)) || !words) return
      if (await copyText(words)) return toast(t('undo.restoreCopied'), 'ok')
      offer(t('undo.dropped'), putBack(items, index)) // no clipboard: it can be tried again
      clearTimeout(undoTimer)
    }
    return [t('undo.restore'), run]
  }

  const undoAction = () => [t('undo.action'), () => undo()]

  function remember(kind, before, after, more = {}) {
    if (before === after) return
    history.push({ kind, before, after, ...more })
    const key = { remove: 'undo.removed', copy: 'undo.copied', up: 'undo.moved', down: 'undo.moved', took: 'undo.took', kept: 'undo.kept' }[kind] ?? 'undo.edited'
    offer(t(key, { name: more.name ?? '' }), undoAction())
  }

  function clearUndo() {
    history.clear()
    hideUndo()
  }

  function undo(redo = false) {
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    const edit = history.step(redo, state.text)
    if (!edit) return hideUndo()
    if (edit === 'changed') {
      hideUndo()
      return toast(t('undo.changed'), 'err')
    }
    const from = state.text
    state.text = redo ? edit.after : edit.before
    const live = frame && frameReady && !state.pageAway && !state.pageStale
    const follow = redo ? edit.patch : edit.revert
    const { index } = indexFor()
    const e = edit.kind === 'text' ? index.byLoc.get(edit.loc) : null
    if (follow && live) {
      send(follow.type ?? 'patch', follow)
    } else if (e && live) {
      const delta = state.text.length - from.length
      const html = instrumentRange(state.text, e.innerStart, e.innerEnd, index, { root: state.previewRoot })
      send('reloc', { from: e.innerEnd - delta, delta, inner: { loc: edit.loc, html } })
    } else {
      state.pageStale = true // reloaded once the text is saved (onSaved)
    }
    if (state.sourceOpen) updateSource()
    scheduleDirtyCheck()
    void save({ quiet: true })
    if (redo) offer(t('undo.redone'), undoAction())
    else offer(t('undo.undone'), [t('undo.redo'), () => undo(true)])
  }

  // ---- Ending what is being typed ----
  // The page is asked to end the edit before a save, a switch or a conflict view; if it
  // does not answer, or is gone already, the last draft it sent is taken instead.
  async function finish() {
    if (!state.pageDraft) return void endUntypedEdit()
    if (canReadPreview() && overlayRoot.isConnected) await ask('finish', {}, 700)
    takeDraft()
  }

  function takeDraft() {
    const d = draft
    draft = null
    if (!d) return
    if (d.changes ? activeEdit !== null : d.loc !== activeEdit) return
    activeEdit = null
    state.pageDraft = false
    if (d.changes) writeElement(d)
    else commitVisualEdit(d.loc, d.items)
    settleDisk()
  }

  // The edit is over (written, dropped or refused).
  function editEnded() {
    activeEdit = null
    state.pageDraft = false
    draft = null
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

  // `live`: the page is there and waits for the answer (not so for a draft taken later).
  function commitVisualEdit(loc, items, { live = false } = {}) {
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
      const said = err instanceof EditError ? t('edit.refused', { msg: err.message }) : String(err)
      if (!live) return toast(said, 'err'), refreshPreview()
      // what was typed can be had back, to change it or to copy it
      restoreElement(loc)
      send('edit-unwritten', { loc })
      offer(said, putBack(items, index))
      return clearTimeout(undoTimer) // it stays until it is taken, or something else is said
    }
    if (after === before) return
    remember('text', before, after, { loc, name: nameOf(t, e.tag, e.node) })
    const delta = after.length - before.length
    state.text = after
    const next = indexFor(after)
    const innerEnd = e.innerEnd + delta
    const html = instrumentRange(after, e.innerStart, innerEnd, next.index, { root: state.previewRoot })
    send('reloc', { from: e.innerEnd, delta, inner: { loc, html } })
    scheduleDirtyCheck()
  }

  // An element's own tag, attributes or style, or the whole element removed, copied or
  // moved (see web/src/editor.js, editElement).
  function editElement(m) {
    const reply = (data = {}) => send('block-reply', { id: m.id, ok: false, info: elementInfo(m.loc), ...data })
    if (m.trusted !== true) return refuseForged(), reply()
    if (state.readOnly) return toast(t('file.readOnly'), 'err'), reply()
    if (!canReadPreview() || state.mode !== 'edit' || state.sourceOpen) return toast(t('preview.stale'), 'err'), reply()
    if (!unlocked()) return askConsent(m.loc, { run: () => editElement(m), refuse: reply })
    reply({ ok: writeElement(m) })
  }
  // Returns whether it was possible (a change of nothing is).
  function writeElement(m) {
    const before = state.text
    const { index } = indexFor(before)
    const node = index.byLoc.get(m.loc)?.node
    let done
    try {
      done = (m.action ? planElementEdit : planBlockEdit)(before, index, m, { root: state.previewRoot })
    } catch (err) {
      toast(err instanceof EditError ? t('edit.refused', { msg: err.message }) : String(err), 'err')
      return false
    }
    if (done) {
      const { patch, revert } = done
      state.text = done.after
      remember(m.action ?? 'block', before, done.after, { loc: m.loc, name: nameOf(t, done.tag, node), patch, revert })
      send(patch.type ?? 'patch', patch)
      scheduleDirtyCheck()
      settleDisk()
    }
    return true
  }
  const elementInfo = (loc) => blockInfo(indexFor().index, loc, { locked: !unlocked(), readOnly: !!state.readOnly })

  function sendUi() {
    const css = getComputedStyle(overlayRoot)
    send('ui', uiMessage(t, (name) => css.getPropertyValue(`--rht-${name}`)))
  }

  function saveFromPage() {
    if (unlocked()) return void save()
    if (!hasLocalEdits() && !state.saving) return setSave('saved')
    if (Date.now() - hintedAt < 3000) return
    hintedAt = Date.now()
    toast(t('save.outsidePage'))
  }

  // What is selected and where: "p.note · line 47".
  function showSelection(selEl, info) {
    if (state.sourceOpen) return
    selInfoEl.hidden = !selEl || state.mode !== 'edit'
    if (!selEl) return
    const locked = info?.editable && !unlocked() && declined.has(state.path) ? ` · ${t('sel.editHintLocked')}` : ''
    selInfoEl.textContent = `${selEl.label} · ${info ? t('sel.lines', { lines: info.lines }) + locked : t('sel.generated')}`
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
        sendUi()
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
        markHeading(m.heading ?? null)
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
        // a click, or text dragged over: no word about what cannot be edited
        const quiet = m.via !== 'explicit' && m.via !== 'format'
        const refuse = (reason) => m.via !== 'click' && send('edit-refused', { loc: m.loc, reason })
        if (state.pageStale) {
          if (!quiet) toast(t('preview.stale'), 'err')
          refuse('stale')
          break
        }
        const resolved = resolveEditCandidate(m)
        if (resolved.staleTag) break
        const { loc, info } = resolved
        if (state.readOnly) {
          if (!quiet) toast(t('file.readOnly'), 'err')
          refuse('readOnly')
        } else if (!info?.editable) {
          if (!quiet || m.words === true) toast(t('edit.notText'))
          refuse('notText')
        } else if (!unlocked()) {
          if (!quiet || (m.via === 'click' && !declined.has(state.path))) askConsent(loc)
          refuse('locked')
        } else {
          beginEdit(loc)
        }
        break
      }
      case 'block-info':
        if (bound) send('block-reply', { id: m.id, ok: true, info: canReadPreview() ? elementInfo(m.loc) : null })
        break
      case 'block-edit':
      case 'element-edit':
        if (bound) editElement(m)
        else refuseForged()
        break
      case 'hint-seen':
        rememberHint()
        break
      case 'edit-denied':
        toast(t(['ambiguous', 'container', 'fixed'].includes(m.reason) ? `edit.${m.reason}` : 'edit.generated'), '', 4200)
        break
      case 'edit-dirty':
        if (bound && activeEdit !== null && m.loc === activeEdit) {
          state.pageDraft = true
          setDirty(true)
        }
        break
      case 'edit-draft':
        if (bound && unlocked() && m.trusted === true && activeEdit !== null && m.loc === activeEdit) draft = { loc: m.loc, items: m.items }
        break
      case 'field-dirty':
        // typing in a field of the properties panel, not written yet
        if (bound && activeEdit === null) {
          state.pageDraft = m.on === true
          const d = m.on && m.draft?.trusted === true && unlocked() && !state.readOnly ? m.draft : null
          draft = d && Number.isInteger(d.loc) && d.changes ? { loc: d.loc, changes: d.changes } : null
          if (state.pageDraft) setDirty(true)
          else scheduleDirtyCheck(), settleDisk()
        }
        break
      case 'edit-cancel':
        if (bound && activeEdit !== null && m.loc === activeEdit) {
          editEnded()
          if (m.dropped) offer(t('undo.dropped'), putBack(m.items))
          scheduleDirtyCheck()
          settleDisk()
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
            editEnded()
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
        editEnded()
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
        commitVisualEdit(m.loc, m.items, { live: true })
        settle()
        scheduleDirtyCheck()
        settleDisk()
        break
      }
      case 'finished':
        waiting.get(m.id)?.(m.ok !== false)
        waiting.delete(m.id)
        break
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
        // Strict allowlist of keys forwarded from the iframe; none goes on to T3 Code itself
        if (!bound || m.trusted !== true || !frameReady || !pressedInPage()) break
        if (m.key === 's') saveFromPage()
        else if (m.key === 'p') void openPicker()
        else if (m.key === 'e' && !state.pageAway) setMode(state.mode === 'edit' ? 'interact' : 'edit')
        else if (m.key === 'z' && unlocked() && !state.sourceOpen) undo(m.shift)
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
    showMode()
  }

  // Interact mode has its own line under the header: why clicks do not edit, and the way
  // back. The button steps back in source view.
  function showMode() {
    const interact = state.mode === 'interact'
    btnMode.classList.toggle('on', interact)
    btnMode.setAttribute('aria-pressed', String(interact))
    btnMode.title = interact ? t('mode.toEdit') : t('mode.toInteract')
    btnMode.hidden = state.sourceOpen
    modeBar.hidden = !interact || state.sourceOpen
    showSelection(state.selected, state.selectedInfo)
  }

  async function refreshPreview({ keepScroll = true, reacquire = false } = {}) {
    editEnded()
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
        editorHost.replaceChildren(unavailableCard())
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

  const unavailableCard = () =>
    el('div', { class: 'rht-page-card' }, el('p', {}, t('preview.unavailable')), button(t('preview.openSource'), () => void toggleSource(true), 'primary'))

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
    // The page went away with whatever was being typed in it: that is written first.
    takeDraft()
    if (hasLocalEdits() && !state.pendingDisk) reloadSaved()
    else void refreshPreview({ keepScroll: true })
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
          if (u.docChanged || u.selectionSet) queueMicrotask(showCursor)
          if (!u.docChanged || u.transactions.some((tr) => tr.annotation(fromOutside))) return
          state.text = applySourceChanges(state.text ?? '', u)
          cmEdited = true
          scheduleDirtyCheck()
        }),
      ],
    })
  }

  // Where the cursor is, in the header and the outline.
  function showCursor() {
    if (!cmView || !state.sourceOpen) return
    const { head } = cmView.state.selection.main
    const line = cmView.state.doc.lineAt(head)
    selInfoEl.hidden = false
    selInfoEl.textContent = t('source.at', { line: line.number, col: head - line.from + 1 })
    if (state.outlineOpen) markHeading(headingAt(outlineItems, sourceOffset(cmView.state.doc, head, indexFor().starts)))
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

  // The same file with other content: only the lines that differ change, so the cursor,
  // the place and the undo history stay.
  function updateSource() {
    if (!cmView || cmLoadedPath !== state.path) return loadSource(state.text ?? '')
    const changes = lineChanges(cmView.state.doc.toString(), cmView.state.toText(state.text ?? '').toString())
    if (changes.length) cmView.dispatch({ changes, annotations: [fromOutside.of(true), Transaction.addToHistory.of(false)] })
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
      const ended = finish()
      if (state.pageDraft) await ended
      if (state.sourceOpen) return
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
    btnSource.title = state.sourceOpen ? t('source.back') : t('source.view')
    showMode()
    showCursor()
  }

  // ---- Outline: a rail in a wide panel, a drawer over the page in a narrow one ----
  let outlineItems = []
  let readingAt = null // the location of the heading being read
  const narrow = () => (shellEl.clientWidth || 0) <= 700

  function markHeading(loc) {
    readingAt = loc
    for (const b of outlineEl.querySelectorAll('.rht-ol-item')) {
      if (Number(b.dataset.loc) === loc) b.setAttribute('aria-current', 'location')
      else b.removeAttribute('aria-current')
    }
  }

  async function goToHeading(loc) {
    markHeading(loc)
    if (state.sourceOpen) {
      const ln = lineOf(indexFor().starts, loc)
      revealSourceLines(ln, ln)
      return dismissOutline(() => cmView?.focus())
    }
    send('select-loc', { loc, scroll: true })
    dismissOutline(() => frame?.focus())
  }

  function renderOutline() {
    if (!state.outlineOpen || state.text == null) return
    outlineItems = headings(indexFor().index)
    outlineEl.replaceChildren(
      el(
        'div',
        { class: 'rht-ol-head' },
        el('span', {}, t('outline')),
        el('button', { type: 'button', class: 'rht-btn ghost icon rht-ol-close', title: `${t('close')} (Esc)`, 'aria-label': t('close'), onclick: () => dismissOutline() }, iconClose()),
      ),
      ...(outlineItems.length
        ? outlineItems.map((it) =>
            el('button', { type: 'button', class: 'rht-ol-item', style: `padding-left: ${10 + it.depth * 12}px`, title: it.text, 'data-loc': it.loc, onclick: () => void goToHeading(it.loc) }, it.text),
          )
        : [el('div', { class: 'rht-ol-none' }, t('outline.none'))]),
    )
    markHeading(readingAt)
  }

  function toggleOutline(show = !state.outlineOpen) {
    state.outlineOpen = !!show
    outlineEl.hidden = !state.outlineOpen
    shadeEl.hidden = !state.outlineOpen
    btnOutline.classList.toggle('on', state.outlineOpen)
    btnOutline.setAttribute('aria-pressed', String(state.outlineOpen))
    if (!state.outlineOpen) return
    renderOutline()
    if (canReadPreview()) send('where')
    if (narrow()) (outlineEl.querySelector('[aria-current]') ?? outlineEl.querySelector('.rht-ol-item'))?.focus()
  }

  // Put the drawer away (a rail stays) and go back to where the person was.
  function dismissOutline(focus = () => btnOutline.focus()) {
    if (!state.outlineOpen || !narrow()) return
    toggleOutline(false)
    focus()
  }

  outlineEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      return dismissOutline()
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...outlineEl.querySelectorAll('.rht-ol-item')]
    const at = all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)
    all[Math.max(0, Math.min(all.length - 1, at))]?.focus()
  })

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
    const errorEl = el('div', { class: 'rht-qp-error', id: 'rht-qp-error', role: 'alert', hidden: true })
    const addBtn = el('button', { type: 'button', class: 'rht-btn primary', onclick: () => void submit('insert') }, t('quote.add'), el('kbd', {}, '↵'))
    const sendBtn = el(
      'button',
      { type: 'button', class: 'rht-btn ghost weak', onclick: () => void submit('send') },
      iconSend(),
      t('quote.send'),
      el('kbd', {}, `${MOD}↵`),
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

    // Where it goes: a menu of the main chat and the side chats, shown once there is a choice.
    let targetBtn = null
    let targetMenu = null
    let syncTargetBtn = () => {}
    const sameTarget = (a, b) => !!a && !!b && a.threadKey === b.threadKey
    const targetName = (tgt) => {
      if (!tgt?.isSideChat) return t('t3.targetMainChat')
      if (tgt.canStage === false) return t({ deleted: 't3.targetDeleted', 'read-only': 't3.targetReadOnly' }[tgt.unavailableReason] ?? 't3.targetClosed')
      const title = (tgt.title || '').trim()
      return title ? `${t('t3.targetSideChat')} · ${title}` : t('t3.targetSideChat')
    }
    function closeTargets(refocus = true) {
      if (!targetMenu) return
      targetMenu.remove()
      targetMenu = null
      targetBtn.setAttribute('aria-expanded', 'false')
      if (refocus) input.focus({ preventScroll: true })
    }
    function openTargets() {
      if (targetMenu) return closeTargets()
      if (addBtn.disabled) return
      targets = getAvailableTargets?.() || []
      if (!targets.length) return
      const choose = (tgt) => {
        selectedTarget = tgt
        setQuoteTarget?.(tgt.ref)
        clearError()
        closeTargets()
        syncTargetBtn()
        place()
      }
      targetMenu = el(
        'div',
        { class: 'rht-menu', role: 'menu', 'aria-label': t('t3.targetPick') },
        targets.map((tgt) =>
          el('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(sameTarget(tgt, selectedTarget)), title: targetName(tgt), onclick: () => choose(tgt) }, el('i', { 'aria-hidden': 'true' }), el('span', {}, targetName(tgt))),
        ),
      )
      targetMenu.addEventListener('keydown', (e) => {
        const all = [...targetMenu.children]
        const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
        if (step) {
          e.preventDefault()
          all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus()
        } else if (e.key === 'Escape' || e.key === 'Tab') {
          e.preventDefault()
          e.stopPropagation()
          closeTargets()
        }
      })
      targetBtn.after(targetMenu)
      targetBtn.setAttribute('aria-expanded', 'true')
      ;(targetMenu.querySelector('[aria-checked=true]') ?? targetMenu.firstElementChild).focus()
    }
    if (selectedTarget?.isSideChat || targets.length > 1) {
      targetBtn = el('button', { type: 'button', class: 'rht-qp-target', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: openTargets })
      syncTargetBtn = () => {
        const unavailable = selectedTarget?.canStage === false
        const name = targetName(selectedTarget)
        targetBtn.replaceChildren(el('span', {}, `${unavailable ? '⚠' : '↳'} ${name}`), el('span', { 'aria-hidden': 'true' }, '▾'))
        targetBtn.classList.toggle('side', !!selectedTarget?.isSideChat && !unavailable)
        targetBtn.classList.toggle('warn', unavailable)
        targetBtn.disabled = !(unavailable ? targets.length > 0 : targets.length > 1)
        targetBtn.title = name
        targetBtn.setAttribute('aria-label', `${t('t3.targetPick')}: ${name}`)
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
        el('div', { class: 'rht-qp-head-left' }, el('strong', {}, t('ai.edit')), targetBtn && el('div', { class: 'rht-qp-to' }, targetBtn)),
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
      clearError()
      sendBtn.classList.toggle('weak', !input.value.trim())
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
      // ⌘Enter sends from anywhere in the box; plain Enter elsewhere presses that control
      const direct = e.metaKey || e.ctrlKey
      if (e.key !== 'Enter' || e.shiftKey || (e.target !== input && !direct)) return
      e.preventDefault()
      e.stopPropagation()
      void submit(direct ? 'send' : 'insert')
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
      input.setAttribute('aria-describedby', 'rht-qp-error')
      place()
    }
    function clearError() {
      errorEl.hidden = true
      input.removeAttribute('aria-describedby')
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
      clearError()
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

  function openModal(title, bodyNode, { onclose = null, label = t('close') } = {}) {
    closeModal()
    const trigger = overlayRoot.contains(document.activeElement) ? document.activeElement : null
    const onKey = (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeModal()
      } else if (e.key === 'Tab') {
        // the focus goes round inside the dialog
        const all = [...dialog.querySelectorAll('button:not(:disabled):not([tabindex="-1"]), input, [tabindex="0"]')]
        const at = all.indexOf(document.activeElement)
        if (at === (e.shiftKey ? 0 : all.length - 1) || at < 0) {
          e.preventDefault()
          all.at(e.shiftKey ? -1 : 0)?.focus()
        }
      }
    }
    const close = () => {
      if (!backdrop.isConnected && modalClose !== close) return
      if (modalClose === close) modalClose = null
      backdrop.remove()
      window.removeEventListener('keydown', onKey, true)
      const back = trigger?.isConnected && trigger.getClientRects().length ? trigger : trigger && frame
      back?.focus({ preventScroll: true })
      onclose?.()
    }
    const dialog = el(
      'div',
      { class: 'rht-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el(
        'div',
        { class: 'rht-modal-head' },
        el('b', {}, title),
        el('button', { type: 'button', class: 'rht-btn ghost icon', title: `${label} (Esc)`, 'aria-label': label, onclick: close }, iconClose()),
      ),
      bodyNode,
    )
    const backdrop = el('div', { class: 'rht-modal-backdrop', 'data-keybinding-capture': 'true', onclick: (e) => e.target === backdrop && close() }, dialog)
    modalClose = close
    shellEl.append(backdrop)
    window.addEventListener('keydown', onKey, true)
    return close
  }

  // ---- Conflicts: the bar only leads to the two versions side by side ----
  function showConflictBanner(text) {
    showBanner(text, [button(t('banner.diff'), () => void openReview(), 'primary')], 'warn')
    review?.refresh(true)
  }

  const diffRows = (rows) =>
    el(
      'pre',
      { class: 'rht-diff', tabindex: '0' },
      rows.map((r) => el('div', { class: { '+': 'add', '-': 'del', gap: 'gap' }[r.t] ?? '' }, r.t === 'gap' ? '⋯' : `${r.t} ${r.s}`)),
    )
  const count = (key, n) => t(n === 1 ? `${key}One` : key, { n })

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      return false
    }
  }

  async function openReview() {
    if (review) return
    await finish() // what is being typed is one of the two versions
    if (!state.pendingDisk) return
    const body = el('div', { class: 'rht-review' })
    let seen = null
    function refresh(again = false) {
      if (!state.pendingDisk) return close()
      seen = state.pendingDisk
      const { rows, hunks } = diffView(seen.content, state.text)
      const mine = diffView(state.savedText, state.text).hunks
      const theirs = diffView(state.savedText, seen.content).hunks
      const choice = (label, note, onclick) => el('button', { type: 'button', class: 'rht-btn secondary rht-choice', onclick }, el('b', {}, label), el('span', {}, note))
      body.replaceChildren(
        ...[
          again ? el('div', { class: 'rht-review-note', role: 'status' }, t('diff.again')) : null,
          el(
            'div',
            { class: 'rht-review-legend' },
            el('span', { class: 'del' }, t('diff.disk')),
            el('span', { class: 'add' }, t('diff.mine')),
            el('span', {}, count('diff.legend', hunks)),
            button(t('diff.copyMine'), async () => toast(...((await copyText(state.text)) ? [t('diff.copied'), 'ok'] : [t('quote.failed', { msg: '' }), 'err'])), 'ghost'),
          ),
          diffRows(rows),
          el(
            'div',
            { class: 'rht-review-acts' },
            choice(t('diff.takeDisk'), count('diff.takeDiskNote', mine), takeDisk),
            choice(t('diff.keepMine'), count('diff.keepMineNote', theirs), keepMine),
          ),
        ].filter(Boolean),
      )
    }
    const shut = openModal(t('diff.title'), body, { onclose: () => (review = null) })
    const close = () => shut()
    async function takeDisk() {
      const mine = state.text
      close()
      if (await openFile(state.root, state.path, { keepScroll: true, discard: true })) remember('took', mine, state.text)
    }
    async function keepMine() {
      const theirs = seen.content
      await save({ overwrite: seen })
      if (!state.pendingDisk && state.text === state.savedText) remember('kept', theirs, state.text)
    }
    review = { refresh, close }
    refresh()
    body.querySelector('pre').focus()
  }

  // After both sides were kept: this side's edits as they now stand in the disk version.
  function showMerge(disk, merged) {
    const body = el('div', { class: 'rht-review' })
    const close = openModal(t('diff.mergedTitle'), body)
    body.append(
      el('div', { class: 'rht-review-legend' }, el('span', {}, t('diff.mergedNote'))),
      diffRows(diffView(disk, merged).rows),
      el(
        'div',
        { class: 'rht-review-acts end' },
        button(t('diff.mergedDrop'), () => (close(), state.text === merged && undo())),
        button(t('diff.mergedKeep'), () => close(), 'primary'),
      ),
    )
    body.querySelector('pre').focus()
  }

  async function openPicker(rootOverride, opts = {}) {
    const rootDir = rootOverride || state.root
    if (!rootDir) return
    const input = el('input', {
      class: 'rht-pick-input',
      placeholder: t('picker.placeholder'),
      'aria-label': t('picker.aria'),
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'rht-pick-list',
      'aria-autocomplete': 'list',
      autocomplete: 'off',
      spellcheck: 'false',
    })
    const errEl = el('div', { class: 'rht-pick-error', role: 'alert', hidden: true })
    const listEl = el('div', { class: 'rht-pick-list', id: 'rht-pick-list', role: 'listbox', 'aria-label': t('file.open') }, el('div', { class: 'rht-pick-none' }, t('picker.loading')))
    const picker = el('div', { class: 'rht-picker' }, input, errEl, listEl, el('div', { class: 'rht-pick-keys', 'aria-hidden': 'true' }, t('picker.keys')))
    const close = openModal(t('file.open'), picker)
    input.focus()

    let files = null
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
        errEl.textContent = t('picker.createFailed', { msg: err?.message || String(err) })
        errEl.hidden = false
      }
    }

    function render() {
      if (!files) return
      const rows = pickRows(files, input.value)
      sel = Math.max(0, Math.min(sel, rows.length - 1))
      const nodes = []
      let group = null
      rows.forEach(({ file, create, group: g }, i) => {
        if (g && g !== group) nodes.push(el('div', { class: 'rht-pick-group', role: 'presentation' }, t(`picker.${(group = g)}`)))
        const attrs = { type: 'button', id: `rht-pick-${i}`, role: 'option', tabindex: '-1', 'aria-selected': String(i === sel) }
        const dir = file?.rel.slice(0, file.rel.lastIndexOf('/') + 1)
        nodes.push(
          file
            ? el(
                'button',
                { class: 'rht-pick-item', title: file.rel, onclick: () => void pick(file.rel), ...attrs },
                el('span', { class: 'rht-pick-name' }, file.name),
                dir ? el('span', { class: 'rht-pick-rel' }, dir) : null,
                file.path === state.path ? el('span', { class: 'rht-pick-now' }, t('picker.current')) : null,
              )
            : el(
                'button',
                { class: 'rht-pick-item create', title: `${rootDir}/${create}`, onclick: () => void pick(create, true), ...attrs },
                el('span', { class: 'rht-pick-name' }, t('picker.create', { name: create })),
                el('span', { class: 'rht-pick-rel' }, t('picker.in', { dir: rootDir.split('/').pop() || rootDir })),
              ),
        )
      })
      if (!rows.length) nodes.push(el('div', { class: 'rht-pick-none' }, input.value.trim() ? t('picker.noMatch') : t('picker.typeToCreate')))
      listEl.replaceChildren(...nodes)
      input.setAttribute('aria-activedescendant', rows.length ? `rht-pick-${sel}` : '')
      listEl.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    }

    input.addEventListener('input', () => {
      sel = 0
      errEl.hidden = true
      render()
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        sel += e.key === 'ArrowDown' ? 1 : -1
        render()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        listEl.querySelector('[aria-selected=true]')?.click()
      }
    })

    async function load() {
      try {
        const res = await transport.listFiles(rootDir)
        const seen = new Set()
        const merged = []
        for (const r of state.recent) {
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
        listEl.replaceChildren(el('div', { class: 'rht-pick-none', role: 'alert' }, t('picker.readError', { msg: err?.message || String(err) }), ' ', button(t('picker.retry'), () => void load())))
      }
    }
    await load()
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

  // The file changed on disk while it has edits here. What is being typed is let finish
  // first (the page stays as it is meanwhile); then both are kept, or the person decides.
  function reconcile(disk, message) {
    state.pendingDisk = { ...disk, message }
    clearTimeout(state.saveTimer)
    settleDisk()
  }

  function settleDisk() {
    const disk = state.pendingDisk
    if (!disk || disk.hash == null || state.pageDraft || state.loading) return
    if (state.text === state.savedText) return void openFile(state.root, state.path, { refresh: true, keepScroll: true, discard: true })
    const merged = mergeEdits(state.savedText, state.text, disk.content)
    if (merged == null) return showConflictBanner(disk.message)
    state.pendingDisk = null
    state.savedText = disk.content
    state.baseHash = disk.hash
    state.text = merged
    hideBanner()
    clearUndo()
    state.pageStale = true
    if (state.sourceOpen) updateSource()
    history.push({ kind: 'merge', before: disk.content, after: merged })
    offer(t('undo.merged'), [t('undo.view'), () => showMerge(disk.content, merged)], undoAction())
    scheduleDirtyCheck()
    void save({ quiet: true })
  }

  async function save(opts = {}) {
    if (state.inflight) {
      if (opts.overwrite) state.overwriteAfter = opts.overwrite
      state.saveAgain = true
      return state.inflight
    }
    state.inflight = doSave(opts).finally(() => {
      state.inflight = null
    })
    await state.inflight
    if (state.saveAgain || state.overwriteAfter) {
      const overwrite = state.overwriteAfter
      state.saveAgain = false
      state.overwriteAfter = null
      if (!state.pendingDisk || overwrite) return save({ quiet: true, overwrite })
    }
  }

  // `overwrite`: the version on disk the person chose to write over. If the file has
  // changed again since, this is a conflict like any other.
  async function doSave({ quiet = false, overwrite = null } = {}) {
    if (!state.path || state.text == null || state.loading || state.readOnly) return
    clearTimeout(state.saveTimer)
    const content = state.text
    if (content === state.savedText && !overwrite) {
      setDirty(state.pageDraft)
      if (!quiet) setSave('saved')
      return
    }
    if (state.pendingDisk && !overwrite) return // the conflict bar is up: that comes first
    const forPath = state.path
    const conflictAtStart = state.pendingDisk
    state.saving = true
    setSave('saving')
    const failed = (msg) => {
      setSave('failed')
      showBanner(t('save.failed', { msg }), [button(t('save.retry'), () => void save(), 'primary')], 'warn')
    }
    try {
      const r = await transport.writeFile(state.root, forPath, content, { baseHash: overwrite ? (overwrite.hash ?? 'missing') : state.baseHash })
      if (state.path !== forPath) return
      if (r.ok) {
        state.baseHash = r.hash
        state.savedText = content
        if (!state.pendingDisk || state.pendingDisk === conflictAtStart) {
          state.pendingDisk = null
          hideBanner()
        }
        setSave('saved')
        setDirty(state.text !== state.savedText || state.pageDraft)
        onSaved()
        settleDisk() // the disk changed again while this save was on its way
      } else if (r.conflict && r.missing) {
        setSave('failed')
        fileRemoved(t('save.blockedMissing'))
      } else if (r.conflict) {
        let diskContent = r.diskContent ?? ''
        if (r.oversized) {
          const full = await transport.readFile(state.root, forPath).catch(() => null)
          if (state.path !== forPath) return
          if (full?.content != null) diskContent = full.content
        }
        setSave('failed')
        state.saving = false
        reconcile({ content: diskContent, hash: r.diskHash }, t('save.blockedChanged'))
      } else {
        failed(r.error || 'write failed')
      }
    } catch (err) {
      if (state.path === forPath) failed(err?.message || String(err))
    } finally {
      state.saving = false
    }
  }

  // The file is gone: writing it again is the person's call.
  function fileRemoved(text = t('file.removed')) {
    clearTimeout(state.saveTimer)
    state.pendingDisk = { content: '', hash: null }
    showBanner(text, [button(t('file.resave'), () => void save({ overwrite: { hash: null } }), 'primary')], 'warn')
  }

  // Everything typed is on disk afterwards, or this says it is not.
  async function flushSave() {
    await finish()
    if (state.path && hasLocalEdits() && !state.pendingDisk && !state.readOnly) {
      await save({ quiet: true }).catch(() => {})
    }
    return !hasLocalEdits()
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
    if (options.refresh && !options.discard && sameFile && hasLocalEdits()) {
      if (file.hash !== state.baseHash) reconcile({ content: file.content, hash: file.hash }, t('conflict.unsaved'))
      return false
    }
    if (!sameFile && state.path) {
      await flushSave()
      if (state.opening !== req || state.disposed) return false
      const left = state.name
      if (keepUnsaved()) toast(t('save.kept', { name: left }), '', 5200)
    }
    // edits of this file that never reached the disk: from before, or from another file's turn
    if (sameFile && !options.discard) keepUnsaved()
    const mine = options.discard ? null : kept.get(file.path)
    kept.delete(file.path)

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
      state.pageStale = false
      state.previewUrl = prevInfo?.previewUrl || null
      state.previewRoot = prevInfo?.previewRoot || ''
      previewExpired = false
      previewNeedsRefresh = false
      previewRefreshSeq += 1
      editEnded()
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
        editorHost.replaceChildren(unavailableCard())
        showNotice()
      }
      loadSource(file.content)
      transport.setWatchedPaths([file.path])
    } finally {
      state.loading = false
    }

    setDirty(false)
    hideBanner()
    if (file.readOnly) showBanner(t('file.notUtf8'), [], 'warn')
    fnameEl.replaceChildren(...fileName(el, file.name))
    selInfoEl.hidden = true
    refreshLabels()
    touchRecent(file)
    readingAt = null
    if (mine && mine.text !== file.content && !file.readOnly) bringBack(mine, file)
    if (state.outlineOpen) renderOutline()
    return true
  }

  // Leaving a file with text that is not on disk: put it aside. Returns whether it did.
  function keepUnsaved() {
    if (!state.path || state.readOnly || state.text == null || state.text === state.savedText) return false
    kept.set(state.path, { text: state.text, savedText: state.savedText, baseHash: state.baseHash })
    return true
  }

  // ... and it is there again. If the file moved on meanwhile, that is a conflict like
  // any other: both are kept where it is safe, else the person decides.
  function bringBack(mine, file) {
    state.text = mine.text
    state.savedText = mine.savedText
    state.baseHash = mine.baseHash
    state.pageStale = true
    if (state.sourceOpen) loadSource(mine.text)
    toast(t('save.restored'))
    setDirty(true)
    if (file.hash !== mine.baseHash) reconcile({ content: file.content, hash: file.hash }, t('conflict.unsaved'))
    else void save({ quiet: true })
  }

  // The panel goes away, possibly in the middle of an edit: take what was typed so far
  // and save it. What cannot be saved is kept for the next time.
  function clearWatch() {
    takeDraft()
    if (hasLocalEdits() && !state.pendingDisk) void save({ quiet: true })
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
    editEnded()
    previewExpired = false
    previewNeedsRefresh = false
    previewRefreshSeq += 1
    closeQuotePopover()
    closeModal()
  }

  async function handleSwitchToT3Preview() {
    if (!(await flushSave())) return toast(t('toast.resolveFirst'), 'err')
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
      fileRemoved()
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
          reconcile({ content: nextContent, hash: nextHash }, t('conflict.external'))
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
        if (state.readOnly) showBanner(t('file.notUtf8'), [], 'warn')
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
      const redo = k === 'y' && !isMac
      // undo and redo of page edits, unless what has the focus keeps its own history
      if ((k === 'z' || redo) && !state.sourceOpen && !modalClose && !e.target.closest?.('input, textarea')) {
        e.preventDefault()
        e.stopPropagation()
        undo(redo || e.shiftKey)
      } else if (k === 'l') {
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
