// Inline marks (bold, italic, link, ...) on the element being edited.
//
// Not document.execCommand: it rewrites the author's own tags (<strong class=k>
// becomes <span class=k>), and what the source keeps byte for byte must stay the
// same element here. Every element under the edited root is one of:
//   [LOC]   written in the source at that offset
//   [COPY]  the other part of a source element that was split (same start tag)
//   [MARK]  added by this file
//   <br>    a line break
// Anything else was put in by the browser while editing, and scrub() unwraps it.
//
// Places are counted in text positions: characters, plus one for each <br>. Marks
// never change the text, so a selection taken as positions survives them.
//
// This file is concatenated with runtime.js (see bundle.mjs) and runs in its scope.
// eslint-disable-next-line no-unused-vars
function createMarks({ LOC, COPY, MARK, adopt }) {
  const DEFS = {
    bold: { tag: 'strong', tags: ['strong', 'b'], css: 'font-weight', seen: (cs) => (parseInt(cs.fontWeight, 10) || 400) >= 600 },
    italic: { tag: 'em', tags: ['em', 'i'], css: 'font-style', seen: (cs) => cs.fontStyle !== 'normal' },
    underline: { tag: 'u', tags: ['u'] },
    strike: { tag: 's', tags: ['s', 'del'] },
    code: { tag: 'code', tags: ['code'] },
    link: { tag: 'a', tags: ['a'] },
  }
  const ids = new Map() // loc -> the id a split element had: its first part keeps it (reset for each edit)

  const isText = (n) => n.nodeType === 3
  const isBr = (n) => n.nodeType === 1 && n.tagName === 'BR'
  const tagOf = (n) => n.tagName.toLowerCase()

  // ---------- text positions ----------
  function leaves(root) {
    const out = []
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if ((isText(n) && n.length) || isBr(n)) out.push(n)
    return out
  }
  const sizeOf = (n) => (isText(n) ? n.length : 1)
  const lengthOf = (root) => leaves(root).reduce((sum, n) => sum + sizeOf(n), 0)

  function toPos(root, node, offset) {
    let pos = 0
    if (isText(node)) {
      for (const n of leaves(root)) {
        if (n === node) return pos + offset
        if (node.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING) return pos
        pos += sizeOf(n)
      }
      return pos
    }
    const next = node.childNodes[offset]
    for (const n of leaves(root)) {
      const before = next
        ? next.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING
        : node.contains(n) || node.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_PRECEDING
      if (!before) break
      pos += sizeOf(n)
    }
    return pos
  }

  // The DOM point for a position. Between two leaves, `ahead` picks the start of the
  // later one (where a selection starts) over the end of the earlier (where one ends,
  // and where a caret goes on typing in the same mark).
  function fromPos(root, pos, ahead = false) {
    let at = 0
    let last = null
    for (const n of leaves(root)) {
      const end = at + sizeOf(n)
      if (pos < end || (pos === end && !ahead && isText(n))) {
        if (isText(n)) return { node: n, offset: Math.max(0, pos - at) }
        return { node: n.parentNode, offset: [...n.parentNode.childNodes].indexOf(n) }
      }
      last = n
      at = end
    }
    if (!last) return { node: root, offset: 0 }
    if (isText(last)) return { node: last, offset: last.length }
    return { node: last.parentNode, offset: [...last.parentNode.childNodes].indexOf(last) + 1 }
  }

  function getSpan(root) {
    const s = getSelection()
    if (!s?.rangeCount) return null
    const r = s.getRangeAt(0)
    if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null
    return { start: toPos(root, r.startContainer, r.startOffset), end: toPos(root, r.endContainer, r.endOffset) }
  }
  function rangeOf(root, { start, end }) {
    const r = document.createRange()
    const a = fromPos(root, start, start !== end)
    const b = start === end ? a : fromPos(root, end)
    r.setStart(a.node, a.offset)
    r.setEnd(b.node, b.offset)
    return r
  }
  function setSpan(root, span) {
    const s = getSelection()
    if (!s || !span) return
    s.removeAllRanges()
    s.addRange(rangeOf(root, span))
  }

  // Without the spaces at either end: a double-click or a drag often takes one along.
  function trim(root, { start, end }) {
    const chars = leaves(root).map((n) => (isText(n) ? n.data : '\n')).join('')
    let a = start
    let b = end
    while (a < b && /\s/.test(chars[a])) a++
    while (b > a && /\s/.test(chars[b - 1])) b--
    return a < b ? { start: a, end: b } : { start, end }
  }

  // The leaves of [start, end), with text nodes cut at both ends.
  function cut(root, { start, end }) {
    const out = []
    let pos = 0
    for (const n of leaves(root)) {
      const size = sizeOf(n)
      const a = Math.max(start - pos, 0)
      const b = Math.min(end - pos, size)
      if (a < b) {
        let part = n
        if (isText(n)) {
          if (b < size) n.splitText(b)
          if (a > 0) part = n.splitText(a)
        }
        out.push(part)
      }
      pos += size
    }
    return out
  }
  function touched(root, { start, end }) {
    let pos = 0
    return leaves(root).filter((n) => {
      const from = pos
      pos += sizeOf(n)
      return start === end ? from <= start && start <= pos : from < end && pos > start
    })
  }

  // ---------- reading marks ----------
  const carrier = (root, node, def) => {
    for (let n = node.parentElement; n && n !== root; n = n.parentElement) if (def.tags.includes(tagOf(n))) return n
    return null
  }
  // Bold and italic go by what the person sees: a heading's text is bold without a tag.
  const has = (root, node, def) => !!carrier(root, node, def) || !!def.seen?.(getComputedStyle(node.parentElement))

  // 'on', 'off' or 'mixed' for each mark, and the link the span sits in.
  function state(root, span) {
    // without the spaces at the ends: apply() leaves them out as well
    let nodes = touched(root, span.start === span.end ? span : trim(root, span)).filter(isText)
    if (span.start === span.end) nodes = nodes.slice(0, 1) // typing goes on in the text before the caret
    const inked = nodes.filter((n) => /\S/.test(n.data))
    if (inked.length) nodes = inked
    const out = {}
    for (const [name, def] of Object.entries(DEFS)) {
      const on = nodes.filter((n) => has(root, n, def)).length
      out[name] = !on ? 'off' : on === nodes.length ? 'on' : 'mixed'
    }
    const links = new Set(nodes.map((n) => carrier(root, n, DEFS.link)))
    out.href = links.size === 1 ? [...links][0]?.getAttribute('href') ?? null : null
    return out
  }

  // Two marks are side by side only with nothing between them: an empty element of the
  // page's own (an anchor, an icon) or a comment stays where it is.
  const blank = (n) => (isText(n) ? !n.length : n.nodeType === 1 && (n.hasAttribute(MARK) || n.hasAttribute(COPY)) && !filled(n))

  // ---------- splitting ----------
  const filled = (n) => (isText(n) ? n.length > 0 : isBr(n) || leaves(n).length > 0)
  const hasBefore = (n) => {
    for (let x = n.previousSibling; x; x = x.previousSibling) if (filled(x)) return true
    return false
  }
  const hasAfter = (n) => {
    for (let x = n.nextSibling; x; x = x.nextSibling) if (filled(x)) return true
    return false
  }
  // The same element again, empty: the other part of a split.
  function shell(el) {
    const c = el.cloneNode(false)
    const loc = c.getAttribute(LOC)
    if (loc != null) {
      if (el.id) ids.set(loc, el.id)
      c.setAttribute(COPY, loc)
      c.removeAttribute(LOC)
    }
    c.removeAttribute('id')
    return c
  }
  function moveRest(from, into) {
    for (let x = from; x; ) {
      const next = x.nextSibling
      into.append(x)
      x = next
    }
  }
  // Split `el` around the leaves first..last inside it; returns the part holding them.
  function isolate(el, first, last) {
    let mid = el
    for (let n = first; n !== el; ) {
      const p = n.parentNode
      if (hasBefore(n)) {
        const right = shell(p)
        moveRest(n, right)
        p.after(right)
        n = right
        if (p === el) {
          mid = right
          break
        }
      } else n = p
    }
    for (let n = last; n !== mid; ) {
      const p = n.parentNode
      if (hasAfter(n)) {
        const right = shell(p)
        moveRest(n.nextSibling, right)
        p.after(right)
      }
      n = p
    }
    return mid
  }
  const lift = (el) => el.replaceWith(...el.childNodes)

  // ---------- changing marks ----------
  // Consecutive leaves that share a carrier, as [carrier, first, last].
  function runs(root, nodes, find) {
    const out = []
    for (const n of nodes) {
      const c = find(n)
      if (!c) continue
      const prev = out.at(-1)
      if (prev && prev[0] === c) prev[2] = n
      else out.push([c, n, n])
    }
    return out
  }

  // Take the mark's tags off `nodes`. A class or style on the tag is not part of the
  // mark: that element stays, as a <span>.
  function takeOff(root, nodes, def) {
    for (;;) {
      const next = runs(root, nodes, (n) => carrier(root, n, def))[0]
      if (!next) return
      const el = isolate(next[0], next[1], next[2])
      const own = [...el.attributes].some((a) => a.name === 'class' || a.name === 'style')
      if (own && def.tag !== 'a') {
        const span = document.createElement('span')
        for (const a of el.attributes) span.setAttribute(a.name, a.value)
        span.append(...el.childNodes)
        el.replaceWith(span)
        const loc = span.getAttribute(LOC)
        if (loc != null) adopt(Number(loc), span)
      } else lift(el)
    }
  }
  // Take back our own "not bold" spans around `nodes`.
  function takeOffNormal(root, nodes, def) {
    const find = (node) => {
      for (let n = node.parentElement; n && n !== root; n = n.parentElement) {
        if (n.hasAttribute(MARK) && tagOf(n) === 'span' && n.style.getPropertyValue(def.css) === 'normal') return n
      }
      return null
    }
    for (;;) {
      const next = runs(root, nodes, find)[0]
      if (!next) return
      const el = isolate(next[0], next[1], next[2])
      el.style.removeProperty(def.css)
      if (!el.style.length) lift(el)
    }
  }

  // Wrap `nodes` in as few new elements as possible: whole subtrees rather than their
  // text, neighbors together, never past the element that holds the whole selection.
  function wrap(root, nodes, make) {
    const inside = new Set(nodes)
    const covered = (el) => leaves(el).every((n) => inside.has(n))
    let base = nodes[0]?.parentNode
    while (base && base !== root && !nodes.every((n) => base.contains(n))) base = base.parentNode
    const tops = []
    for (const n of nodes) {
      let top = n
      while (top.parentNode !== base && covered(top.parentNode)) top = top.parentNode
      if (tops.at(-1) !== top) tops.push(top)
    }
    const groups = []
    for (const top of tops) {
      let prev = top.previousSibling
      while (prev && blank(prev)) prev = prev.previousSibling
      const group = groups.at(-1)
      if (group && group.at(-1) === prev) group.push(top)
      else groups.push([top])
    }
    for (const group of groups) {
      if (!group.some((n) => /\S/.test(n.textContent))) continue
      const el = make()
      el.setAttribute(MARK, '')
      group[0].before(el)
      el.append(...group)
    }
  }

  const make = (def, href) => () => {
    const el = document.createElement(def.tag)
    if (href) el.setAttribute('href', href)
    return el
  }

  // Set or clear a mark on a span of the root's text. Returns the span it covered.
  function apply(root, span, name, on, href = null) {
    const def = DEFS[name]
    const at = trim(root, span)
    const nodes = cut(root, at)
    const texts = nodes.filter(isText)
    const missing = () => texts.filter((n) => !has(root, n, def))
    if (name === 'link') {
      if (on && root.closest('a')) return at // inside a link already: links do not nest
      const links = new Set(texts.map((n) => carrier(root, n, def)))
      const [link] = links
      if (on && links.size === 1 && link) {
        // inside one link already: it now points elsewhere, as a whole
        link.setAttribute('href', href)
      } else {
        takeOff(root, nodes, def) // breaks too: a link around a <br> alone must not end up inside another
        if (on) wrap(root, nodes, make(def, href))
      }
    } else if (on) {
      if (def.css && missing().length) takeOffNormal(root, missing(), def)
      const todo = new Set(missing())
      if (todo.size) wrap(root, nodes.filter((n) => isBr(n) || todo.has(n)), make(def))
    } else {
      takeOff(root, nodes, def)
      const still = def.seen ? texts.filter((n) => has(root, n, def)) : []
      if (still.length) {
        wrap(root, still, () => {
          const el = document.createElement('span')
          el.style.setProperty(def.css, 'normal')
          return el
        })
      }
    }
    tidy(root)
    return at
  }

  // ---------- keeping the tree clean ----------
  const plain = (el) => [...el.attributes].every((a) => a.name === LOC || a.name === MARK || a.name === COPY || (a.name === 'style' && !a.value))
  const originOf = (el) => el.getAttribute(LOC) ?? el.getAttribute(COPY)
  function joinable(a, b) {
    if (!a || !b || a.nodeType !== 1 || b.nodeType !== 1 || isBr(a) || a.tagName !== b.tagName) return false
    const [x, y] = [originOf(a), originOf(b)]
    if (x != null && x === y) return a.getAttribute('href') === b.getAttribute('href')
    if (x != null && y != null) return false
    if (a.tagName === 'A') return a.hasAttribute(MARK) && b.hasAttribute(MARK) && a.getAttribute('href') === b.getAttribute('href')
    if (a.tagName === 'SPAN') return a.hasAttribute(MARK) && b.hasAttribute(MARK) && a.style.cssText === b.style.cssText
    return plain(a) && plain(b)
  }
  function tidy(root) {
    for (const el of [...root.querySelectorAll(`[${MARK}],[${COPY}]`)].reverse()) if (!filled(el)) el.remove()
    for (const el of [...root.querySelectorAll('*')]) {
      if (!el.isConnected) continue
      let next = el.nextSibling
      while (next && blank(next)) next = next.nextSibling
      if (!joinable(el, next)) continue
      // the element from the source keeps its place; the other one's content joins it
      if (next.hasAttribute(LOC)) next.prepend(...el.childNodes), el.remove()
      else el.append(...next.childNodes), next.remove()
    }
    // a split element whose first part is gone: the next part is it now
    for (const el of root.querySelectorAll(`[${COPY}]`)) {
      const loc = el.getAttribute(COPY)
      if (root.querySelector(`[${LOC}="${loc}"]`)) continue
      el.removeAttribute(COPY)
      el.setAttribute(LOC, loc)
      if (ids.has(loc)) el.id = ids.get(loc)
      adopt(Number(loc), el)
    }
    root.normalize()
  }

  // Unwrap what the browser put in (it keeps the look of deleted text with <font> and
  // <span style>, and starts new lines with <div>). Returns whether anything went.
  function scrub(root) {
    const strays = [...root.querySelectorAll('*')].filter((el) => !isBr(el) && !el.hasAttribute(LOC) && !el.hasAttribute(COPY) && !el.hasAttribute(MARK))
    if (!strays.length) return false
    const span = getSpan(root)
    for (const el of strays.reverse()) {
      if (/^(DIV|P|LI|H[1-6]|BLOCKQUOTE|PRE)$/.test(el.tagName) && hasBefore(el)) el.before(document.createElement('br'))
      lift(el)
    }
    root.normalize()
    setSpan(root, span)
    return true
  }

  // Before each edit: locations name other elements by then.
  const reset = () => ids.clear()

  return { names: Object.keys(DEFS), reset, lengthOf, getSpan, setSpan, rangeOf, state, apply, scrub, tidy }
}
