// Changes to an element itself (its tag, attributes, inline style), shared by the web
// editor and the T3 Code panel. The page asks ('block-info', 'block-edit'); the editor
// answers from the source, writes, and tells the page what to change in place.
import { describeBlock, editBlock, EditError, editElement, indexElements, instrumentedStartTag, instrumentRange, invertShifts, textOf } from '../../html-core/index.mjs'

import { zh } from './strings.js'

export function blockInfo(index, loc, { locked = false, readOnly = false } = {}) {
  const entry = index.byLoc.get(loc)
  return entry ? { ...describeBlock(entry, index), locked, readOnly } : null
}

// Returns null when nothing changed, else the new text and the 'patch' messages that
// bring the open page along: `patch` forward, `revert` back (undo).
export function planBlockEdit(text, index, { loc, changes }, { root = '' } = {}) {
  const done = editBlock(text, { loc, changes: clean(changes) }, index)
  if (done.source === text) return null
  const next = indexElements(done.source)
  const { tag } = index.byLoc.get(loc)
  return {
    after: done.source,
    tag: done.tag ?? tag,
    patch: { loc, shifts: done.shifts, names: done.names, tag: done.tag, start: instrumentedStartTag(done.source, loc, next, { root }) },
    revert: { loc, shifts: invertShifts(done.shifts), names: done.names, tag: done.tag ? tag : null, start: instrumentedStartTag(text, loc, index, { root }) },
  }
}

// Removing, copying and moving a whole element ('remove' | 'copy' | 'up' | 'down').
// The page follows with 'structure' messages, or takes its parent's content anew where
// that also holds text: there the text between elements has to match the source exactly.
const ACTIONS = ['remove', 'copy', 'up', 'down']
export function planElementEdit(text, index, { loc, action }, { root = '' } = {}) {
  if (!ACTIONS.includes(action)) throw new EditError('unknown action')
  const done = editElement(text, { loc, action }, index)
  const next = indexElements(done.source)
  const entry = index.byLoc.get(loc)
  const parent = entry.parent != null ? index.byLoc.get(entry.parent) : null
  const plan = { after: done.source, tag: entry.tag, at: done.at }
  const mixed = parent?.node === entry.node.parentNode && parent.innerEnd != null && (parent.node.childNodes || []).some((n) => n.nodeName === '#text' && n.value.trim())
  if (mixed) {
    const into = (source, idx, other) => {
      const p = idx.byLoc.get(parent.loc)
      const q = other.byLoc.get(parent.loc)
      return { type: 'reloc', from: q.innerEnd, delta: p.innerEnd - q.innerEnd, inner: { loc: parent.loc, html: instrumentRange(source, p.innerStart, p.innerEnd, idx, { root }) } }
    }
    return { ...plan, patch: { ...into(done.source, next, index), select: done.at }, revert: { ...into(text, index, next), select: loc } }
  }
  const back = done.map.map(({ from, to, delta }) => ({ from: from + delta, to: to == null ? null : to + delta, delta: -delta }))
  if (action === 'remove') {
    // to come back, it needs a place: after or before an element that is still there
    const near = besides(entry, index)
    return {
      ...plan,
      patch: { type: 'structure', remove: loc, map: done.map },
      revert: near && {
        type: 'structure',
        map: [{ from: done.from, to: null, delta: done.to - done.from }],
        insert: { ...near, html: instrumentRange(text, entry.start, entry.end, index, { root }) },
        select: loc,
      },
    }
  }
  if (action === 'copy') {
    const copy = next.byLoc.get(done.at)
    return {
      ...plan,
      patch: { type: 'structure', map: done.map, insert: { after: loc, html: instrumentRange(done.source, copy.start, copy.end, next, { root }) }, select: done.at },
      revert: { type: 'structure', remove: done.at, map: [{ from: done.to, to: null, delta: done.from - done.to }], select: loc },
    }
  }
  const swap = (at, dir, other) => ({ loc: at, dir, other })
  const [was, now] = done.beside
  return {
    ...plan,
    patch: { type: 'structure', map: done.map, swap: swap(done.at, action, now), select: done.at },
    revert: { type: 'structure', map: back, swap: swap(loc, action === 'up' ? 'down' : 'up', was), select: loc },
  }
}
// The written element beside one in the same parent, by its location before the change.
function besides(entry, index) {
  const all = entry.node.parentNode?.childNodes || []
  const at = all.indexOf(entry.node)
  const locAt = (n) => {
    const l = n.sourceCodeLocation?.startTag?.startOffset
    return l != null && index.byLoc.get(l)?.node === n ? l : null
  }
  for (let i = at - 1; i >= 0; i--) if (all[i].tagName) return locAt(all[i]) == null ? null : { after: locAt(all[i]) }
  for (let i = at + 1; i < all.length; i++) if (all[i].tagName) return locAt(all[i]) == null ? null : { before: locAt(all[i]) }
  const parent = entry.parent != null ? index.byLoc.get(entry.parent) : null
  return parent?.node === entry.node.parentNode ? { into: parent.loc } : null
}

