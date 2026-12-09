// Optional /html and /html-locate slash command interception in T3 Code's composer
// (supports both the main composer and mounted side-chat composers).
// Strictly guarded against IME composition, Shift+Enter, and T3's open slash menu.
import { findMainComposerEditor } from './composer.js'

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
  function resolveEditorTarget(editorEl) {
    const mainThread = getThread()
    if (!mainThread || !editorEl) return null
    const sidePane = editorEl.closest('[data-side-chat-pane]')
    if (sidePane) {
      const sideThreadId = sidePane.getAttribute('data-side-chat-pane')
      if (!sideThreadId || !mainThread.environmentId || sideThreadId === mainThread.threadId) return null
      const sideRef = { environmentId: mainThread.environmentId, threadId: sideThreadId }
      return { draftTarget: sideRef, targetThreadRef: sideRef }
    }
    if (editorEl !== findMainComposerEditor(host)) return null
    if (!mainThread.draftTarget) return null
    return { draftTarget: mainThread.draftTarget, targetThreadRef: mainThread.ref }
  }

  function clearComposer(editorEl, draftTarget) {
    try {
      if (editorEl?.editor?.commands?.clearContent) {
        editorEl.editor.commands.clearContent(true)
      }
    } catch {}
    const store = getT3()?.draftStore
    if (store && draftTarget) {
      try {
        store.getState().setPrompt(draftTarget, '')
      } catch {}
    }
  }

  function currentPrompt(editorEl, draftTarget) {
    const store = getT3()?.draftStore
    const fromStore = store && draftTarget ? store.getState().getComposerDraft(draftTarget)?.prompt : undefined
    if (typeof fromStore === 'string' && fromStore.trim()) return fromStore
    return editorEl?.textContent || ''
  }

  function tryHandle(editorEl, resolved, e) {
    if (!isEnabled() || !resolved) return false
    const cmd = parseSlashCommand(currentPrompt(editorEl, resolved.draftTarget))
    if (!cmd) return false
    e.preventDefault()
    e.stopImmediatePropagation()
    clearComposer(editorEl, resolved.draftTarget)
    void onCommand(cmd, { targetThreadRef: resolved.targetThreadRef })
    return true
  }

  const onKeyDown = (e) => {
    if (!isEnabled()) return
    if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
    if (e.isComposing || e.keyCode === 229) return
    const target = e.target
    if (!(target instanceof Element)) return
    const editorEl = target.closest('[data-testid="composer-editor"]')
    if (!editorEl) return
    // Respect T3's open slash-command / mention popup
    if (editorEl.getAttribute('aria-activedescendant')) return
    const resolved = resolveEditorTarget(editorEl)
    if (!resolved) return
    tryHandle(editorEl, resolved, e)
  }

  const onSubmit = (e) => {
    if (!isEnabled()) return
    const form = e.target
    if (!(form instanceof Element) || !form.matches('form[data-chat-composer-form="true"]')) return
    const editorEl = form.querySelector('[data-testid="composer-editor"]')
    if (!editorEl) return
    const resolved = resolveEditorTarget(editorEl)
    if (!resolved) return
    tryHandle(editorEl, resolved, e)
  }

  window.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('submit', onSubmit, true)
  return () => {
    window.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('submit', onSubmit, true)
  }
}
