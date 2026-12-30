// "AI 编辑": point at an element or select text, write one instruction, send it
// to the chat. The quote carries the source lines and a CSS selector, so the
// agent can find the exact markup. It refuses to submit if the file moved under
// it or has unsaved problems.
import { $, h, toast, MOD } from './dom.js'
import { api } from './api.js'
import { iconClose, iconSend } from './icons.js'
import { app } from './state.js'
import { lang, t } from './i18n.js'
import { t3Thread, usesComposer } from './prefs.js'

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

  async function open() {
    if (ui) return ui.input.focus()
    if (!app.path) return toast(t('quote.selectFirst'))
    const q = ctx.source.shown() ? ctx.source.selection() : await ctx.editor.currentQuote()
    if (!q) return toast(t('quote.selectFirst'))
    openWith(q)
  }

  // Turn what the page (or the source view) reports into quote fields.
  function fields(q) {
    if (q.kind === 'source') return { text: q.text, lines: q.lines, heading: q.heading }
    const info = q.loc != null ? ctx.editor.describeLoc(q.loc) : null
    const src = app.text ?? ''
    let text = q.text
    let lines = info?.lines
    if (q.kind === 'element') {
      text = q.exact && info ? src.slice(info.entry.start, info.entry.end) : q.html || q.text
      if (text.length > 6000) text = `${text.slice(0, 6000)}…`
    } else if (info) {
      // narrow the lines to where the selected words sit in the element's source
      const first = (q.text || '').split('\n')[0].trim().slice(0, 40)
      const at = first ? src.indexOf(first, info.entry.start) : -1
      if (at >= 0 && at < info.entry.end) {
        const { starts } = ctx.editor.indexFor()
        const lineAt = (o) => {
          let lo = 0
          let hi = starts.length - 1
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1
            if (starts[mid] <= o) lo = mid
            else hi = mid - 1
          }
          return lo + 1
        }
        const last = (q.text || '').trim().split('\n').pop().trim().slice(-40)
        const end = last ? src.indexOf(last, at) : -1
        const a = lineAt(at)
        const b = end >= 0 && end < info.entry.end ? lineAt(end) : a
        lines = a === b ? `${a}` : `${a}-${b}`
      }
    }
    // the selector only says something the lines don't for generated elements
    return { text, lines, heading: info?.heading, selector: q.exact ? undefined : q.selector || undefined }
  }

  // mayWrite: false when a page that may not write opened the box (⌘L pressed in
  // a page whose scripts run without Allow, which they could send too). Then
  // submitting does not save the text first; with unsaved text it asks to save.
  function openWith(q, { mayWrite = true } = {}) {
    if (ui) return ui.input.focus()
    if (!q || !app.path) return toast(t('quote.selectFirst'))
    const { text, lines, heading, selector } = fields(q)
    if (!text?.trim()) return toast(t('quote.selectFirst'))
    const source = app.path
    const textAtOpen = app.text
    // the anchor rectangle in this window: page rects are relative to the iframe
    const frameRect = q.inShell ? { left: 0, top: 0 } : $('#page')?.getBoundingClientRect() ?? { left: 0, top: 0 }
    const anchor = q.rect
      ? { left: frameRect.left + q.rect.left, top: frameRect.top + q.rect.top, bottom: frameRect.top + q.rect.top + q.rect.height }
      : { left: 24, top: 80, bottom: 80 }
    const lifecycle = new AbortController()
    const { signal } = lifecycle
    const input = h('textarea', { rows: 2, 'aria-label': t('quote.inputAria'), placeholder: t('quote.placeholder') })
    const error = h('div', { class: 'qp-error', id: 'qp-error', role: 'alert', hidden: true })
    // Shown when no chat is listening for quotes (any harness without the composer
    // bridge): the reference is copied instead, for the person to paste.
    // In a T3 Code thread's preview, Send posts the quote to that thread as a message and
    // the other button copies the reference: T3 has no way to fill its prompt box.
    const thread = t3Thread()
    const fallback = h('div', { class: 'qp-fallback', hidden: true }, t(thread ? 'quote.threadHint' : 'quote.copyFallbackHint'))
    const label = h('span', {}, t('quote.add'))
    const addBtn = h('button', { class: 'primary', onclick: () => submit('insert') }, label, h('kbd', {}, '↵'))
    const sendBtn = h(
      'button',
      { class: 'ghost weak', onclick: () => submit('send') },
      iconSend(),
      t('quote.send'),
      h('kbd', {}, MOD === '⌘' ? '⌘↵' : 'Ctrl+↵'),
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
        h('div', { class: 'qp-actions' }, sendBtn, addBtn),
      ),
    )
    ui = { box, input, lifecycle }
    document.body.append(box)

    function place() {
      const viewportBottom = visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight
      const minTop = Math.max(visualViewport?.offsetTop ?? 0, $('#bar').getBoundingClientRect().bottom) + 8
      box.style.maxHeight = `${Math.max(0, viewportBottom - minTop - 8)}px`
      const left = Math.max(12, Math.min(anchor.left, innerWidth - box.offsetWidth - 12))
      const bottom = viewportBottom - box.offsetHeight - 8
      const top = anchor.bottom + 8 <= bottom ? anchor.bottom + 8 : anchor.top - box.offsetHeight - 8
      box.style.left = `${left}px`
      box.style.top = `${Math.max(minTop, Math.min(top, bottom))}px`
    }

    input.addEventListener('input', () => {
      input.style.height = 'auto'
      input.style.height = `${Math.min(132, input.scrollHeight)}px`
      clearError()
      sendBtn.classList.toggle('weak', !input.value.trim())
      place()
    })
    box.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'Escape') {
        e.preventDefault()
        close(true)
      }
      const send = e.metaKey || e.ctrlKey
      if (e.key !== 'Enter' || e.shiftKey || (e.target !== input && !send)) return
      e.preventDefault()
      void submit(send && !sendBtn.hidden ? 'send' : 'insert')
    })
    addEventListener('pointerdown', (e) => { if (!box.contains(e.target)) close() }, { capture: true, signal })
    addEventListener('resize', place, { signal })
    visualViewport?.addEventListener('resize', place, { signal })
    place()
    input.focus({ preventScroll: true })

    let composer = true
    function setComposer(on) {
      composer = on
      fallback.hidden = on
      sendBtn.hidden = !on && !thread
      label.textContent = t(on ? 'quote.add' : 'quote.copy')
      if (box.isConnected) place()
    }
    const hasComposer = () =>
      usesComposer() ? api.get('/api/state').then((s) => s.composer !== false, () => true) : Promise.resolve(false)
    void hasComposer().then((on) => { if (!signal.aborted) setComposer(on) })

    function clearError() {
      error.hidden = true
      input.removeAttribute('aria-describedby')
    }
    function showError(message) {
      error.textContent = message
      error.hidden = false
      input.setAttribute('aria-describedby', 'qp-error')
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
      clearError()
      try {
        if (app.path === source && ctx.editor.hasLocalEdits()) {
          if (!mayWrite) return showError(t('quote.saveFirst'))
          await ctx.files.save({ quiet: true })
        }
        if (signal.aborted) return
        const composerAvailable = await hasComposer()
        if (signal.aborted) return
        if (app.path !== source || app.text !== textAtOpen || (q.kind !== 'source' && !ctx.editor.canReadPreview())) {
          return showError(t('quote.stale'))
        }
        if (app.pendingDisk || ctx.editor.hasLocalEdits()) {
          showError(t('quote.resolveFirst'))
          return
        }
        setComposer(composerAvailable)
        if (thread && mode === 'send') {
          await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, selector, thread, lang })
          toast(t('quote.sentThread'), 'ok')
        } else if (!composer) {
          const { ref } = await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, mode: 'clipboard', selector })
          const line = prompt ? `${ref} ${prompt}` : `${ref} `
          if (!(await copyText(line))) {
            // the browser refused the clipboard: leave the line where it can be copied by hand
            input.value = line
            input.select()
            return showError(t('quote.copyManual'))
          }
          toast(t('quote.copied'), 'ok')
        } else {
          await api.send('POST', '/api/quote', { source, text, prompt, lines, heading, selector, mode })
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
    const { box, lifecycle } = ui
    ui = null
    lifecycle.abort()
    box.remove()
    if (refocus) ctx.editor.focusPage()
  }

  return { open, openWith, close, copyText }
}
