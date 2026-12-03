// Heading outline. A side rail on wide panes, an overlay drawer on narrow ones.
import { $, h, scrollBehavior } from './dom.js'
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
    if (o.hidden || !app.crepe) return
    const view = ctx.editor.view()
    const items = []
    view.state.doc.forEach((n, off) => {
      if (n.type.name === 'heading' && n.textContent.trim())
        items.push({ level: n.attrs.level || 1, text: n.textContent, pos: off })
    })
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
                onclick: () => {
                  if (!$('#source').hidden) ctx.source.toggle()
                  view.nodeDOM(it.pos)?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'start' })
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
