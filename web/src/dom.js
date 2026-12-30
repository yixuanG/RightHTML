// Tiny DOM helpers. No framework: the editor is one page with a few dialogs.
import { iconClose } from './icons.js'
import { t } from './i18n.js'

export const $ = (s, el = document) => el.querySelector(s)

// h('div', { class: 'x', onclick: fn }, child, ...)
// Attributes starting with "on" become listeners; true sets an empty attribute,
// false/null omits it. Nodes and strings can be mixed freely.
export const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (v !== false && v != null) el.setAttribute(k, v === true ? '' : v)
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k.nodeType ? k : document.createTextNode(k))
  return el
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
export const MOD = isMac ? '⌘' : 'Ctrl'
export const scrollBehavior = () =>
  matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'

export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}` }, msg)
  $('#toasts').append(t)
  setTimeout(() => t.classList.add('out'), 2200)
  setTimeout(() => t.remove(), 2600)
}

// Native <dialog> as a modal. Returns a close() that also restores focus.
export function modal(title, body, { onclose = null } = {}) {
  const trigger = document.activeElement
  const close = () => {
    if (!wrap.isConnected) return
    wrap.close()
    wrap.remove()
    trigger?.focus()
    onclose?.()
  }
  const wrap = h(
    'dialog',
    {
      class: 'modal-wrap',
      'aria-label': title,
      onclick: (e) => e.target === wrap && close(),
      oncancel: (e) => {
        e.preventDefault()
        close()
      },
    },
    h(
      'div',
      { class: 'modal' },
      h(
        'div',
        { class: 'modal-head' },
        h('b', {}, title),
        h('button', { class: 'ghost icon', 'aria-label': t('close'), onclick: close }, iconClose()),
      ),
      body,
    ),
  )
  document.body.append(wrap)
  wrap.showModal()
  return close
}
