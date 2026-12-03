// ⌘P file picker. Typing filters the project's Markdown files; typing a path
// that does not exist yet offers to create it.
import { $, h, modal } from './dom.js'
import { api } from './api.js'
import { app } from './state.js'
import { t } from './i18n.js'

export function createPicker(ctx) {
  async function loadFileList() {
    const [st, fl] = await Promise.all([api.get('/api/state'), api.get('/api/files')])
    const seen = new Set()
    const items = []
    for (const r of st.recent) seen.add(r.path), items.push({ ...r, recent: true })
    for (const f of fl.files) if (!seen.has(f.path)) items.push(f)
    return { root: fl.root, items }
  }

  function fuzzy(q, s) {
    q = q.toLowerCase()
    s = s.toLowerCase()
    let i = 0
    let score = 0
    let last = -1
    for (const c of q) {
      const j = s.indexOf(c, i)
      if (j < 0) return -1
      score += j === last + 1 ? 3 : 1
      last = j
      i = j + 1
    }
    return score - s.length * 0.01
  }

  function fileRow(file, action, selected = false) {
    const directory = file.rel.slice(0, file.rel.lastIndexOf('/') + 1)
    return h(
      'button',
      { class: `pick-item${selected ? ' sel' : ''}`, title: file.rel, onclick: action },
      h('span', { class: 'pick-name' }, file.name),
      directory && h('span', { class: 'pick-rel' }, directory),
    )
  }

  async function open() {
    if ($('#file-search')) return $('#file-search').focus()
    ctx.quote.close()
    const input = h('input', {
      id: 'file-search',
      placeholder: t('picker.placeholder'),
      'aria-label': t('picker.aria'),
      spellcheck: 'false',
      autofocus: true,
    })
    const list = h('div', { class: 'pick-list' }, h('div', { class: 'pick-none', role: 'status' }, t('picker.loading')))
    const error = h('div', { class: 'pick-error', role: 'status', hidden: true })
    const close = modal(t('file.open'), h('div', { class: 'picker' }, input, error, list))
    let items
    let sel = 0
    let busy = false

    async function choose(path, create = false) {
      if (busy) return
      busy = true
      error.hidden = true
      try {
        if (create) {
          if (ctx.editor.hasLocalEdits()) await ctx.files.save({ quiet: true })
          if (ctx.editor.hasLocalEdits()) return close()
          const file = await api.send('POST', '/api/current', { path, create: true })
          path = file.path
        }
        if ((await ctx.tabs.switchTo(path)) || app.pendingDisk) close()
        else {
          error.textContent = t('picker.openError')
          error.hidden = false
        }
      } catch (e) {
        error.textContent = t('picker.createFailed', { msg: e.message })
        error.hidden = false
      } finally {
        busy = false
      }
    }

    function render() {
      if (!items) return
      const q = input.value.trim()
      const matches = q
        ? items
            .map((it) => [fuzzy(q, it.rel), it])
            .filter(([score]) => score >= 0)
            .sort((a, b) => b[0] - a[0])
            .map(([, it]) => it)
        : items
      const shown = matches.slice(0, 60)
      const creatable = /\.(md|markdown|mdx|txt)$/i.test(q) && !items.some((it) => it.rel === q || it.path === q)
      const rows = shown.map((it, i) => fileRow(it, () => choose(it.path), i === sel))
      if (creatable) {
        rows.push(
          h(
            'button',
            { class: `pick-item create${sel === shown.length ? ' sel' : ''}`, onclick: () => choose(q, true) },
            t('picker.create', { name: q }),
          ),
        )
      } else if (!shown.length) {
        rows.push(h('div', { class: 'pick-none', role: 'status' }, q ? t('picker.noMatch') : t('picker.typeToCreate')))
      }
      // Not replaceChildren(..., null): the DOM would print the null as text.
      list.replaceChildren(...rows)
      list.querySelector('.sel')?.scrollIntoView({ block: 'nearest' })
    }

    input.addEventListener('input', () => {
      sel = 0
      render()
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      const options = list.querySelectorAll('.pick-item')
      if (!options.length) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const step = e.key === 'ArrowDown' ? 1 : -1
        sel = Math.max(0, Math.min(sel + step, options.length - 1))
        render()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        options[sel]?.click()
      }
    })
    try {
      const files = await loadFileList()
      items = files.items
      if (input.isConnected) render()
    } catch (e) {
      list.replaceChildren(h('div', { class: 'pick-none', role: 'status' }, t('picker.readError', { msg: e.message })))
    }
  }

  return { open, loadFileList, fileRow }
}
