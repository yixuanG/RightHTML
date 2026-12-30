// The HTML editor: the source text is the model (app.text); the page shows in a
// sandboxed iframe served from the bridge's preview origin, where the runtime
// (preview-runtime/runtime.js) handles hover, selection and in-place text edits.
// Every change is applied here to the source with html-core, byte-exact outside
// the edited element, then saved through the normal conflict-checked PUT.
// A page that runs scripts of its own is edited only once the person allows it
// or blocks those scripts ("page scripts" below).
import {
  applyEdit,
  EditError,
  hasScripts,
  headingBefore,
  indexElements,
  instrumentRange,
  lineRange,
  lineStarts,
  textEditable,
} from '../../html-core/index.mjs'

import { blockInfo, nameOf, planBlockEdit, planElementEdit, rememberHint, uiMessage, wordsOf } from './block-edits.js'
import { $, h, toast } from './dom.js'
import { createEditHistory } from './history.js'
import { app } from './state.js'
import { setDirty, setSave } from './status.js'
import { t } from './i18n.js'

// The sandbox: scripts run, but with an opaque origin they cannot read the
// editor's cookie or call the bridge. No allow-same-origin, ever.
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-popups allow-downloads'

let cached = { text: null, index: null, starts: null }
export function indexFor(text = app.text) {
  if (cached.text !== text) cached = { text, index: indexElements(text), starts: lineStarts(text) }
  return cached
}