// The words of an edit that did not go in, for the clipboard. `items` come from the page.
export function wordsOf(items, index) {
  const walk = (list) =>
    (Array.isArray(list) ? list : []).map((x) => {
      const tag = x?.tag ?? index.byLoc.get(x?.loc)?.tag
      if (x?.kind === 'text') return String(x.value ?? '')
      if (tag === 'br') return '\n'
      if (Array.isArray(x?.children)) return walk(x.children)
      return index.byLoc.has(x?.loc) ? textOf(index.byLoc.get(x.loc).node) : ''
    }).join('')
  return walk(items).trim()
}

// "Text “Prepared by …”": how an element is called in a message.
export function nameOf(t, tag, node = null) {
  const key = /^h[1-6]$/.test(tag) ? 'fmt.type.h' : `fmt.type.${tag}`
  const word = t(key)
  const name = word === key ? `<${tag}>` : /^h\d$/.test(tag) ? `${word} ${tag[1]}` : word
  const text = node ? textOf(node).replace(/\s+/g, ' ').trim() : ''
  return text ? `${name} “${text.length > 16 ? `${text.slice(0, 16)}…` : text}”` : name
}

// The request comes from the page: take the three known parts as plain data.
function clean(changes) {
  const record = (o) =>
    o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).filter(([, v]) => v === null || (typeof v === 'string' && v.length <= 4000))) : undefined
  return {
    ...(typeof changes?.tag === 'string' ? { tag: changes.tag } : {}),
    attrs: record(changes?.attrs),
    style: record(changes?.style),
  }
}

// What the page's formatting controls need from the editor: their words, their colors
// (`color` reads one of the editor's CSS variables), and whether to show the hint.
const WORDS = Object.keys(zh).filter((k) => k.startsWith('fmt.') || ['ai.edit', 'close', 'file.readOnly'].includes(k))
const COLORS = { bg: 'bg', fg: 'fg', fg2: 'fg-2', line: 'line', hover: 'hover', accent: 'accent', on: 'accent-soft', warn: 'warn', err: 'err', action: 'action', onAction: 'on-action' }
export const uiMessage = (t, color) => ({
  strings: Object.fromEntries(WORDS.map((k) => [k, t(k)])),
  theme: Object.fromEntries(Object.entries(COLORS).map(([k, name]) => [k, color(name).trim()])),
  hint: !hintSeen(),
})

// The hint beside the first text opened is shown once.
const HINT_KEY = 'righthtml-format-hint'
function hintSeen() {
  try {
    return !!localStorage.getItem(HINT_KEY)
  } catch {
    return true
  }
}
export function rememberHint() {
  try {
    localStorage.setItem(HINT_KEY, '1')
  } catch {}
}
