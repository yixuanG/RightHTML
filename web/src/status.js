// The save state beside the file name ("Unsaved", "Saving", "Saved"), and the title.
import { $ } from './dom.js'
import { app } from './state.js'
import { t } from './i18n.js'

const TEXT = { unsaved: 'unsaved', saving: 'status.saving', saved: 'status.saved' }
let timer = 0

// '' | 'unsaved' | 'saving' | 'saved' (goes by itself) | 'failed' (the bar below says why)
export function setSave(state) {
  clearTimeout(timer)
  const s = $('#save')
  s.dataset.state = state
  $('#save-text').textContent = TEXT[state] ? t(TEXT[state]) : ''
  s.title = state === 'failed' ? t('unsaved') : $('#save-text').textContent
  if (state === 'saved') timer = setTimeout(() => setSave(''), 1500)
}

export function setDirty(d) {
  app.dirty = d
  const now = $('#save').dataset.state
  if (d ? now !== 'failed' && now !== 'saving' : now === 'unsaved' || now === 'failed') setSave(d ? 'unsaved' : '')
  document.title = `${d ? '● ' : ''}${app.name || 'RightHTML'}`
  document.querySelector('#tabs .tab.on')?.classList.toggle('dirty', d)
}
