// The status text and the unsaved dot.
import { $ } from './dom.js'
import { app } from './state.js'

export function setStatus(text, kind = '') {
  const s = $('#status')
  s.textContent = text
  s.className = kind
}

export function setDirty(d) {
  app.dirty = d
  $('#dirty').hidden = !d
  document.title = `${d ? '● ' : ''}${app.name || 'RightHTML'}`
  document.querySelector('#tabs .tab.on')?.classList.toggle('dirty', d)
}