export function createEditor(ctx) {
  let frame = null
  let frameReady = false
  let queue = []
  let lastY = 0
  let restoreY = null
  let seq = 0
  const waiting = new Map()
  app.mode = 'edit'

  const canReadPreview = () => frame !== null && frameReady && !app.pageAway && !app.pageStale
  const usesLocation = (m) => m.type === 'locate' || m.type === 'select-loc'
  // The person is working in the page: it holds the focus, and the visual view is shown.
  const pressedInPage = () => frame !== null && document.activeElement === frame && !ctx.source.shown()

  function send(type, data = {}) {
    const msg = { rh: 1, type, ...data }
    if (frame && frameReady) {
      if (!usesLocation(msg) || canReadPreview()) frame.contentWindow.postMessage(msg, '*')
    } else queue.push({ msg, path: app.path, text: app.text })
  }
  function ask(type, data = {}, ms = 1500) {
    const id = ++seq
    return new Promise((resolve) => {
      waiting.set(id, resolve)
      send(type, { ...data, id })
      setTimeout(() => waiting.delete(id) && resolve(null), ms)
    })
  }

  // ---------- page scripts ----------
  // Page scripts share the runtime's realm and can post its messages, edits
  // included. So the editor reads from its own text, never from the page,
  // whether the page runs code of its own:
  // - It runs none: the preview serves it with scripts blocked (?__rhns=1, a CSP
  //   nonce only the runtime carries). The runtime is then the only code in the
  //   page, and visual edits go through.
  // - It does: its scripts run, and visual editing stays locked (no edit-begin
  //   sent, no commit written) until the person allows it for this file, or
  //   blocks the page's scripts to edit. Both last until the editor is reloaded.
  // The rule for every message: none leads to a disk write unless it came on
  // the document's own channel (below) and the page may write (unlocked). That
  // covers commits, a forwarded ⌘S, the save before a realign and the save
  // before a quote from the page. The person's own actions in the editor (its
  // ⌘S, buttons, source-mode typing and its autosave) save as usual.
  const allowed = new Set() // paths whose scripts may run while visual edits are taken
  const blocked = new Set() // paths shown with their scripts blocked
  const declined = new Set() // paths where the person cancelled the consent prompt (single-click stays silent)
  let noScripts = false // the page in the frame was served with its scripts blocked
  let consent = null // { loc, frame, path, run, refuse }: the edit waiting for the person's answer
  const unlocked = () => noScripts || allowed.has(app.path) // the page may write

  // A random id per load, in the URL (__rh) and so on the runtime tag: every
  // runtime message names it, and a message with another id is dropped. The id
  // correlates messages with the load; it is no secret (the URL and the markup
  // show it), so it does not say which document sent a message.
  let loadId = null
  const newLoadId = () =>
    btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  // The document itself does: the runtime makes a MessageChannel before any page
  // script runs and hands one end over with 'connect'. Only messages on that
  // channel ("bound") may lead to a write. Each iframe accepts one connection,
  // including when the file is allowed: the public id and the WindowProxy would
  // match a replacement document too. The shell can mount a new iframe to edit
  // the file again. Scripts in the original document share the runtime's realm,
  // so writes there also need the person's Allow.
  let port = null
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

  // The frame's original document left. Only a new frame can resume editing.
  function leave() {
    dropPort()
    if (app.pageAway) return
    app.pageAway = true
    frameReady = false
    takeDraft()
    editEnded()
    cancelConsent()
    note(t('preview.away'), [t('preview.reload'), () => setMode('edit')])
  }

  // The mounted document says 'ready' around its first 'load'. Further loads
  // replace the document, even when the frame navigates back to the same URL.
  let loads = 0
  let connected = false
  function load(url) {
    dropPort()
    frameReady = false
    app.pageAway = false
    loads = 0
    connected = false
    queue = queue.filter(({ msg }) => usesLocation(msg))
    const text = app.text ?? ''
    app.scripted = hasScripts(text, indexFor(text).index.doc)
    noScripts = !app.scripted || blocked.has(app.path)
    app.noScripts = noScripts
    loadId = newLoadId()
    consent = null
    pageNote = null
    const f = h('iframe', { id: 'page', sandbox: SANDBOX, title: app.name || 'page', referrerpolicy: 'no-referrer' })
    // __rh marks the document the editor loads: only it gets the runtime.
    // __rhrev names the revision expected; the page says which one it got.
    const u = new URL(url)
    if (app.baseHash) u.searchParams.set('__rhrev', app.baseHash)
    u.searchParams.set('__rh', loadId)
    if (noScripts) u.searchParams.set('__rhns', '1')
    f.src = u.href
    f.addEventListener('load', () => {
      if (frame !== f) return
      if (++loads > 1) return leave()
      // 'ready' is posted at DOMContentLoaded; give it time to arrive
      setTimeout(() => {
        if (frame !== f || frameReady || app.pageAway) return
        leave()
      }, 600)
    })
    const focused = frame !== null && document.activeElement === frame
    $('#editor').replaceChildren(f)
    frame = f
    if (focused) f.focus({ preventScroll: true }) // ⌘Z and the like go on working
    showNotice()
  }

  // The banner's word on the page: the question before a first edit, that it is out of
  // step, or that its scripts are blocked (the person chose that) with the way back.
  let pageNote = null // { text, action: [label, run] }
  function note(text, action = null) {
    pageNote = text ? { text, action } : null
    showNotice()
  }
  function showNotice() {
    const name = app.name || ''
    const button = (act, label, onclick, kind) => ctx.banner.button(label, onclick, kind, { 'data-act': act })
    if (consent && consent.frame === frame && frame) {
      ctx.banner.notice(
        t('edit.consent', { name }),
        [
          button('cancel', t('edit.cancel'), () => cancelConsent({ fromUser: true }), 'ghost'),
          button('block', t('edit.blockScripts'), blockScripts, 'secondary'),
          button('allow', t('edit.allowFile'), allowScripts, 'primary'),
        ],
        'warn',
      )
    } else if (pageNote) {
      const { text, action } = pageNote
      ctx.banner.notice(text, action ? [button('note', action[0], action[1], 'primary')] : [], 'warn')
    } else if (frame && noScripts && app.scripted) {
      ctx.banner.notice(t('preview.noScripts', { name }), [button('run-scripts', t('preview.runScripts'), runScripts, 'secondary')])
    } else ctx.banner.notice(null)
  }

  // Only for a request the person just made in the page (it has the focus), so
  // a script firing while they are elsewhere cannot put the question up.
  // `run`: what to do once allowed, when it is not a text edit; `refuse`: when not.
  function askConsent(loc, { run = null, refuse = null } = {}) {
    if (document.activeElement !== frame) return refuse?.()
    consent?.refuse?.()
    consent = { loc, frame, path: app.path, run, refuse }
    showNotice()
  }
  function cancelConsent({ fromUser = false } = {}) {
    if (!consent) return
    const { path, refuse } = consent
    consent = null
    refuse?.()
    if (fromUser && path) declined.add(path)
    showNotice()
    if (fromUser && app.selected) showSelection(app.selected, app.selectedInfo)
  }
  function allowScripts() {
    const c = consent
    consent = null
    showNotice()
    if (!c) return
    const open = c.frame === frame && c.path === app.path && activeEdit === null && canReadPreview()
    const free = app.mode === 'edit' && !ctx.source.shown() && !app.readOnly && !app.pendingDisk
    if (!open || !free || (!c.run && !describeLoc(c.loc)?.editable)) return c.refuse?.()
    declined.delete(c.path)
    allowed.add(c.path)
    frame.focus()
    if (c.run) c.run()
    else beginEdit(c.loc)
  }
  function endUntypedEdit() {
    if (activeEdit !== null && !app.pageDraft) {
      send('cancel-untyped', { loc: activeEdit })
      activeEdit = null
      return true
    }
    return activeEdit === null && !app.pageDraft
  }
  // Reload this file with its scripts blocked, or running again (locked again
  // unless the file is allowed). An edit being typed is finished first, and the
  // text is saved first (the person clicked; the preview reads the disk).
  function blockScripts() {
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    consent = null
    declined.delete(app.path)
    blocked.add(app.path)
    reloadSaved()
  }
  function runScripts() {
    if (!endUntypedEdit()) return toast(t('undo.finishEdit'))
    declined.delete(app.path)
    blocked.delete(app.path)
    reloadSaved()
  }
  function reloadSaved() {
    const pending = app.text !== app.savedText ? ctx.files.save({ quiet: true }) : null
    void Promise.resolve(pending).catch(() => {}).finally(() => refreshPreview())
  }

  let activeEdit = null
  // one begin, one commit: a commit for any other element is ignored
  function beginEdit(loc) {
    activeEdit = loc
    send('edit-begin', { loc })
  }

  // The preview reads the file from disk on its own. A write between the editor's
  // read and the page's, or a reload while the text here is not saved yet, leaves
  // the page on other bytes than app.text, and its locations would name other
  // elements. Every 'ready' says which revision the page was served; editing waits
  // until page and text agree, and the editor brings them together: it reads the
  // file again, or saves its text first and then reloads the page (saved() below).
  // A 'ready' is a message from the page, so it has the text saved only where
  // the page may write; a page whose scripts run without Allow could send one
  // any time. There the page waits until the person saves.
  let realigns = 0
  function checkRevision(rev) {
    const inStep = rev != null && rev === app.baseHash && app.text === app.savedText
    app.pageStale = !inStep
    if (inStep) {
      realigns = 0
      note(null)
      return true
    }
    // a file rewritten over and over (a build loop) must not reload forever
    if (++realigns > 3) {
      note(t('preview.stale'), [t('preview.reload'), () => ((realigns = 0), void ctx.files.openFile(app.path, { refresh: true, keepScroll: true }))])
      return false
    }
    if (app.saving || hasLocalEdits()) {
      if (unlocked()) void ctx.files.save({ quiet: true })
      else if (!app.saving) note(t('preview.saveToShow'), [t('preview.save'), () => void ctx.files.save()])
    } else void ctx.files.openFile(app.path, { refresh: true, keepScroll: true })
    return false
  }
  // After a save: a page left out of step with unsaved text can now be reloaded.
  function saved() {
    if (app.pageStale && !app.pageAway && !hasLocalEdits() && app.previewUrl) refreshPreview()
  }

  // ---------- visual undo ----------
  // Page scripts share the runtime's realm and can send its edit messages, so no
  // visual edit goes by unnoticed: each one shows "Edited … · Undo" for a few seconds.
  // Undo and redo put back the whole text from one side of the edit and save it the
  // usual, conflict-checked way. The last edits of the open file are kept.
  const TOAST_MS = 8000
  const history = createEditHistory()
  let undoToast = null
  let undoTimer = 0

  function hideUndo() {
    clearTimeout(undoTimer)
    undoToast?.remove()
    undoToast = null
  }
  // A message with something to do about it: [label, what it does] for each action.
  function offer(text, ...actions) {
    hideUndo()
    undoToast = h('div', { class: 'toast undo' }, h('span', {}, text))
    for (const [label, run] of actions) {
      undoToast.append(
        // keeps the page focused: a blur would commit an edit being typed
        h('button', { type: 'button', onpointerdown: (e) => e.preventDefault(), onmousedown: (e) => e.preventDefault(), onclick: () => (hideUndo(), run()) }, label),
      )
    }
    $('#toasts').append(undoToast)
    undoTimer = setTimeout(hideUndo, TOAST_MS)
  }
  // Typed text that did not go in: back into its element as an open edit, or, where that is
  // not as it was any more, to the clipboard.
  function putBack(items, index = indexFor().index) {
    const words = wordsOf(items, index)
    const run = async () => {
      frame?.focus()
      if ((await ask('restore-edit', {}, 700)) || !words) return
      if (await ctx.quote.copyText(words)) return toast(t('undo.restoreCopied'), 'ok')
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
    const edit = history.step(redo, app.text)
    if (!edit) return hideUndo()
    if (edit === 'changed') {
      // changed since (source mode, the disk, an agent): this edit's bytes are not there to take back
      hideUndo()
      return toast(t('undo.changed'), 'err')
    }
    const from = app.text
    app.text = redo ? edit.after : edit.before
    const live = frame && frameReady && !app.pageAway && !app.pageStale
    const follow = redo ? edit.patch : edit.revert
    const { index } = indexFor()
    const e = edit.kind === 'text' ? index.byLoc.get(edit.loc) : null
    if (follow && live) send(follow.type ?? 'patch', follow)
    else if (e && live) {
      // later locations move, and the content of that side comes with its own
      const delta = app.text.length - from.length
      const html = instrumentRange(app.text, e.innerStart, e.innerEnd, index, { root: app.previewRoot })
      send('reloc', { from: e.innerEnd - delta, delta, inner: { loc: edit.loc, html } })
    } else app.pageStale = true // reloaded once the text is saved (saved())
    if (ctx.source.shown()) ctx.source.render()
    ctx.files.scheduleDirtyCheck()
    void ctx.files.save({ quiet: true })
    if (redo) offer(t('undo.redone'), undoAction())
    else offer(t('undo.undone'), [t('undo.redo'), () => undo(true)])
  }

  // The disk changed elsewhere in the file and both sides were kept (files.js).
  function merged(disk, text) {
    clearUndo()
    app.pageStale = true
    if (ctx.source.shown()) ctx.source.render()
    history.push({ kind: 'merge', before: disk, after: text })
    offer(t('undo.merged'), [t('undo.view'), () => ctx.banner.showMerge(disk, text)], undoAction())
  }

  // ---------- ending what is being typed ----------
  // While text is typed, the page sends its draft along now and then. The page is asked
  // to end the edit before a save, a switch or a conflict view; if it does not answer,
  // or is gone, the draft is taken instead.
  let draft = null // { loc, items }, or { loc, changes } from a field of the properties panel
  const typing = () => !!app.pageDraft
  async function finish() {
    if (!typing()) return void endUntypedEdit()
    if (canReadPreview()) await ask('finish', {}, 700)
    takeDraft()
  }
  function takeDraft() {
    const d = draft
    draft = null
    if (!d) return
    if (d.changes ? activeEdit !== null : d.loc !== activeEdit) return
    activeEdit = null
    app.pageDraft = false
    if (d.changes) writeElement(d)
    else commit(d.loc, d.items)
    ctx.files.settleDisk()
  }
  // The edit is over (written, dropped or refused): what waited for it goes on.
  function editEnded() {
    activeEdit = null
    app.pageDraft = false
    draft = null
  }

  // ---------- edits that did not come from the person ----------
  let refusedAt = 0
  function refuseForged() {
    if (Date.now() - refusedAt < 3000) return
    refusedAt = Date.now()
    toast(t('edit.untrusted'), 'err')
  }
  // Put the element back as the text has it (a refused edit left other content in the page).
  function restoreElement(loc) {
    const { index } = indexFor()
    const e = index.byLoc.get(loc)
    if (!e || !frameReady) return refreshPreview()
    const html = instrumentRange(app.text, e.innerStart, e.innerEnd, index, { root: app.previewRoot })
    send('reloc', { from: e.innerEnd, delta: 0, inner: { loc, html } })
  }

  async function mount(text, path, file = {}) {
    editEnded()
    clearUndo()
    realigns = 0
    app.pageStale = false
    app.text = text
    app.previewUrl = file.preview || null
    app.previewRoot = file.previewRoot || ''
    lastY = 0
    restoreY = null
    if (!app.previewUrl) {
      $('#editor').replaceChildren(h('div', { class: 'page-error' }, h('p', {}, t('preview.unavailable')), ctx.banner.button(t('preview.openSource'), () => void ctx.source.toggle(true), 'primary')))
      dropPort()
      frame = null
      showNotice()
      return
    }
    load(app.previewUrl)
  }

  // The file changed under us (an agent edit, or a conflict resolved): show the
  // new page where the person was reading.
  function replace(text, { keepScroll = true } = {}) {
    editEnded()
    app.text = text
    if (!app.previewUrl) return
    restoreY = keepScroll ? lastY : 0
    load(app.previewUrl)
  }

  function refreshPreview() {
    replace(app.text)
  }

  const output = () => ({ text: app.text ?? '' })
  // A visual edit still being typed counts too: an external change must not reload it away.
  const hasLocalEdits = () => !app.loading && app.path != null && (app.text !== app.savedText || app.pageDraft)

  function setMode(mode) {
    if (mode === 'interact') cancelConsent()
    // A mode change brings back a paused preview, after saving to disk.
    if (app.pageAway) {
      const pausedFrame = frame
      const pending = app.text !== app.savedText ? ctx.files.save({ quiet: true }) : null
      void Promise.resolve(pending).catch(() => {}).finally(() => {
        if (frame === pausedFrame) refreshPreview()
      })
    }
    app.mode = mode === 'interact' ? 'interact' : 'edit'
    send('mode', { mode: app.mode })
    showMode()
  }
  // Interact mode has its own line under the title bar: why clicks do not edit, and the
  // way back. The buttons that act on the page step back in source mode.
  function showMode() {
    const interact = app.mode === 'interact'
    const source = ctx.source?.shown() ?? false
    const b = $('#btn-mode')
    b.classList.toggle('on', interact)
    b.setAttribute('aria-pressed', String(interact))
    b.title = interact ? t('mode.toEdit') : t('mode.toInteract')
    b.hidden = source
    $('#modebar').hidden = !interact || source
    showSelection(app.selected, app.selectedInfo)
  }

  // Facts about the element at `loc` for the status bar and quotes.
  function describeLoc(loc) {
    const { index, starts } = indexFor()
    const e = index.byLoc.get(loc)
    if (!e) return null
    return { entry: e, lines: lineRange(starts, e), heading: headingBefore(index, e), editable: textEditable(e, index) }
  }

  // `live`: the page is there and waits for the answer (not so for a draft taken later).
  function commit(loc, items, { live = false } = {}) {
    if (app.readOnly) return toast(t('file.readOnly'), 'err')
    const before = app.text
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
    app.text = after
    const next = indexFor(after)
    const innerEnd = e.innerEnd + delta
    // rebased like the served page, so links and images in the edited text keep working
    const html = instrumentRange(after, e.innerStart, innerEnd, next.index, { root: app.previewRoot })
    send('reloc', { from: e.innerEnd, delta, inner: { loc, html } })
    ctx.files.scheduleDirtyCheck()
  }

  // An element's own tag, attributes or style changed in the page's properties panel, or
  // the whole element removed, copied or moved (`m.action`). The same gate as a text
  // edit: this document's channel, a real click or key, and a page that may write; a
  // locked page asks first, and the change waits for the answer.
  function editElement(m) {
    const reply = (data = {}) => send('block-reply', { id: m.id, ok: false, info: elementInfo(m.loc), ...data })
    if (m.trusted !== true) return refuseForged(), reply()
    if (app.readOnly) return toast(t('file.readOnly'), 'err'), reply()
    if (!canReadPreview() || app.mode !== 'edit' || ctx.source.shown()) return toast(t('preview.stale'), 'err'), reply()
    if (!unlocked()) return askConsent(m.loc, { run: () => editElement(m), refuse: reply })
    reply({ ok: writeElement(m) })
  }
  // Returns whether it was possible (a change of nothing is).
  function writeElement(m) {
    const before = app.text
    const { index } = indexFor(before)
    const node = index.byLoc.get(m.loc)?.node
    let done
    try {
      done = (m.action ? planElementEdit : planBlockEdit)(before, index, m, { root: app.previewRoot })
    } catch (err) {
      toast(err instanceof EditError ? t('edit.refused', { msg: err.message }) : String(err), 'err')
      return false
    }
    if (done) {
      const { patch, revert } = done
      app.text = done.after
      remember(m.action ?? 'block', before, done.after, { loc: m.loc, name: nameOf(t, done.tag, node), patch, revert })
      send(patch.type ?? 'patch', patch)
      ctx.files.scheduleDirtyCheck()
      ctx.files.settleDisk()
    }
    return true
  }
  const elementInfo = (loc) => blockInfo(indexFor().index, loc, { locked: !unlocked(), readOnly: !!app.readOnly })

  function sendUi() {
    const css = getComputedStyle(document.documentElement)
    send('ui', uiMessage(t, (name) => css.getPropertyValue(`--${name}`)))
  }
  addEventListener('mir-theme', () => frameReady && sendUi())

  // ⌘S pressed in the page. Where its scripts run without Allow they could send
  // this too, so it saves only where the page may write; elsewhere the person
  // saves from outside the page (the shell's own ⌘S, keys.js).
  let hintedAt = 0
  function saveFromPage() {
    if (unlocked()) return void ctx.files.save()
    if (!hasLocalEdits() && !app.saving) return setSave('saved')
    if (Date.now() - hintedAt < 3000) return
    hintedAt = Date.now()
    toast(t('save.outsidePage'))
  }

  // The window carries the connection only. In particular, a revision message
  // can realign and save, so it must arrive on the current document's port.
  function onMessage(ev) {
    if (!frame || ev.source !== frame.contentWindow) return
    const m = ev.data
    if (!m || m.rh !== 1 || m.load !== loadId) return
    if (m.type === 'connect' && ev.ports.length === 1) {
      const p = ev.ports[0]
      if (connected || app.pageAway) {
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

  function resolveEditCandidate(m) {
    const list = Array.isArray(m.candidates) && m.candidates.length ? m.candidates : [{ loc: m.loc, tag: m.tag }]
    // Outermost text-editable ancestor wins (so clicking an inline <span> inside <h1> edits the whole <h1>).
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
        send('mode', { mode: app.mode })
        sendUi()
        // A queued offset belongs to the source it was computed against.
        if (inStep) {
          for (const { msg, path, text } of queue.splice(0)) {
            if (path === app.path && text === app.text) frame.contentWindow.postMessage(msg, '*')
          }
        }
        if (restoreY != null) {
          send('scroll-to', { y: restoreY })
          restoreY = null
        }
        if (app.loading === false) flashSynced()
        break
      }
      case 'scroll':
        lastY = m.y || 0
        ctx.outline.at(m.heading ?? null)
        break
      case 'select': {
        if (!canReadPreview()) break
        app.selected = m.element
        const info = m.element?.loc != null ? describeLoc(m.element.loc) : null
        app.selectedInfo = info
        showSelection(m.element, info)
        break
      }
      case 'edit-request': {
        if (activeEdit !== null || !frameReady || app.mode !== 'edit' || ctx.source.shown()) break
        // only an edit the runtime asks for on this document's channel, begun by
        // a real click, double-click or Enter (the runtime says so)
        if (!bound || m.trusted !== true) {
          refuseForged()
          break
        }
        // a click, or text dragged over: no word about what cannot be edited
        const quiet = m.via !== 'explicit' && m.via !== 'format'
        const refuse = (reason) => m.via !== 'click' && send('edit-refused', { loc: m.loc, reason })
        if (app.pageStale) {
          if (!quiet) toast(t('preview.stale'), 'err')
          refuse('stale')
          break
        }
        const resolved = resolveEditCandidate(m)
        if (resolved.staleTag) break
        const { loc, info } = resolved
        if (app.readOnly) {
          if (!quiet) toast(t('file.readOnly'), 'err')
          refuse('readOnly')
        } else if (!info?.editable) {
          if (!quiet || m.words === true) toast(t('edit.notText'))
          refuse('notText')
        } else if (!unlocked()) {
          if (!quiet || (m.via === 'click' && !declined.has(app.path))) askConsent(loc)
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
        toast(t(['ambiguous', 'container', 'fixed'].includes(m.reason) ? `edit.${m.reason}` : 'edit.generated'))
        break
      case 'edit-dirty':
        if (bound && activeEdit !== null && m.loc === activeEdit) {
          app.pageDraft = true
          setDirty(true)
        }
        break
      case 'edit-draft':
        if (bound && unlocked() && m.trusted === true && activeEdit !== null && m.loc === activeEdit) draft = { loc: m.loc, items: m.items }
        break
      case 'field-dirty':
        // typing in a field of the properties panel, not written yet
        if (bound && activeEdit === null) {
          app.pageDraft = m.on === true
          const d = m.on && m.draft?.trusted === true && unlocked() && !app.readOnly ? m.draft : null
          draft = d && Number.isInteger(d.loc) && d.changes ? { loc: d.loc, changes: d.changes } : null
          if (app.pageDraft) setDirty(true)
          else ctx.files.scheduleDirtyCheck(), ctx.files.settleDisk()
        }
        break
      case 'edit-cancel':
        if (bound && activeEdit !== null && m.loc === activeEdit) {
          editEnded()
          if (m.dropped) offer(t('undo.dropped'), putBack(m.items))
          ctx.files.scheduleDirtyCheck()
          ctx.files.settleDisk()
        }
        break
      case 'edit-commit': {
        const settle = () => {
          if (bound && m.commitSeq) send('edit-settled', { commitSeq: m.commitSeq })
        }
        const open = activeEdit !== null && m.loc === activeEdit
        // Written only when it came on this document's channel and the page may
        // write (scripts blocked, or allowed). Locked: the page's scripts run and
        // the person has not allowed editing here. Not on the channel: a page
        // script or another document posted it; an edit it names is put back.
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
        // changed without real input reaching it (a page script did it): not written
        if (m.trusted !== true) {
          refuseForged()
          restoreElement(m.loc)
          settle()
          break
        }
        commit(m.loc, m.items, { live: true })
        settle()
        ctx.files.scheduleDirtyCheck()
        ctx.files.settleDisk()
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
          // ⌘L pressed in the page (forwarded like the other shortcuts). The
          // quote box saves the text first only where the page may write;
          // elsewhere it asks the person to save.
          ctx.quote.openWith(m.quote, { mayWrite: unlocked() })
        }
        break
      case 'located':
        if (m.id && waiting.has(m.id)) {
          waiting.get(m.id)(canReadPreview() && m.ok)
          waiting.delete(m.id)
        }
        break
      case 'key':
        // a shortcut the runtime forwards on this document's channel, while the
        // page has the focus: a script cannot send one while the person is elsewhere
        if (!bound || m.trusted !== true || !frameReady || !pressedInPage()) break
        if (m.key === 's') saveFromPage()
        else if (m.key === 'p') ctx.picker.open()
        else if (m.key === 'e' && !app.pageAway) setMode(app.mode === 'edit' ? 'interact' : 'edit')
        else if (m.key === 'z' && unlocked() && !ctx.source.shown()) undo(m.shift)
        break
    }
  }
  addEventListener('message', onMessage)

  // What is selected and where: "p.note · line 47".
  function showSelection(el, info) {
    const s = $('#selinfo')
    if (!s || ctx.source.shown()) return
    s.hidden = !el || app.mode !== 'edit'
    if (!el) return
    const locked = info?.editable && !unlocked() && declined.has(app.path) ? ` · ${t('sel.editHintLocked')}` : ''
    s.textContent = `${el.label} · ${info ? t('sel.lines', { lines: info.lines }) + locked : t('sel.generated')}`
  }

  function flashSynced() {
    $('#editor').classList.remove('synced')
    void $('#editor').offsetWidth
  }

  // Ask the page what to quote now (the toolbar button, or ⌘L outside the page).
  const currentQuote = () => canReadPreview() ? ask('get-quote', { silent: true }) : Promise.resolve(null)
  const locateIn = (target) => frameReady && !canReadPreview() ? Promise.resolve(null) : ask('locate', target, 2500)
  const selectLoc = (loc, scroll = true) => send('select-loc', { loc, scroll })
  const clear = () => send('clear')
  const whereNow = () => canReadPreview() && send('where')

  return {
    mount,
    replace,
    refreshPreview,
    saved,
    output,
    hasLocalEdits,
    typing,
    finish,
    remember,
    merged,
    undo,
    note,
    showMode,
    whereNow,
    setMode,
    cancelConsent,
    describeLoc,
    currentQuote,
    canReadPreview,
    locateIn,
    selectLoc,
    clear,
    indexFor,
    focusPage: () => frame?.focus(),
  }
}
