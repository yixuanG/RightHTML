// Server-sent events: external edits, another window opening a file, and
// locate requests from the chat. Our own writes never come back here.
import { $, h, toast } from './dom.js'
import { api, auth } from './api.js'
import { app } from './state.js'
import { setStatus } from './status.js'
import { t } from './i18n.js'

export function createEvents(ctx) {
  let source = null
  let sourcePath = null
  let dropped = false

  function connect() {
    if (source && sourcePath === app.path) return
    source?.close()
    sourcePath = app.path
    source = new EventSource(`/api/events${app.path ? `?path=${encodeURIComponent(app.path)}` : ''}`)
    source.onmessage = (m) => onEvent(JSON.parse(m.data))
    source.onerror = () => {
      // a 401 closes an EventSource for good; ask once so the banner explains why
      if (source.readyState === EventSource.CLOSED) {
        api.get('/api/health').catch(() => auth.lost && setStatus(t('status.unauthorized'), 'warn'))
      }
      setStatus(auth.lost ? t('status.unauthorized') : t('status.reconnecting'), 'warn')
      dropped = true
    }
    source.onopen = () => {
      if ($('#status').textContent === t('status.reconnecting')) setStatus('')
      if (dropped) void catchUp()
      dropped = false
    }
  }

  // Changes made on disk while the connection was down sent no event: read the file
  // again and treat a difference as the change it is.
  async function catchUp() {
    const path = app.path
    if (!path || app.loading) return
    const file = await api.get(`/api/file?path=${encodeURIComponent(path)}`).catch(() => null)
    if (file && path === app.path) await onEvent({ type: 'file-changed', path, hash: file.hash, content: file.content })
  }

  async function onEvent(ev) {
    if (ev.type === 'file-changed' && ev.path === app.path) {
      const pending = ctx.files.opening()
      if (pending && pending.path !== ev.path) await pending.promise
      if (ev.path !== app.path || ev.hash === app.baseHash) return
      if (!ctx.editor.hasLocalEdits() && !app.saving) {
        await ctx.files.openFile(app.path, { keepScroll: true, refresh: true })
        if (app.baseHash === ev.hash) {
          flashChanged()
          toast(t('toast.synced'))
        }
      } else {
        app.pendingDisk = { content: ev.content, hash: ev.hash }
        clearTimeout(app.saveTimer)
        ctx.banner.conflict(t('conflict.external'))
      }
    } else if (ev.type === 'file-removed' && ev.path === app.path) {
      app.pendingDisk = { content: '', hash: null, missing: true }
      clearTimeout(app.saveTimer)
      ctx.banner.show(
        [
          h('span', {}, t('file.removed')),
          h('div', { class: 'spacer' }),
          h(
            'button',
            { class: 'primary', onclick: () => ctx.files.save({ force: true }) },
            t('file.resave'),
          ),
        ],
        'warn',
      )
    } else if (ev.type === 'open' && ev.path !== app.path) {
      ctx.files.openFile(ev.path)
    } else if (ev.type === 'locate') {
      if (ev.path !== app.path || ctx.files.opening()) await ctx.files.openFile(ev.path)
      if (ev.path !== app.path || app.loading) return
      requestAnimationFrame(() => {
        if (ev.path === app.path && !app.loading) ctx.locate.locate(ev.text, ev.lines, ev.selector)
      })
    } else if (ev.type === 'quote-delivered') {
      setStatus(t('status.delivered'), 'ok')
      setTimeout(() => $('#status').textContent === t('status.delivered') && setStatus(''), 2000)
    }
  }

  function flashChanged() {
    $('#editor').classList.remove('synced')
    void $('#editor').offsetWidth
    $('#editor').classList.add('synced')
  }

  return { connect, handle: onEvent }
}
