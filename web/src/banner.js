// The thin bar under the tabs: a save that did not go through, a deleted file, a lost
// authorization. For a conflict it only leads to the two versions side by side; what
// drops one of them is there, next to what it drops.
//
// The editor also keeps a standing notice here about the page (the question before the
// first visual edit of a page with scripts, that its scripts are blocked, or that it is
// out of step). A message (show) covers it; hide() brings it back.
import { h, modal, toast } from './dom.js'
import { diffView } from './diff.js'
import { app } from './state.js'
import { t } from './i18n.js'

export function createBanner(ctx) {
  let notice = null // { text, actions, kind }
  let message = false
  let review = null // the open conflict view

  // `actions`: buttons, kept together when the bar wraps
  function render({ text, actions = [], kind = '' }) {
    const b = document.querySelector('#banner')
    b.className = kind
    b.replaceChildren(h('span', {}, text), h('div', { class: 'acts' }, actions))
    b.hidden = false
  }

  function show(text, actions = [], kind = '') {
    message = true
    render({ text, actions, kind })
  }

  function hide() {
    message = false
    review?.close()
    if (notice) render(notice)
    else document.querySelector('#banner').hidden = true
  }

  // The editor's standing notice, or null to take it down.
  function setNotice(text, actions = [], kind = '') {
    notice = text ? { text, actions, kind } : null
    if (!message) hide()
  }

  const button = (label, onclick, kind = 'secondary', attrs = {}) => h('button', { type: 'button', class: kind, onclick, ...attrs }, label)

  function conflict(text) {
    show(text, [button(t('banner.diff'), () => void openReview(), 'primary')], 'warn')
    review?.refresh(true)
  }

  const rowsOf = (rows) => h('pre', { class: 'diff', tabindex: '0' }, rows.map((r) => h('div', { class: { '+': 'add', '-': 'del', gap: 'gap' }[r.t] ?? '' }, r.t === 'gap' ? '⋯' : `${r.t} ${r.s}`)))
  const count = (key, n) => t(n === 1 ? `${key}One` : key, { n })

  async function openReview() {
    if (review) return
    await ctx.editor.finish() // what is being typed is one of the two versions
    if (!app.pendingDisk) return
    const body = h('div', { class: 'review' })
    let seen = null
    function refresh(again = false) {
      if (!app.pendingDisk) return close()
      seen = app.pendingDisk
      const { rows, hunks } = diffView(seen.content, app.text)
      const mine = diffView(app.savedText, app.text).hunks
      const theirs = diffView(app.savedText, seen.content).hunks
      const choice = (label, note, onclick) => h('button', { type: 'button', class: 'secondary choice', onclick }, h('b', {}, label), h('span', {}, note))
      body.replaceChildren(
        again && h('div', { class: 'review-note', role: 'status' }, t('diff.again')) || '',
        h('div', { class: 'review-legend' }, h('span', { class: 'del' }, t('diff.disk')), h('span', { class: 'add' }, t('diff.mine')), h('span', {}, count('diff.legend', hunks)), h('button', { type: 'button', class: 'ghost', onclick: copyMine }, t('diff.copyMine'))),
        rowsOf(rows),
        h('div', { class: 'review-acts' }, choice(t('diff.takeDisk'), count('diff.takeDiskNote', mine), takeDisk), choice(t('diff.keepMine'), count('diff.keepMineNote', theirs), keepMine)),
      )
    }
    const shut = modal(t('diff.title'), body, { onclose: () => (review = null) })
    const close = () => shut()
    async function copyMine() {
      if (await ctx.quote.copyText(app.text)) toast(t('diff.copied'), 'ok')
    }
    async function takeDisk() {
      const mine = app.text
      close()
      if (await ctx.files.openFile(app.path, { keepScroll: true, discard: true })) ctx.editor.remember('took', mine, app.text)
    }
    async function keepMine() {
      const theirs = seen.content
      await ctx.files.save({ overwrite: seen })
      if (!app.pendingDisk && app.text === app.savedText) ctx.editor.remember('kept', theirs, app.text)
    }
    review = { refresh, close }
    refresh()
    body.querySelector('pre').focus()
  }

  // After both sides were kept: this side's edits as they now stand in the disk version.
  function showMerge(disk, merged) {
    const body = h('div', { class: 'review' })
    const close = modal(t('diff.mergedTitle'), body)
    body.append(
      h('div', { class: 'review-legend' }, h('span', {}, t('diff.mergedNote'))),
      rowsOf(diffView(disk, merged).rows),
      h(
        'div',
        { class: 'review-acts end' },
        button(t('diff.mergedDrop'), () => (close(), app.text === merged && ctx.editor.undo())),
        button(t('diff.mergedKeep'), () => close(), 'primary'),
      ),
    )
  }

  return { show, hide, conflict, openReview, showMerge, notice: setNotice, button }
}
