// Heading outline of the page. A side rail on wide panes, an overlay drawer on narrow
// ones. The heading being read is marked; a click goes there, in the page or the source.
import { lineOf } from '../../html-core/index.mjs'
import { $, h } from './dom.js'
import { headingAt, headings } from './headings.js'
import { iconClose } from './icons.js'
import { app } from './state.js'
import { t } from './i18n.js'

const narrowPane = matchMedia('(max-width: 700px)')

export function createOutline(ctx) {
  let items = []
  let here = null // the location of the heading being read

  function toggle(show = $('#outline').hidden) {
    $('#outline').hidden = !show
    $('#outline-shade').hidden = !show
    $('#btn-outline').classList.toggle('on', show)
    $('#btn-outline').setAttribute('aria-pressed', String(show))
    // storage can be blocked; the panel still opens, it is just not remembered
    try {
      if (!narrowPane.matches) localStorage.setItem('mir-outline', show ? '1' : '0')
    } catch {}
    if (!show) return
    render()
    ctx.editor.whereNow()
    if (narrowPane.matches) ($('#outline [aria-current]') ?? $('#outline .ol-item'))?.focus()
  }
  // Put the drawer away (a rail stays) and go back to where the person was.
  function dismiss(focus = () => $('#btn-outline').focus()) {
    if (!narrowPane.matches || $('#outline').hidden) return
    toggle(false)
    focus()
  }

  function syncPreference() {
    let open = false
    try {
      open = localStorage.getItem('mir-outline') === '1'
    } catch {}
    toggle(!narrowPane.matches && open)
  }
  narrowPane.addEventListener('change', syncPreference)

  async function go(it) {
    if (ctx.source.shown()) {
      const { starts } = ctx.editor.indexFor()
      ctx.source.revealLines(lineOf(starts, it.loc))
      return dismiss(() => ctx.source.focus())
    }
    mark(it.loc)
    ctx.editor.selectLoc(it.loc)
    dismiss(() => ctx.editor.focusPage())
  }

  function mark(loc) {
    here = loc
    for (const b of $('#outline').querySelectorAll('.ol-item')) {
      const on = Number(b.dataset.loc) === loc
      if (on) b.setAttribute('aria-current', 'location')
      else b.removeAttribute('aria-current')
    }
  }
  // The page scrolled, or the cursor moved in the source: `loc` is somewhere below it.
  const at = (loc) => !$('#outline').hidden && mark(headingAt(items, loc))

  function render() {
    const o = $('#outline')
    if (o.hidden || app.text == null) return
    items = headings(ctx.editor.indexFor().index)
    o.replaceChildren(
      h('div', { class: 'ol-head' }, h('span', {}, t('outline')), h('button', { class: 'ghost icon ol-close', type: 'button', title: `${t('close')} (Esc)`, 'aria-label': t('close'), onclick: () => dismiss() }, iconClose())),
      ...(items.length
        ? items.map((it) => h('button', { class: 'ol-item', style: `padding-left: ${10 + it.depth * 12}px`, title: it.text, 'data-loc': it.loc, onclick: () => void go(it) }, it.text))
        : [h('div', { class: 'ol-none' }, t('outline.none'))]),
    )
    mark(here)
  }
  $('#outline').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return e.preventDefault(), dismiss()
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const all = [...$('#outline').querySelectorAll('.ol-item')]
    all[Math.max(0, Math.min(all.length - 1, all.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  })

  return { toggle, render, syncPreference, at, dismiss }
}
