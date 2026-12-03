// The thin bar under the tabs: save conflicts, deleted files, auth loss.
// It offers the three ways out of a conflict: see the diff, take the disk
// version, or force the editor's version.
import { h, modal } from './dom.js'
import { lineDiff } from './preserve.js'
import { app } from './state.js'
import { t } from './i18n.js'

export function createBanner(ctx) {
  function show(kids, kind = '') {
    const b = document.querySelector('#banner')
    b.className = kind
    b.replaceChildren(...kids)
    b.hidden = false
  }

  function hide() {
    document.querySelector('#banner').hidden = true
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

  return { show, hide, conflict, showDiff }
}
