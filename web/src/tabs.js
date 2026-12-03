// The file tab strip. Switching saves the current file first: files.openFile
// refuses to leave a file it could not save.
import { $, h } from './dom.js'
import { iconClose } from './icons.js'
import { app, storeTabs } from './state.js'
import { t as tr } from './i18n.js'

export function createTabs(ctx) {
  function add(file) {
    const t = { path: file.path, rel: file.rel, name: file.name }
    const i = app.tabs.findIndex((x) => x.path === file.path)
    if (i >= 0) app.tabs[i] = t
    else app.tabs.push(t)
    storeTabs()
    render()
  }

  function switchTo(path) {
    return path === app.path ? Promise.resolve(true) : ctx.files.openFile(path, { notify: true })
  }

  async function close(path) {
    const i = app.tabs.findIndex((t) => t.path === path)
    if (i < 0 || app.tabs.length < 2) return
    if (path === app.path) {
      const next = app.tabs[i + 1] ?? app.tabs[i - 1]
      if (!(await switchTo(next.path)) || app.path === path) return
    }
    app.tabs = app.tabs.filter((t) => t.path !== path)
    storeTabs()
    render()
    ;($('#tabs .tab.on .tab-name') ?? $('#btn-files')).focus()
  }

  function render() {
    const nav = $('#tabs')
    nav.hidden = app.tabs.length < 2
    if (nav.hidden) return
    nav.replaceChildren(
      ...app.tabs.map((t) => {
        const on = t.path === app.path
        return h(
          'div',
          { class: `tab${on ? ' on' : ''}${on && app.dirty ? ' dirty' : ''}` },
          h(
            'button',
            {
              class: 'tab-name',
              title: t.rel,
              'aria-current': on ? 'true' : null,
              onclick: () => switchTo(t.path),
              onauxclick: (e) => e.button === 1 && close(t.path),
            },
            t.name,
          ),
          h('button', { class: 'tab-x', title: tr('close'), 'aria-label': tr('tabs.close', { name: t.name }), onclick: () => close(t.path) }, iconClose()),
        )
      }),
    )
    nav.querySelector('.tab.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }

  return { add, switchTo, close, render }
}
