// Global shortcuts. They fire before the editor sees the key, so ⌘S / ⌘P / ⌘L
// work while the caret is inside the document.
import { isMac } from './dom.js'
import { app } from './state.js'

export function bindKeys(ctx) {
  addEventListener(
    'keydown',
    (e) => {
      if (e.isComposing) return
      const mod = isMac ? e.metaKey : e.ctrlKey
      if (!mod) return
      const k = e.key.toLowerCase()
      if (k === 's') e.preventDefault(), ctx.files.save()
      else if (k === 'p') e.preventDefault(), ctx.picker.open()
      else if (k === 'l') e.preventDefault(), ctx.quote.open()
    },
    true,
  )

  addEventListener('beforeunload', () => {
    if (app.dirty) navigator.sendBeacon?.('/api/noop')
  })

  // Leaving the tab or window is the last chance to flush an autosave.
  document.addEventListener(
    'visibilitychange',
    () => document.hidden && app.dirty && app.autosave !== false && ctx.files.save({ quiet: true }),
  )
}
