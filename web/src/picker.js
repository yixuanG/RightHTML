// ⌘P file picker. Typing filters the project's HTML files; a name that does not exist
// yet can be created.
import { $, h, modal } from './dom.js'
import { api } from './api.js'
import { pickRows } from './filelist.js'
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

  function fileRow(file, action, attrs = {}) {
    const directory = file.rel.slice(0, file.rel.lastIndexOf('/') + 1)
    return h(
      'button',
      { class: 'pick-item', type: 'button', title: file.rel, onclick: action, ...attrs },
      h('span', { class: 'pick-name' }, file.name),
      directory && h('span', { class: 'pick-rel' }, directory),
      file.path === app.path && h('span', { class: 'pick-now' }, t('picker.current')),
    )
  }

  // `fresh`: for a new file, so only a name is asked for.
  async function open({ fresh = false } = {}) {
    if ($('#file-search')) return $('#file-search').focus()
    ctx.quote.close()
    const input = h('input', {
      id: 'file-search',
      placeholder: t(fresh ? 'picker.typeToCreate' : 'picker.placeholder'),
      'aria-label': t('picker.aria'),
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'pick-list',
      'aria-autocomplete': 'list',
      spellcheck: 'false',
      autocomplete: 'off',
      autofocus: true,
    })
    const list = h('div', { class: 'pick-list', id: 'pick-list', role: 'listbox', 'aria-label': t('file.open') }, h('div', { class: 'pick-none', role: 'status' }, t('picker.loading')))
    const error = h('div', { class: 'pick-error', role: 'alert', hidden: true })
    const close = modal(t(fresh ? 'empty.new' : 'file.open'), h('div', { class: 'picker' }, input, error, list, h('div', { class: 'pick-keys', 'aria-hidden': 'true' }, t('picker.keys'))))
    let items
    let root = ''
    let sel = 0
    let busy = false

    async function choose(path, create = false) {
      if (busy) return
      busy = true
      error.hidden = true
      try {
        if (create) {
          await ctx.editor.finish()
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
      const rows = pickRows(items, input.value).filter((row) => !fresh || (input.value.trim() && (row.create || row.file.rel.startsWith(input.value.trim()))))
      sel = Math.max(0, Math.min(sel, rows.length - 1))
      const out = []
      let group = null
      rows.forEach((row, i) => {
        if (row.group && row.group !== group) out.push(h('div', { class: 'pick-group', role: 'presentation' }, t(`picker.${(group = row.group)}`)))
        const attrs = { id: `pick-${i}`, role: 'option', tabindex: '-1', 'aria-selected': String(i === sel) }
        out.push(
          row.file
            ? fileRow(row.file, () => choose(row.file.path), attrs)
            : h('button', { class: 'pick-item create', type: 'button', title: `${root}/${row.create}`, onclick: () => choose(row.create, true), ...attrs }, h('span', { class: 'pick-name' }, t('picker.create', { name: row.create })), h('span', { class: 'pick-rel' }, t('picker.in', { dir: root.split('/').pop() || root }))),
        )
      })
      if (!rows.length) out.push(h('div', { class: 'pick-none', role: 'status' }, input.value.trim() ? t('picker.noMatch') : fresh ? '' : t('picker.typeToCreate')))
      list.replaceChildren(...out)
      input.setAttribute('aria-activedescendant', rows.length ? `pick-${sel}` : '')
      list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    }

    input.addEventListener('input', () => {
      sel = 0
      render()
    })
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        sel += e.key === 'ArrowDown' ? 1 : -1
        render()
      } else if (e.key === 'Enter') {
        e.preventDefault()
        list.querySelector('[aria-selected=true]')?.click()
      }
    })
    async function load() {
      try {
        ;({ items, root } = await loadFileList())
        if (input.isConnected) render()
      } catch (e) {
        list.replaceChildren(h('div', { class: 'pick-none', role: 'alert' }, t('picker.readError', { msg: e.message }), ' ', h('button', { class: 'secondary', type: 'button', onclick: load }, t('picker.retry'))))
      }
    }
    await load()
  }

  return { open, loadFileList, fileRow }
}
