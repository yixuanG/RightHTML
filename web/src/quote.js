// "AI 编辑": select text, write one instruction, send it to the chat.
// The popover sits next to the selection, follows scrolling, and refuses to
// submit if the document moved under it or the file has unsaved problems.
import { $, h, toast, MOD } from './dom.js'
import { api } from './api.js'
import { hlKey } from './editor.js'
import { iconClose, iconSend } from './icons.js'
import { app } from './state.js'
import { t } from './i18n.js'

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = h('textarea', { style: 'position:fixed;opacity:0;pointer-events:none' })
    area.value = text
    document.body.append(area)
    area.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {}
    area.remove()
    return ok
  }
}

export function createQuote(ctx) {
  let ui = null

  function open() {
    if (ui) return ui.input.focus()
    const info = ctx.editor.selection()
    if (!info) return toast(t('quote.selectFirst'))

    const { view, from, to, text, lines, heading } = info
    const source = app.path
    const selectedDoc = view.state.doc
    const lifecycle = new AbortController()
    const { signal } = lifecycle
    ctx.locate.cancelPendingClear()
    view.dispatch(view.state.tr.setMeta(hlKey, { from, to, cls: 'mir-hl' }))
    const input = h('textarea', { rows: 2, 'aria-label': t('quote.inputAria'), placeholder: t('quote.placeholder') })
    const error = h('div', { class: 'qp-error', role: 'status', hidden: true })
    // Shown when no chat is listening for quotes (any harness without the composer
    // bridge): the reference is copied instead, for the person to paste.
    const fallback = h('div', { class: 'qp-fallback', hidden: true }, t('quote.copyFallbackHint'))
    const addBtn = h('button', { class: 'primary', title: `${t('quote.add')} (↵)`, onclick: () => submit('insert') }, t('quote.add'))
    const sendBtn = h(
      'button',
      { class: 'ghost', title: `${t('quote.send')} (${MOD}↵)`, onclick: () => submit('send') },
      iconSend(),
      t('quote.send'),
    )
    const box = h(
      'div',
      { class: 'qp', role: 'dialog', 'aria-label': t('ai.edit') },
      h(
        'div',
        { class: 'qp-head' },
        h('strong', {}, t('ai.edit')),
        h(
          'button',
          { class: 'ghost icon', title: `${t('close')} (Esc)`, 'aria-label': t('quote.closeAria'), onclick: () => close(true) },
          iconClose(),
        ),
      ),
      h(
        'blockquote',
        { class: 'qp-quote' },
        h('div', { class: 'qp-location', title: app.rel }, `${app.name}${lines ? `:${lines}` : ''}`),
        h('div', { class: 'qp-text' }, text.replace(/\s+/g, ' ').slice(0, 240)),
      ),
      input,
      fallback,
      error,
      h(
        'div',
        { class: 'qp-footer' },
        h('span', { class: 'qp-hint' }, t('quote.newline')),
        h('div', { class: 'qp-actions' }, sendBtn, addBtn),
      ),
    )
    ui = { box, input, lifecycle, view }
    document.body.append(box)

    function place() {
      if (view.isDestroyed) return close()
      const range = hlKey.getState(view.state).find()[0]
      const viewportBottom = visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight
      const minTop = Math.max(visualViewport?.offsetTop ?? 0, $('#bar').getBoundingClientRect().bottom) + 8
      box.style.maxHeight = `${Math.max(0, viewportBottom - minTop - 8)}px`
      const start = view.coordsAtPos(range?.from ?? view.state.selection.from)
      const end = view.coordsAtPos(range?.to ?? view.state.selection.to, -1)
      const left = Math.max(12, Math.min(start.left, innerWidth - box.offsetWidth - 12))
      const bottom = viewportBottom - box.offsetHeight - 8
      const top = end.bottom + 8 <= bottom ? end.bottom + 8 : start.top - box.offsetHeight - 8
      box.style.left = `${left}px`
      box.style.top = `${Math.max(minTop, Math.min(top, bottom))}px`
    }

    input.addEventListener('input', () => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(132, input.scrollHeight)}px`
      error.hidden = true
      place()
    })
    box.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
      if (e.target !== input || e.key !== 'Enter' || e.shiftKey) return
      e.preventDefault()
      void submit(e.metaKey || e.ctrlKey ? 'send' : 'insert')
    })
    addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) close() }, { capture: true, signal })
    $('#scroller').addEventListener('scroll', place, { passive: true, signal })
    addEventListener('resize', place, { signal })
    visualViewport?.addEventListener('resize', place, { signal })
    place()
    input.focus({ preventScroll: true })

    let composer = true
    function setComposer(on) {
      composer = on
      fallback.hidden = on
      sendBtn.hidden = !on
      addBtn.textContent = t(on ? 'quote.add' : 'quote.copy')
      addBtn.title = `${addBtn.textContent} (↵)`
      if (box.isConnected) place()
    }
    const hasComposer = () => api.get('/api/state').then((s) => s.composer !== false, () => true)
    void hasComposer().then((on) => { if (!signal.aborted) setComposer(on) })

    function showError(message) {
      error.textContent = message
      error.hidden = false
      if (box.isConnected) place()
    }

    async function submit(mode) {
      if (addBtn.disabled) return
      const prompt = input.value.trim()
      if (mode === 'send' && !prompt) {
        showError(t('quote.needInstruction'))
        input.focus()
        return
      }
      addBtn.disabled = sendBtn.disabled = true
      box.setAttribute('aria-busy', 'true')
      error.hidden = true
      try {
        if (app.path === source && ctx.editor.hasLocalEdits()) await ctx.files.save({ quiet: true })
        if (signal.aborted) return
        if (!view.state.doc.eq(selectedDoc)) return showError(t('quote.stale'))
        if (app.pendingDisk || ctx.editor.hasLocalEdits()) {
          showError(t('quote.resolveFirst'))
          return
        }
        setComposer(await hasComposer())
        if (!composer) {
          const { ref } = await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, mode: 'clipboard' })
          const line = prompt ? `${ref} ${prompt}` : `${ref} `
          if (!(await copyText(line))) {
            // the browser refused the clipboard: leave the line where it can be copied by hand
            input.value = line
            input.select()
            return showError(t('quote.copyManual'))
          }
          toast(t('quote.copied'), 'ok')
        } else {
          await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, mode })
          toast(t('quote.queued'), 'ok')
        }
        if (ui?.box === box) close(true)
      } catch (e) {
        showError(e.status === 429 ? t('quote.full') : t('quote.failed', { msg: e.message }))
      } finally {
        addBtn.disabled = sendBtn.disabled = false
        box.removeAttribute('aria-busy')
      }
    }
  }

  function close(refocus = false) {
    if (!ui) return
    const { box, lifecycle, view } = ui
    ui = null
    lifecycle.abort()
    box.remove()
    if (!view.isDestroyed) {
      view.dispatch(view.state.tr.setMeta(hlKey, null))
      if (refocus) view.focus()
    }
  }

  return { open, close }
}
