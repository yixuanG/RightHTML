// No file open: what this is, how to open or create a file, and the most recent ones.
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
        h('p', { class: 'empty-about' }, t('empty.about', { key: MOD === '⌘' ? '⌘L' : 'Ctrl+L' })),
        h(
          'div',
          { class: 'empty-acts' },
          h('button', { class: 'primary empty-open', onclick: () => ctx.picker.open() }, iconFiles(), t('file.open'), h('kbd', {}, MOD === '⌘' ? '⌘P' : 'Ctrl+P')),
          h('button', { class: 'secondary empty-open', onclick: () => ctx.picker.open({ fresh: true }) }, t('empty.new')),
        ),
        itemsList,
      ),
    )
    ctx.events.connect()
    async function load() {
      const files = await ctx.picker.loadFileList().catch((e) => ({ error: e }))
      if (empty.hidden || !itemsList.isConnected || auth.lost) return
      if (files.error) return itemsList.replaceChildren(h('p', { role: 'alert' }, t('picker.readError', { msg: files.error.message })), h('button', { class: 'secondary', onclick: load }, t('picker.retry')))
      const recent = files.items.filter((item) => item.recent)
      const candidates = recent.length ? recent : files.items
      if (!candidates.length) return itemsList.replaceChildren(h('p', {}, t('empty.hint'), ' ', t('picker.typeToCreate')))
      itemsList.replaceChildren(h('h2', { title: files.root }, recent.length ? t('empty.recent') : t('empty.project')), ...candidates.slice(0, 8).map((it) => ctx.picker.fileRow(it, () => ctx.tabs.switchTo(it.path))))
    }
    await load()
  }

  function hide() {
    $('#empty').hidden = true
    $('#body').hidden = false
  }

  return { show, hide }
}
