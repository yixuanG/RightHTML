// Opening, tracking and saving the file the editor shows.
//
// - Opening is serialized: a second request for the same path joins the first,
//   and a newer request can skip a mount that has not started yet.
// - Switching files saves first; if the save cannot go through, the switch is
//   refused rather than silently dropping edits.
// - Saves carry the last known hash; a 409 means someone else wrote the file. Then
//   both sides are kept where that is safe (merge.js), else the conflict bar asks.
//   Writing over the other version names the one the person saw.
import { $, MOD, toast } from './dom.js'
import { api } from './api.js'
import { mergeEdits } from './merge.js'
import { app } from './state.js'
import { setDirty, setSave } from './status.js'
import { t } from './i18n.js'

export function createFiles(ctx) {
  let opening = null
  let dirtyTimer = null
  let inflight = null

  function openFile(path, opts = {}) {
    if (opening?.path === path && !opts.refresh) {
      if (opts.notify) opening.options.notify = true
      return opening.promise
    }
    const previous = opening?.promise
    const request = { path, options: { ...opts } }
    request.promise = Promise.resolve(previous)
      .then(() => opening === request && openFileNow(request))
      .catch((e) => {
        toast(t('toast.openFailed', { msg: e.message }), 'err')
        if (!app.path) void ctx.empty.show()
        return false
      })
      .finally(() => {
        if (opening === request) opening = null
      })
    opening = request
    return request.promise
  }

  async function openFileNow(request) {
    const { path, options } = request
    if (options.refresh && app.path !== path) return false
    const file = await api.get(`/api/file?path=${encodeURIComponent(path)}`)
    if (opening !== request) return false
    const sameFile = app.path === file.path && app.text != null
    if (sameFile && !options.discard && ctx.editor.hasLocalEdits()) {
      if (file.hash !== app.baseHash) reconcile({ content: file.content, hash: file.hash }, t('conflict.unsaved'))
      return false
    }
    if (app.path && !sameFile) await ctx.editor.finish()
    if (app.path && !sameFile && (app.saving || ctx.editor.hasLocalEdits())) {
      await save({ quiet: true })
      if (opening !== request) return false
      if (ctx.editor.hasLocalEdits()) {
        toast(t('toast.resolveFirst'), 'err')
        return false
      }
    }
    if (!options.refresh) ctx.quote.close()
    clearTimeout(dirtyTimer)
    clearTimeout(app.saveTimer)
    ctx.empty.hide()
    app.loading = true
    try {
      Object.assign(app, {
        path: file.path,
        rel: file.rel,
        name: file.name,
        baseHash: file.hash,
        savedText: file.content,
        pendingDisk: null,
        readOnly: file.readOnly || null,
        selected: null,
        selectedInfo: null,
      })
      if (sameFile) ctx.editor.replace(file.content, { keepScroll: options.keepScroll !== false })
      else await ctx.editor.mount(file.content, file.path, file)
      ctx.source.load?.(file.content)
    } finally {
      app.loading = false
    }
    setDirty(false)
    ctx.banner.hide()
    // Saving goes through text: a file in another encoding would come back damaged.
    if (file.readOnly) ctx.banner.show(t('file.notUtf8'), [], 'warn')
    ctx.showName(file.name)
    $('#btn-files').title = `${file.rel} · ${t('file.open')} (${MOD}P)`
    const u = new URL(location.href)
    u.searchParams.set('file', file.path)
    history.replaceState(null, '', u)
    ctx.events.connect()
    ctx.outline.render()
    ctx.tabs.add(file)
    if (options.notify && opening === request) {
      await api.send('POST', '/api/current', { path: file.path }).catch(() => {})
    }
    return true
  }

  function scheduleDirtyCheck() {
    clearTimeout(dirtyTimer)
    dirtyTimer = setTimeout(() => {
      if (app.text == null || app.loading) return
      const out = ctx.editor.output()
      const d = out.text !== app.savedText
      setDirty(d)
      ctx.outline.render()
      clearTimeout(app.saveTimer)
      if (d && !app.pendingDisk && app.autosave !== false) app.saveTimer = setTimeout(() => save({ quiet: true }), 1200)
    }, 120)
  }

  // The file changed on disk while it has edits here. What is being typed is let finish
  // first (the page stays as it is meanwhile); then both are kept, or the person decides.
  function reconcile(disk, message) {
    app.pendingDisk = { ...disk, message }
    clearTimeout(app.saveTimer)
    settleDisk()
  }
  function settleDisk() {
    const disk = app.pendingDisk
    if (!disk || disk.hash == null || app.pageDraft || app.loading) return
    if (app.text === app.savedText) return void openFile(app.path, { refresh: true, keepScroll: true, discard: true })
    const merged = mergeEdits(app.savedText, app.text, disk.content)
    if (merged == null) return ctx.banner.conflict(disk.message)
    Object.assign(app, { pendingDisk: null, savedText: disk.content, baseHash: disk.hash, text: merged })
    ctx.banner.hide()
    ctx.editor.merged(disk.content, merged)
    scheduleDirtyCheck()
    void save({ quiet: true })
  }

  // One save at a time. A call made while a save is in flight returns that same
  // promise and marks a follow-up, so an edit typed during the request still gets
  // written once the request settles.
  async function save(opts = {}) {
    if (inflight) {
      if (opts.overwrite) app.overwriteAfter = opts.overwrite
      app.saveAgain = true
      return inflight
    }
    inflight = doSave(opts).finally(() => {
      inflight = null
    })
    await inflight
    if (app.saveAgain || app.overwriteAfter) {
      const overwrite = app.overwriteAfter ?? null
      app.saveAgain = app.overwriteAfter = null
      if (!app.pendingDisk || overwrite) return save({ quiet: true, overwrite })
    }
  }

  // `overwrite`: the version on disk the person chose to write over. If the file has
  // changed again since, this is a conflict like any other.
  async function doSave({ quiet = false, overwrite = null } = {}) {
    if (!app.path || app.text == null || app.loading || app.readOnly) return
    clearTimeout(app.saveTimer)
    const out = ctx.editor.output()
    if (out.text === app.savedText && !overwrite) {
      setDirty(app.pageDraft)
      if (!quiet) setSave('saved')
      return
    }
    if (app.pendingDisk && !overwrite) return // the conflict bar is up: that comes first
    const forPath = app.path
    const conflictAtStart = app.pendingDisk
    app.saving = true
    setSave('saving')
    try {
      const r = await api.send('PUT', '/api/file', {
        path: forPath,
        content: out.text,
        baseHash: overwrite ? (overwrite.hash ?? 'missing') : app.baseHash,
      })
      if (app.path !== forPath) return // switched files meanwhile; don't touch the new file's state
      app.baseHash = r.hash
      app.savedText = out.text
      // only clear the conflict this save actually resolved
      if (!app.pendingDisk || app.pendingDisk === conflictAtStart) {
        app.pendingDisk = null
        ctx.banner.hide()
      }
      setSave('saved')
      setDirty(ctx.editor.output().text !== app.savedText || app.pageDraft)
      ctx.editor.saved()
      settleDisk() // the disk changed again while this save was on its way
    } catch (e) {
      if (app.path !== forPath) return
      setSave('failed')
      if (e.status === 409 && e.body.missing) removed(t('save.blockedMissing'))
      else if (e.status === 409) {
        app.saving = false
        reconcile({ content: e.body.diskContent, hash: e.body.diskHash }, t('save.blockedChanged'))
      } else {
        ctx.banner.show(t('save.failed', { msg: e.message }), [ctx.banner.button(t('save.retry'), () => void save(), 'primary')], 'warn')
      }
    } finally {
      app.saving = false
    }
  }

  // The file is gone: writing it again is the person's call.
  function removed(message = t('file.removed')) {
    app.pendingDisk = { content: '', hash: null }
    clearTimeout(app.saveTimer)
    ctx.banner.show(message, [ctx.banner.button(t('file.resave'), () => void save({ overwrite: { hash: null } }), 'primary')], 'warn')
  }

  return {
    openFile,
    save,
    scheduleDirtyCheck,
    reconcile,
    settleDisk,
    removed,
    // The in-flight open, if any: events.js waits for it before deciding whether
    // a file-changed event belongs to the file on screen.
    opening: () => opening,
  }
}
