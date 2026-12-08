// Optional /html and /html-locate slash command interception in T3 Code's composer.
// Strictly guarded against IME composition, Shift+Enter, and T3's open slash menu.
import { findMainComposerEditor, findMainComposerForm } from './composer.js'

const FILE_ARG =
  /^(?:"([^"\n]+\.html?)"|(\S+\.html?))(?::(\d+(?:-\d+)?))?(?:\s+([\s\S]*))?$/i

export function parseSlashCommand(raw) {
  const text = String(raw || '').trim()
  if (!text.startsWith('/html')) return null
  if (text === '/html') return { kind: 'open', path: '', create: false }
  if (text.startsWith('/html ')) {
    const rest = text.slice(6).trim()
    if (!rest) return { kind: 'open', path: '', create: false }
    if (rest === '--status') return { kind: 'status' }
    const mNew = /^--new\s+([\s\S]+)$/.exec(rest)
    if (mNew) {
      const p = mNew[1].trim().replace(/^"(.*)"$/, '$1')
      return { kind: 'open', path: p, create: true }
    }
    const p = rest.replace(/^"(.*)"$/, '$1')
    return { kind: 'open', path: p, create: false }
  }
  if (text === '/html-locate' || text.startsWith('/html-locate ')) {
    const args = text.slice('/html-locate'.length).trim()
    if (!args) return { kind: 'locate-usage' }
    const m = args.match(FILE_ARG)
    const file = m?.[1] ?? m?.[2]
    const lines = m?.[3]
    const excerpt = (m?.[4] ?? '').trim()
    if (file && (lines || excerpt)) return { kind: 'locate', path: file, text: excerpt, lines }
    return { kind: 'locate', path: '', text: args, lines: undefined }
  }
  return null
}

export function attachSlashCommands(host, { isEnabled, getT3, getThread, onCommand }) {
  function clearComposer(editorEl) {
    try {
      if (editorEl?.editor?.commands?.clearContent) {
        editorEl.editor.commands.clearContent(true)
      }
    } catch {}
    const store = getT3()?.draftStore
    const target = getThread()?.draftTarget
    if (store && target) {
      try {
        store.getState().setPrompt(target, '')
      } catch {}
    }
  }

  function currentPrompt(editorEl) {
    const store = getT3()?.draftStore
    const target = getThread()?.draftTarget
    const fromStore = store && target ? store.getState().getComposerDraft(target)?.prompt : undefined
    if (typeof fromStore === 'string' && fromStore.trim()) return fromStore
    return editorEl?.textContent || ''
  }

  function tryHandle(editorEl, e) {
    if (!isEnabled()) return false
    const cmd = parseSlashCommand(currentPrompt(editorEl))
    if (!cmd) return false
    e.preventDefault()
    e.stopImmediatePropagation()
    clearComposer(editorEl)
    void onCommand(cmd)
    return true
  }

  const onKeyDown = (e) => {
    if (!isEnabled()) return
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
    if (e.isComposing || e.keyCode === 229) return
    const editorEl = findMainComposerEditor(host)
    if (!editorEl) return
    const target = e.target
    if (!(target instanceof Node) || !editorEl.contains(target)) return
    // Respect T3's open slash-command / mention popup
    if (editorEl.getAttribute('aria-activedescendant')) return
    tryHandle(editorEl, e)
  }

  const onSubmit = (e) => {
    if (!isEnabled()) return
    const form = findMainComposerForm(host)
    if (!form || e.target !== form) return
    const editorEl = findMainComposerEditor(host)
    if (!editorEl) return
    tryHandle(editorEl, e)
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('submit', onSubmit, true)
  return () => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('submit', onSubmit, true)
  }
}
