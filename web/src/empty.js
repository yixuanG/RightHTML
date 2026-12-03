// No file open yet: a card with the open button and the most recent files.
import { $, h, MOD } from './dom.js'
import { auth } from './api.js'
import { iconFiles } from './icons.js'
import { t } from './i18n.js'

export function createEmpty(ctx) {
  async function show() {
    $('#body').hidden = true
    const empty = $('#empty')
    const itemsList = h('div', { class: 'empty-list' })
    empty.hidden = false
    empty.replaceChildren(
      h(
        'div',
        { class: 'empty-card' },
        h('h1', { class: 'empty-title' }, t('empty.title')),
        h('button', { class: 'primary empty-open', onclick: () => ctx.picker.open() }, iconFiles(), t('file.open'), h('kbd', {}, `${MOD}P`)),
        itemsList,
      ),
    )
    ctx.events.connect()
    const { root, items } = await ctx.picker.loadFileList().catch(() => ({ root: '', items: [] }))
    if (empty.hidden || !itemsList.isConnected) return
    const recent = items.filter((item) => item.recent)
    const candidates = recent.length ? recent : items
    if (candidates.length) {
      itemsList.replaceChildren(
        h('h2', { title: root }, recent.length ? t('empty.recent') : t('empty.project')),
        ...candidates.slice(0, 8).map((it) => ctx.picker.fileRow(it, () => ctx.tabs.switchTo(it.path))),
      )
    } else if (!auth.lost) {
      itemsList.textContent = t('empty.hint')
    }
  }

  function hide() {
    $('#empty').hidden = true
    $('#body').hidden = false
  }

  return { show, hide }
}
