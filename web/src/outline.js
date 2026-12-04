// Heading outline of the page. A side rail on wide panes, an overlay drawer on
// narrow ones. Headings come from the source, so the list does not depend on
// what the page's scripts have drawn yet.
import { textOf } from '../../html-core/index.mjs'
import { $, h } from './dom.js'
import { app } from './state.js'
import { t } from './i18n.js'

const narrowPane = matchMedia('(max-width: 700px)')

export function createOutline(ctx) {
  function toggle(show = $('#outline').hidden) {
    $('#outline').hidden = !show
    $('#btn-outline').classList.toggle('on', show)
    $('#btn-outline').setAttribute('aria-pressed', String(show))
    // storage can be blocked; the panel still opens, it is just not remembered
    try {
      if (!narrowPane.matches) localStorage.setItem('mir-outline', show ? '1' : '0')
    } catch {}
    if (show) render()
  }

  function syncPreference() {
    let open = false
    try {
      open = localStorage.getItem('mir-outline') === '1'
    } catch {}
    toggle(!narrowPane.matches && open)
  }
  narrowPane.addEventListener('change', syncPreference)

  function render() {
    const o = $('#outline')
    if (o.hidden || app.text == null) return
    const { index } = ctx.editor.indexFor()
    const items = index.list
      .filter((e) => /^h[1-6]$/.test(e.tag))
      .map((e) => ({ level: Number(e.tag[1]), text: textOf(e.node).replace(/\s+/g, ' ').trim(), loc: e.loc }))
      .filter((i) => i.text)
    const min = Math.min(...items.map((i) => i.level))
    o.replaceChildren(
      h('div', { class: 'ol-head' }, t('outline')),
      ...(items.length
        ? items.map((it) =>
            h(
              'button',
              {
                class: 'ol-item',
                style: `padding-left: ${10 + (it.level - min) * 12}px`,
                title: it.text,
                onclick: async () => {
                  const path = app.path
                  if (ctx.source.shown()) await ctx.source.toggle(false)
                  if (ctx.source.shown() || app.path !== path) return
                  ctx.editor.selectLoc(it.loc)
                  if (narrowPane.matches) {
                    toggle(false)
                    $('#btn-outline').focus()
                  }
                },
              },
              it.text,
            ),
          )
        : [h('div', { class: 'ol-none' }, t('outline.none'))]),
    )
  }

  return { toggle, render, syncPreference }
}
