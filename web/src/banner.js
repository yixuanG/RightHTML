// The thin bar under the tabs: save conflicts, deleted files, auth loss.
// It offers the three ways out of a conflict: see the diff, take the disk
// version, or force the editor's version.
//
// The editor also keeps a standing notice here about the page's scripts (the
// question before the first visual edit of a page with scripts, or that its
// scripts are blocked). A message (show) covers it; hide() brings it back.
import { h, modal } from './dom.js'
import { lineDiff } from './diff.js'
import { app } from './state.js'
import { t } from './i18n.js'

export function createBanner(ctx) {
  let notice = null // { kids, kind }
  let message = false

  function render(kids, kind) {
    const b = document.querySelector('#banner')
    b.className = kind
    b.replaceChildren(...kids)
    b.hidden = false
  }

  function show(kids, kind = '') {
    message = true
    render(kids, kind)
  }

  function hide() {
    message = false
    if (notice) render(notice.kids, notice.kind)
    else document.querySelector('#banner').hidden = true
  }

  // The editor's standing notice, or null to take it down.
  function setNotice(kids, kind = '') {
    notice = kids ? { kids, kind } : null
    if (!message) hide()
  }

  function conflict(msg) {
    show(
      [
        h('span', {}, msg),
        h('div', { class: 'spacer' }),
        h('button', { onclick: () => showDiff() }, t('banner.diff')),
        h('button', { onclick: () => ctx.files.openFile(app.path, { keepScroll: true }) }, t('banner.takeDisk')),
        h('button', { class: 'primary', onclick: () => ctx.files.save({ force: true }) }, t('banner.keepMine')),
      ],
      'warn',
    )
  }

  function showDiff() {
    const mine = ctx.editor.output().text
    const disk = app.pendingDisk?.content ?? ''
    const rows = lineDiff(disk, mine)
    const context = 2
    const keep = rows.map(
      (r, i) => r.t !== ' ' || rows.slice(Math.max(0, i - context), i + context + 1).some((x) => x.t !== ' '),
    )
    const pre = h('pre', { class: 'diff' })
    let gap = false
    rows.forEach((r, i) => {
      if (!keep[i]) {
        if (!gap) pre.append(h('div', { class: 'gap' }, '⋯'))
        gap = true
        return
      }
      gap = false
      pre.append(h('div', { class: r.t === '+' ? 'add' : r.t === '-' ? 'del' : '' }, `${r.t} ${r.s}`))
    })
    modal(t('banner.diffTitle'), pre)
  }

  return { show, hide, conflict, showDiff, notice: setNotice }
}
