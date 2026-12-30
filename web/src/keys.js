// Global shortcuts. They fire before the editor sees the key, so ⌘S / ⌘P / ⌘L
// work in source mode too. Inside the page the runtime forwards them.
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
      const redo = k === 'y' && !isMac
      // undo and redo of page edits, unless what has the focus keeps its own history
      if ((k === 'z' || redo) && !ctx.source.shown() && !e.target.closest?.('input, textarea, [contenteditable]') && !document.querySelector('dialog[open]')) {
        e.preventDefault()
        ctx.editor.undo(redo || e.shiftKey)
      } else if (k === 's') e.preventDefault(), ctx.files.save()
      else if (k === 'p') e.preventDefault(), ctx.picker.open()
      else if (k === 'l') e.preventDefault(), ctx.quote.open()
      else if (k === 'e' && !ctx.source.shown()) e.preventDefault(), ctx.editor.setMode(app.mode === 'edit' ? 'interact' : 'edit')
    },
    true,
  )

  // The browser asks before the tab goes while something is not on disk yet.
  addEventListener('beforeunload', (e) => {
    if (!ctx.editor.hasLocalEdits() && !app.saving) return
    e.preventDefault()
    void ctx.editor.finish().then(() => ctx.files.save({ quiet: true }))
  })

  // Leaving the tab or window is the last chance to flush an autosave.
  document.addEventListener(
    'visibilitychange',
    () => document.hidden && app.dirty && app.autosave !== false && ctx.files.save({ quiet: true }),
  )
}
