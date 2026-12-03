// Read-only Markdown source view, with the same text the editor would save.
import { $ } from './dom.js'
import { app } from './state.js'

export function createSource(ctx) {
  function toggle() {
    const src = $('#source')
    src.hidden = !src.hidden
    $('#editor').hidden = !src.hidden
    $('#btn-source').classList.toggle('on', !src.hidden)
    $('#btn-source').setAttribute('aria-pressed', String(!src.hidden))
    if (!src.hidden) {
      ctx.quote.close()
      render()
    }
  }

  function render(text) {
    $('#source').textContent = text ?? (app.preserver ? ctx.editor.output().text : '')
  }

  // The pre has one text node. Find its first visible character even on a wrapped line.
  function firstVisible(top) {
    const text = $('#source').firstChild
    if (!text?.length) return null
    const range = document.createRange()
    let lo = 0
    let hi = text.length
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2)
      range.setStart(text, mid)
      range.setEnd(text, mid + 1)
      if (range.getBoundingClientRect().bottom > top) hi = mid
      else lo = mid + 1
    }
    if (lo === text.length) return null
    range.setStart(text, lo)
    range.setEnd(text, lo + 1)
    return range
  }

  return { toggle, render, firstVisible }
}
