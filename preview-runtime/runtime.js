// RightHTML preview runtime. Injected at the top of <head> of the page being
// edited, inside a sandboxed iframe (opaque origin). It talks to the editor
// shell through postMessage, on a channel of this document's own. The shell
// owns the source and decides every write. Page
// scripts share this realm and could forge messages, so the shell
// treats them as requests about this one file, never as authority over others,
// and takes an edit only when it reports real input (see "trusted input" below).
// A page with scripts is edited only once the person allows it; a page without
// is served with scripts blocked (data-rh-noscript), where this is the only code.
;(() => {
  if (window.__rhRuntime) return
  window.__rhRuntime = true
  const LOC = 'data-rh-loc'
  // the path the preview put in front of root-relative URLs ("/x" -> ROOT + "/x")
  const ROOT = document.currentScript?.getAttribute('data-rh-root') || ''
  // the file revision this page was instrumented from; the shell compares it with
  // the text it holds, since the preview reads the file from disk on its own
  const REV = document.currentScript?.getAttribute('data-rh-rev') || null
  // The editor's public id correlates messages with the iframe it mounted.
  const LOAD = document.currentScript?.getAttribute('data-rh-load') || null
  // served with the page's scripts blocked: this runtime is the only code here
  const NO_SCRIPTS = document.currentScript?.hasAttribute('data-rh-noscript') === true
  const parentWin = window.parent
  if (!parentWin || parentWin === window) return
  // This document's channel to the shell, made before any page script runs. Its
  // other end goes to the shell immediately. The shell takes the revision,
  // edits and forwarded shortcuts on this channel.
  // (Page scripts share this realm; where they run, writes need Allow anyway.)
  const { port1, port2 } = new MessageChannel()
  const send = port1.postMessage.bind(port1)
  parentWin.postMessage({ rh: 1, type: 'connect', load: LOAD }, '*', [port2])
  const post = (type, data = {}) => send({ rh: 1, type, ...data, load: LOAD })
  addEventListener('pagehide', () => post('leaving'))

  // The Navigation API doesn't dispatch navigate events in this opaque frame.
  // Keep ordinary link activation in the current document. The shell still
  // pauses editing on document replacement through pagehide and iframe load.
  if (NO_SCRIPTS) {
    addEventListener('click', (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey) return
      const link = e.composedPath().find((node) => node.matches?.('a, area'))
      const href = link?.getAttribute('href') ?? link?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
      if (href == null) return
      const target = link.getAttribute('target') ?? document.querySelector('base[target]')?.getAttribute('target')
      if (target?.toLowerCase() === '_blank') return
      let destination
      try {
        destination = new URL(href, document.baseURI)
      } catch {
        e.preventDefault()
        return
      }
      const sameDocument = destination.href.includes('#') && destination.href.split('#')[0] === location.href.split('#')[0]
      if (!sameDocument) e.preventDefault()
    }, true)
  }

  let mode = 'edit' // 'edit': clicks select & edit text, page handlers are held back; 'interact': the page works as is
  let hovered = null
  let selected = null
  let editing = null // { el, loc, before, snapshot, childLocs, began, typed, dirty }
  let asked = null // { loc, locs, trusted, x, y, caret }: the last edit this runtime asked the shell for
  let savedQuote = null // text selection captured on blur before committing
  let pointerInPage = false
  let commitSeq = 0
  let awaitingSettle = 0
  let pendingClick = null // { el, x, y, caret, trusted, timer }
  const flashes = new Set()

  // ---------- overlay (in a shadow root so page CSS cannot reach it) ----------
  let host
  let boxes = {}
  function overlay() {
    if (host?.isConnected) return
    host = document.createElement('rh-overlay')
    host.setAttribute('style', 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647')
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<style>
      .b{position:fixed;pointer-events:none;box-sizing:border-box;border-radius:3px;display:none}
      .hover{outline:1.5px solid rgba(59,130,246,.9);background:rgba(59,130,246,.06)}
      .sel{outline:2px solid #f97316;background:rgba(249,115,22,.07)}
      .edit{outline:2px dashed #16a34a}
      .flash{outline:3px solid #f59e0b;background:rgba(250,204,21,.34);box-shadow:0 0 0 3px rgba(245,158,11,.34),0 0 18px rgba(245,158,11,.55);border-radius:4px;animation:rh-flash 2.4s ease-in-out forwards}
      .flash-text{outline:2px solid #f59e0b;background:rgba(250,204,21,.44);box-shadow:0 0 0 2px rgba(245,158,11,.38),0 0 14px rgba(245,158,11,.6);border-radius:3px;animation:rh-flash 2.4s ease-in-out forwards}
      .flash.persist,.flash-text.persist{animation:none;opacity:1}
      @keyframes rh-flash{0%{opacity:0}14%{opacity:1}28%{opacity:0}44%{opacity:1}58%{opacity:0}74%{opacity:1}100%{opacity:0}}
      @media (prefers-reduced-motion:reduce){.flash,.flash-text{animation:none;opacity:1}}
      .tag{position:fixed;display:none;font:600 11px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace;color:#fff;background:#2563eb;padding:0 5px;border-radius:3px;white-space:nowrap}
      .tag.s{background:#ea580c}
    </style><div class="b hover"></div><div class="b sel"></div><div class="b edit"></div><div class="tag"></div>`
    boxes = {
      hover: root.querySelector('.hover'),
      sel: root.querySelector('.sel'),
      edit: root.querySelector('.edit'),
      tag: root.querySelector('.tag'),
      root,
    }
    document.documentElement.appendChild(host)
  }
  function place(box, el) {
    if (!el || !el.isConnected) {
      box.style.display = 'none'
      return null
    }
    const r = el.getBoundingClientRect()
    Object.assign(box.style, { display: 'block', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` })
    return r
  }
  const label = (el) => {
    const id = el.id ? `#${el.id}` : ''
    const cls = typeof el.className === 'string' && el.className.trim() ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''
    return `${el.tagName.toLowerCase()}${id}${cls}`
  }
  function paint() {
    if (!document.documentElement) return
    overlay()
    place(boxes.edit, editing?.el)
    const sr = place(boxes.sel, editing ? null : selected)
    const hr = place(boxes.hover, mode === 'edit' && hovered && hovered !== selected && hovered !== editing?.el ? hovered : null)
    const tagFor = hr ? hovered : sr ? selected : null
    const r = hr || sr
    if (tagFor && r) {
      boxes.tag.textContent = label(tagFor)
      boxes.tag.className = hr ? 'tag' : 'tag s'
      Object.assign(boxes.tag.style, { display: 'block', left: `${Math.max(0, r.left)}px`, top: `${r.top > 18 ? r.top - 18 : r.bottom + 2}px` })
    } else boxes.tag.style.display = 'none'
    for (const f of flashes) {
      if (f.range) {
        if (!f.el?.isConnected || !f.range.startContainer?.isConnected) {
          for (const b of f.rectBoxes) b.style.display = 'none'
          continue
        }
        const rects = [...f.range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5)
        while (f.rectBoxes.length < rects.length) {
          const b = document.createElement('div')
          b.className = f.persist ? 'b flash-text persist' : 'b flash-text'
          boxes.root.appendChild(b)
          f.rectBoxes.push(b)
        }
        while (f.rectBoxes.length > rects.length) f.rectBoxes.pop().remove()
        for (let i = 0; i < rects.length; i++) {
          const r = rects[i]
          Object.assign(f.rectBoxes[i].style, {
            display: 'block',
            left: `${r.left}px`,
            top: `${r.top}px`,
            width: `${r.width}px`,
            height: `${r.height}px`,
          })
        }
      } else {
        place(f.box, f.el)
      }
    }
  }
  let raf = 0
  const repaint = () => {
    if (!raf) raf = requestAnimationFrame(() => ((raf = 0), paint()))
  }
  addEventListener('scroll', repaint, true)
  addEventListener('resize', repaint)

  // ---------- element facts ----------
  const isOurs = (el) => el === host || el?.closest?.('rh-overlay')
  const locOf = (el) => {
    const v = el?.getAttribute?.(LOC)
    return v == null ? null : Number(v)
  }
  const withLoc = (loc) => document.querySelectorAll(`[${LOC}="${loc}"]`)
  // One element per location: a loc shared by several elements names none of them.
  const unique = (el) => {
    const loc = locOf(el)
    return loc != null && withLoc(loc).length === 1
  }
  // The nearest element (itself or an ancestor) whose location is its own.
  const anchorOf = (el) => {
    let a = el?.closest ? el.closest(`[${LOC}]`) : null
    while (a && !unique(a)) a = a.parentElement ? a.parentElement.closest(`[${LOC}]`) : null
    return a
  }

  // ---------- copies keep no location ----------
  // The parser rebuilds formatting elements that were still open (`<p><b>x</p>y</b>`
  // gives two <b>), and scripts clone elements (cloneNode, innerHTML of a copy).
  // Each copy carries the original's data-rh-loc. The first element to claim a
  // location keeps it, which for parser copies is the one written in the source
  // (html-core indexes that one); later copies lose the attribute and become
  // quote-only, like anything else a script drew. The observer runs before any
  // page script can see a parser copy: the parser checks microtasks before a script.
  // Keep the claim when a node is detached, without keeping the node alive.
  const owners = new Map() // loc -> WeakRef(element)
  function claim(el) {
    const loc = locOf(el)
    if (loc == null) return
    const owner = owners.get(loc)
    if (owner && owner.deref() !== el) el.removeAttribute(LOC)
    else if (!owner) owners.set(loc, new WeakRef(el))
  }
  function claimTree(node) {
    if (node.nodeType !== 1 || !node.isConnected || isOurs(node)) return
    claim(node)
    for (const d of node.querySelectorAll(`[${LOC}]`)) claim(d)
  }
  const claimAdded = (records) => {
    for (const r of records) for (const n of r.addedNodes) claimTree(n)
  }
  const copies = new MutationObserver(claimAdded)
  copies.observe(document, { childList: true, subtree: true })
  for (const el of document.querySelectorAll(`[${LOC}]`)) claim(el)
  // The runtime can replace anchored children from source. Retire displaced
  // owners that page scripts may have moved elsewhere in the DOM.
  function releaseChild(loc, parent) {
    const node = owners.get(loc)?.deref()
    if (node?.isConnected && !parent?.contains(node) && locOf(node) === loc) node.removeAttribute(LOC)
    owners.delete(loc)
  }

  function selectorOf(el) {
    const parts = []
    let n = el
    while (n && n.nodeType === 1 && n !== document.documentElement && parts.length < 8) {
      if (n.id && /^[A-Za-z][\w-]*$/.test(n.id) && document.querySelectorAll(`#${CSS.escape(n.id)}`).length === 1) {
        parts.unshift(`#${n.id}`)
        break
      }
      const tag = n.tagName.toLowerCase()
      if (tag === 'body') {
        parts.unshift('body')
        break
      }
      let part = tag
      const parent = n.parentElement
      if (parent) {
        const same = [...parent.children].filter((c) => c.tagName === n.tagName)
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(n) + 1})`
      }
      parts.unshift(part)
      n = parent
    }
    return parts.join(' > ')
  }

  function describe(el) {
    const anchor = anchorOf(el)
    const r = el.getBoundingClientRect()
    return {
      loc: locOf(anchor),
      exact: anchor === el,
      tag: el.tagName.toLowerCase(),
      selector: selectorOf(el),
      label: label(el),
      text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400),
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    }
  }

  // ---------- child frames ----------
  // Events inside a child frame (iframe, frame, object, embed) go to that frame's
  // own document, which this runtime never sees. In edit mode frames ignore the
  // pointer (an adopted style sheet: no element is added to the page), and a
  // pointer over one stands for the frame element itself. What is inside a frame
  // is quote-only; interact mode gives it the pointer back.
  const FRAME_TAGS = ['iframe', 'frame', 'object', 'embed']
  const frameLists = FRAME_TAGS.map((t) => document.getElementsByTagName(t))
  let frameSheet = null
  try {
    frameSheet = new CSSStyleSheet()
    frameSheet.replaceSync(`${FRAME_TAGS.join(',')}{pointer-events:none!important}`)
  } catch {
    frameSheet = null // no constructable style sheets: frames stay live
  }
  function syncFrames() {
    if (!frameSheet) return
    const sheets = document.adoptedStyleSheets
    const on = sheets.includes(frameSheet)
    // a page that replaces adoptedStyleSheets drops ours: put it back
    if (mode === 'edit' && !on) document.adoptedStyleSheets = [...sheets, frameSheet]
    else if (mode !== 'edit' && on) document.adoptedStyleSheets = sheets.filter((x) => x !== frameSheet)
  }
  syncFrames()
  // The element under the pointer, counting a frame the pointer is over: the
  // hit element (what lies under the frame) contains it and paints below it.
  function pointed(e) {
    const el = e.target?.nodeType === 1 ? e.target : e.target?.parentElement
    if (!el || isOurs(el) || mode !== 'edit') return el
    let best = null
    for (const list of frameLists) {
      for (const f of list) {
        if (f === el || !el.contains(f)) continue
        const r = f.getBoundingClientRect()
        if (e.clientX < r.left || e.clientX >= r.right || e.clientY < r.top || e.clientY >= r.bottom) continue
        // the later one in document order paints on top
        if (!best || best.compareDocumentPosition(f) & Node.DOCUMENT_POSITION_FOLLOWING) best = f
      }
    }
    return best || el
  }

  // ---------- pointer: hover, select, edit ----------
  const held = ['click', 'auxclick', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'contextmenu', 'submit']
  function holdBack(e) {
    if (mode !== 'edit' || isOurs(e.target)) return
    if (editing && editing.el.contains(e.target)) {
      e.stopImmediatePropagation()
      return // typing, caret moves and selection inside the edited element stay native
    }
    e.stopImmediatePropagation()
    // keep text selection by dragging; stop navigation, form submits and the like
    if (e.type === 'click' || e.type === 'auxclick' || e.type === 'submit' || e.type === 'contextmenu') e.preventDefault()
  }

  const SKIP_AUTO_EDIT = new Set(['button', 'summary', 'label', 'html', 'body', 'head'])

  function caretAt(x, y) {
    if (x == null || y == null) return null
    if (typeof document.caretPositionFromPoint === 'function') {
      const pos = document.caretPositionFromPoint(x, y)
      if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset }
    }
    if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(x, y)
      if (r?.startContainer) return { node: r.startContainer, offset: r.startOffset }
    }
    return null
  }

  function maxOffsetOf(node) {
    return node.nodeType === 3 ? node.data.length : node.childNodes.length
  }

  function placeCaret(el, point) {
    let target = null
    if (point?.caret?.node?.isConnected && el.contains(point.caret.node)) {
      target = point.caret
    } else if (point?.x != null && point?.y != null) {
      const live = caretAt(point.x, point.y)
      if (live?.node?.isConnected && el.contains(live.node)) target = live
    }
    const s = getSelection()
    if (!s) return
    if (target) {
      try {
        const r = document.createRange()
        r.setStart(target.node, Math.min(Math.max(0, target.offset), maxOffsetOf(target.node)))
        r.collapse(true)
        s.removeAllRanges()
        s.addRange(r)
        return
      } catch {}
    }
    // Keep an existing caret/selection inside el if present; otherwise place at end.
    if (s.rangeCount > 0 && el.contains(s.anchorNode)) return
    const r = document.createRange()
    r.selectNodeContents(el)
    r.collapse(false)
    s.removeAllRanges()
    s.addRange(r)
  }

  function editCandidates(el, via) {
    if (!el) return []
    if (via === 'click' && el.closest?.('button, summary, label')) return []
    const out = []
    let cur = el
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement) {
      const tag = cur.tagName.toLowerCase()
      if (SKIP_AUTO_EDIT.has(tag)) {
        if (via !== 'click' && unique(cur)) out.push({ loc: locOf(cur), tag })
        break
      }
      if (unique(cur)) out.push({ loc: locOf(cur), tag })
      let display = ''
      try {
        display = getComputedStyle(cur).display || ''
      } catch {}
      if (!/^inline/i.test(display)) break
      cur = cur.parentElement
    }
    return out
  }

  function dropPendingClick() {
    if (!pendingClick) return
    clearTimeout(pendingClick.timer)
    pendingClick = null
  }

  function handleElementClick(el, { x, y, caret, trusted, detail = 1 } = {}) {
    if (!el || el === document.documentElement || el === document.body) {
      selected = null
      post('select', { element: null })
      repaint()
      return
    }
    selected = el
    post('select', { element: describe(el) })
    repaint()
    if (trusted === true && detail === 1 && !el.closest?.('button, summary, label')) {
      requestEdit(el, true, { via: 'click', x, y, caret })
    }
  }

  addEventListener(
    'pointerdown',
    (e) => {
      if (mode !== 'edit' || isOurs(e.target)) return
      savedQuote = null
      pointerInPage = true
      setTimeout(() => {
        pointerInPage = false
      }, 0)
    },
    true,
  )

  addEventListener(
    'mousemove',
    (e) => {
      if (mode !== 'edit') return
      syncFrames()
      const at = pointed(e)
      const el = at && !isOurs(at) && !(editing && editing.el.contains(at)) ? at : null
      if (el !== hovered) {
        hovered = el === document.documentElement || el === document.body ? null : el
        repaint()
      }
    },
    true,
  )
  document.addEventListener('mouseleave', () => {
    hovered = null
    repaint()
  })

  addEventListener(
    'click',
    (e) => {
      if (mode !== 'edit' || editing?.el.contains(e.target) || isOurs(e.target)) return
      if (editing) commitEdit()
      const s = getSelection()
      if (s && !s.isCollapsed && s.toString().trim()) return // a drag that selected text
      const el = pointed(e)
      const clickInfo = {
        el,
        x: e.clientX,
        y: e.clientY,
        caret: caretAt(e.clientX, e.clientY),
        trusted: e.isTrusted === true,
        detail: e.detail || 1,
      }
      if (awaitingSettle > 0) {
        dropPendingClick()
        pendingClick = {
          ...clickInfo,
          timer: setTimeout(() => {
            pendingClick = null
            awaitingSettle = 0
          }, 1500),
        }
        return
      }
      handleElementClick(el, clickInfo)
    },
    true,
  )

  addEventListener(
    'dblclick',
    (e) => {
      if (mode !== 'edit' || editing || isOurs(e.target)) return
      const el = pointed(e)
      const info = {
        el,
        via: 'explicit',
        x: e.clientX,
        y: e.clientY,
        caret: caretAt(e.clientX, e.clientY),
        trusted: e.isTrusted === true,
      }
      if (awaitingSettle > 0) {
        dropPendingClick()
        pendingClick = {
          ...info,
          timer: setTimeout(() => {
            pendingClick = null
            awaitingSettle = 0
          }, 1500),
        }
        return
      }
      requestEdit(el, e.isTrusted, info)
    },
    true,
  )

  // Registered after the select/edit listeners above: stopImmediatePropagation
  // here must only keep the page's own listeners from running.
  for (const t of held) addEventListener(t, holdBack, true)

  function requestEdit(el, trusted, { via = 'explicit', x = null, y = null, caret = null } = {}) {
    if (!el) return
    const loc = locOf(el)
    if (loc == null) {
      if (via !== 'click') post('edit-denied', { reason: 'generated', element: describe(el) })
      return
    }
    if (!unique(el)) {
      if (via !== 'click') post('edit-denied', { reason: 'ambiguous', element: describe(el) })
      return
    }
    const candidates = editCandidates(el, via)
    if (!candidates.length) return
    asked = {
      loc,
      locs: candidates.map((c) => c.loc),
      trusted: trusted === true,
      x,
      y,
      caret,
    }
    post('edit-request', {
      loc,
      tag: el.tagName.toLowerCase(),
      candidates,
      element: describe(el),
      trusted: trusted === true,
      via,
    })
  }

  // ---------- trusted input ----------
  // A page script can post edit messages itself and change an element while it is
  // being edited. The shell takes an edit only when it began with a real
  // double-click or Enter (isTrusted) and real input reached the element while it
  // was open: a key, beforeinput/input (typing, IME, spelling fixes, undo), a paste
  // or a drop. Enter and Escape alone (which end the edit) and ⌘/Ctrl shortcuts do
  // not count. Registered before any page script, so the page cannot stop them.
  // A script in this realm can still forge all of it (it can rewrite this runtime);
  // this stops drive-by self-edits, and the shell shows every edit with an undo.
  for (const type of ['keydown', 'beforeinput', 'input', 'paste', 'drop']) {
    addEventListener(
      type,
      (e) => {
        if (!editing || !e.isTrusted || !editing.el.contains(e.target)) return
        if (type === 'keydown' && (e.metaKey || e.ctrlKey || e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey))) return
        editing.typed = true
      },
      true,
    )
  }

  // ---------- direct text edit ----------
  function beginEdit(loc) {
    const all = withLoc(loc)
    const el = all.length === 1 ? all[0] : null
    if (!el) {
      // gone, or shared by copies since the request: never edit a guess
      post('edit-cancel', { loc })
      return
    }
    const childLocs = new Set()
    const snapshot = new Map()
    for (const d of el.querySelectorAll(`[${LOC}]`)) snapshot.set(locOf(d), d.innerHTML)
    for (const c of el.children) if (locOf(c) != null) childLocs.add(locOf(c))
    const matchesAsk = !!asked && (asked.loc === loc || asked.locs?.includes(loc))
    const began = matchesAsk && asked.trusted
    const point = matchesAsk ? { x: asked.x, y: asked.y, caret: asked.caret } : null
    asked = null
    editing = { el, loc, before: el.innerHTML, snapshot, childLocs, began, typed: false, dirty: false }
    selected = el
    hovered = hovered === el ? null : hovered
    try {
      el.contentEditable = 'plaintext-only'
    } catch {}
    if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true'
    el.focus({ preventScroll: true })
    placeCaret(el, point)
    el.addEventListener('blur', onBlur)
    el.addEventListener('keydown', onEditKey)
    el.addEventListener('input', onEditInput)
    repaint()
  }
  // tell the shell a draft exists, once per edit, so an external change does not reload it away
  function onEditInput() {
    if (editing && !editing.dirty) {
      editing.dirty = true
      post('edit-dirty', { loc: editing.loc })
    }
  }
  function onBlur() {
    // a blur caused by the shell taking focus (e.g. the quote popover) commits too;
    // preserve any non-collapsed text selection when focus left the page.
    if (!editing) return
    if (!pointerInPage) {
      const selQ = textSelectionQuote()
      if (selQ) savedQuote = selQ
    }
    commitEdit({ keepSelection: !pointerInPage })
  }
  function onEditKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault()
      cancelEdit()
    } else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault()
      commitEdit()
    }
  }
  function stopEditing({ keepSelection = false } = {}) {
    const { el } = editing
    el.removeEventListener('blur', onBlur)
    el.removeEventListener('keydown', onEditKey)
    el.removeEventListener('input', onEditInput)
    el.removeAttribute('contenteditable')
    if (!keepSelection) {
      const s = getSelection()
      if (s && el.contains(s.anchorNode)) s.removeAllRanges()
    }
    editing = null
    repaint()
  }
  function cancelEdit() {
    if (!editing) return
    savedQuote = null
    const { el, before, loc, snapshot } = editing
    claimAdded(copies.takeRecords())
    for (const childLoc of snapshot.keys()) releaseChild(childLoc, el)
    el.innerHTML = before
    claimTree(el)
    stopEditing()
    post('edit-cancel', { loc })
  }
  function itemsOf(el, snapshot, isRoot) {
    const out = []
    for (const n of el.childNodes) {
      if (n.nodeType === 3) {
        if (out.length && out[out.length - 1].kind === 'text') out[out.length - 1].value += n.data
        else out.push({ kind: 'text', value: n.data })
      } else if (n.nodeType === 1) {
        const tag = n.tagName.toLowerCase()
        const loc = locOf(n)
        if (loc != null && snapshot.has(loc) && (!isRoot || editing.childLocs.has(loc))) {
          if (n.innerHTML === snapshot.get(loc)) out.push({ kind: 'el', loc })
          else out.push({ kind: 'el', loc, children: itemsOf(n, snapshot, false) })
        } else if (tag === 'br') {
          out.push({ kind: 'new', tag: 'br' })
        } else {
          out.push({ kind: 'new', tag, href: tag === 'a' ? n.getAttribute('href') || '' : undefined, children: itemsOf(n, snapshot, false) })
        }
      }
    }
    return out
  }
  function commitEdit({ keepSelection = false } = {}) {
    if (!editing) return
    const { el, loc, before, snapshot, began, typed } = editing
    // a trailing <br> is the browser's placeholder for an empty last line
    const last = el.lastChild
    if (last?.nodeType === 1 && last.tagName === 'BR' && locOf(last) == null) last.remove()
    const changed = el.innerHTML !== before
    const items = changed ? itemsOf(el, snapshot, true) : null
    stopEditing({ keepSelection })
    if (changed) {
      const seq = ++commitSeq
      awaitingSettle = seq
      post('edit-commit', { loc, items, trusted: began && typed, commitSeq: seq })
    } else {
      post('edit-cancel', { loc })
    }
  }

  // After the shell wrote an edit (or undid one, or refused one): shift every
  // later location, and put the instrumented content in place so nested elements
  // get their locations.
  function reloc({ from, delta, inner }) {
    claimAdded(copies.takeRecords())
    const all = inner ? withLoc(inner.loc) : []
    const parent = all.length === 1 ? all[0] : null
    // the shell is replacing the element still open for editing (it refused a
    // commit a page script sent for it): that edit is over
    if (parent && editing?.el === parent) stopEditing()
    const shifted = []
    for (const [loc, owner] of owners) {
      if (inner && loc > inner.loc && loc < from) releaseChild(loc, parent)
      else if (loc >= from && delta) {
        owners.delete(loc)
        shifted.push([loc + delta, owner])
      }
    }
    for (const [loc, owner] of shifted) owners.set(loc, owner)
    if (delta) {
      for (const el of document.querySelectorAll(`[${LOC}]`)) {
        const v = locOf(el)
        if (v >= from) el.setAttribute(LOC, String(v + delta))
      }
    }
    if (awaitingSettle === 0) savedQuote = null
    if (parent) {
      if (parent.innerHTML !== inner.html) parent.innerHTML = inner.html
      claimTree(parent)
    }
    repaint()
  }

  // ---------- quote ----------
  function textSelectionQuote() {
    const s = getSelection()
    if (!s || s.isCollapsed || !s.toString().trim()) return null
    const range = s.getRangeAt(0)
    let common = range.commonAncestorContainer
    if (common.nodeType !== 1) common = common.parentElement
    // Inside an open edit, anchor on editing.el so child offsets shifting on commit cannot go stale.
    const anchorTarget = editing && editing.el.contains(common) ? editing.el : common
    const d = describe(anchorTarget)
    const r = range.getBoundingClientRect()
    return {
      kind: 'text',
      ...d,
      text: s.toString().trim().slice(0, 4000),
      rect: { left: r.left, top: r.top, width: r.width, height: r.height },
    }
  }

  function currentQuote() {
    const selQ = textSelectionQuote()
    if (selQ) return selQ
    if (savedQuote) return savedQuote
    const el = editing?.el || selected
    if (el?.isConnected) {
      const d = describe(el)
      let html = el.outerHTML.replace(/ data-rh-loc="\d+"/g, '')
      if (ROOT) html = html.split(`${ROOT}/`).join('/') // URLs as the source writes them
      return { kind: 'element', ...d, html: html.length > 4000 ? `${html.slice(0, 4000)}…` : html }
    }
    return null
  }

  // ---------- keys ----------
  addEventListener(
    'keydown',
    (e) => {
      const mod = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      if (mod && !e.altKey && (k === 'l' || k === 's' || k === 'p' || k === 'z' || k === 'e')) {
        if (k === 'z' && editing) return // native undo inside the edited text
        e.preventDefault()
        e.stopImmediatePropagation()
        // only a key the person pressed goes to the shell (it may save on it)
        if (!e.isTrusted) return
        if (k === 'l') {
          const q = currentQuote()
          if (editing && !e.isComposing) commitEdit({ keepSelection: true })
          post('quote', { quote: q })
        } else {
          if (k === 's' && editing && !e.isComposing) commitEdit()
          post('key', { key: k, shift: e.shiftKey })
        }
        return
      }
      if (mode === 'edit' && !editing) {
        if (e.key === 'Enter' && selected) {
          e.preventDefault()
          requestEdit(selected, e.isTrusted, { via: 'explicit' })
          return
        }
        if (e.key === 'Escape' && selected) {
          selected = null
          savedQuote = null
          post('select', { element: null })
          repaint()
          return
        }
        // the page's own shortcuts (slide keys and the like) wait for interact mode
        if (!isEditable(e.target)) e.stopImmediatePropagation()
      }
    },
    true,
  )
  const isEditable = (t) => t?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName || '')

  // ---------- locate / flash ----------
  function extractExcerptText(excerpt) {
    let raw = String(excerpt || '')
    if (!raw.trim()) return ''
    if (raw.trim().startsWith('<') && raw.includes('>')) {
      try {
        const tpl = document.createElement('template')
        tpl.innerHTML = raw
        raw = tpl.content.textContent || ''
      } catch {}
    }
    return raw.replace(/\s+/g, ' ').trim().slice(0, 180)
  }

  function findTextRange(rootEl, excerpt) {
    if (!rootEl) return null
    const want = extractExcerptText(excerpt)
    if (!want) return null
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT)
    let joined = ''
    const items = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (n.parentElement?.closest('script,style,noscript,template,rh-overlay')) continue
      const data = n.data
      let i = 0
      while (i < data.length) {
        if (/\s/.test(data[i])) {
          const wsStart = i
          while (i < data.length && /\s/.test(data[i])) i++
          if (joined.length > 0 && joined[joined.length - 1] !== ' ') {
            joined += ' '
            items.push({ node: n, start: wsStart, end: i })
          }
          continue
        }
        joined += data[i]
        items.push({ node: n, start: i, end: i + 1 })
        i++
      }
    }
    while (joined.length > 0 && joined[joined.length - 1] === ' ') {
      joined = joined.slice(0, -1)
      items.pop()
    }
    const at = joined.indexOf(want)
    if (at < 0) return null
    const first = items[at]
    const last = items[at + want.length - 1]
    if (!first || !last) return null
    try {
      const range = document.createRange()
      range.setStart(first.node, first.start)
      range.setEnd(last.node, last.end)
      return range
    } catch {
      return null
    }
  }

  function findText(excerpt) {
    const range = findTextRange(document.body || document.documentElement, excerpt)
    if (!range) return null
    const container = range.startContainer
    return container.nodeType === 1 ? container : container.parentElement
  }

  function removeFlash(f) {
    clearTimeout(f.timer)
    flashes.delete(f)
    f.box?.remove()
    if (f.rectBoxes) {
      for (const b of f.rectBoxes) b.remove()
      f.rectBoxes.length = 0
    }
  }

  function flash(el, { persist = false, text = '' } = {}) {
    if (!el) return false
    overlay()
    if (!persist) {
      for (const old of [...flashes]) {
        if (!old.persist) removeFlash(old)
      }
    }
    const reducedMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    const textRange = text ? findTextRange(el, text) : null
    const scrollTarget =
      textRange && textRange.startContainer?.parentElement && el.contains(textRange.startContainer.parentElement)
        ? textRange.startContainer.parentElement
        : el
    scrollTarget.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' })

    const useTextRange =
      textRange && [...textRange.getClientRects()].some((r) => r.width > 0.5 && r.height > 0.5)
    let f
    if (useTextRange) {
      f = { el, range: textRange, rectBoxes: [], persist, timer: null }
    } else {
      const box = document.createElement('div')
      box.className = persist ? 'b flash persist' : 'b flash'
      boxes.root.appendChild(box)
      f = { box, el, persist, timer: null }
    }
    flashes.add(f)
    paint()
    if (!persist) {
      f.timer = setTimeout(() => removeFlash(f), 2500)
    }
    return true
  }

  function target({ loc, selector, text }) {
    if (loc != null) {
      // copies lose their location; if one still shares it, the first is the source element
      const el = withLoc(loc)[0]
      if (el) return el
    }
    if (selector) {
      try {
        const el = document.querySelector(selector)
        if (el) return el
      } catch {}
    }
    if (text) return findText(text)
    return null
  }

  // ---------- messages from the shell ----------
  addEventListener('message', (e) => {
    if (e.source !== parentWin) return
    const m = e.data
    if (!m || m.rh !== 1) return
    switch (m.type) {
      case 'mode':
        mode = m.mode === 'interact' ? 'interact' : 'edit'
        syncFrames()
        if (mode === 'interact') {
          if (editing) commitEdit()
          dropPendingClick()
          savedQuote = null
          hovered = null
        }
        repaint()
        break
      case 'edit-begin':
        beginEdit(m.loc)
        break
      case 'cancel-untyped':
        if (editing && (m.loc == null || editing.loc === m.loc) && !editing.dirty && editing.el.innerHTML === editing.before) {
          const loc = editing.loc
          stopEditing()
          post('edit-cancel', { loc })
        }
        break
      case 'reloc':
        reloc(m)
        break
      case 'edit-settled':
        if (!m.commitSeq || m.commitSeq === awaitingSettle) {
          awaitingSettle = 0
          if (pendingClick) {
            const next = pendingClick
            dropPendingClick()
            if (next.el?.isConnected && mode === 'edit' && !editing) {
              if (next.via === 'explicit') {
                selected = next.el
                post('select', { element: describe(next.el) })
                repaint()
                requestEdit(next.el, next.trusted, next)
              } else {
                handleElementClick(next.el, next)
              }
            }
          }
        }
        break
      case 'locate': {
        savedQuote = null
        getSelection()?.removeAllRanges()
        const el = target(m)
        if (el && el !== document.body) {
          selected = el
          repaint()
        }
        post('located', { id: m.id, ok: flash(el, { text: m.text || '' }) })
        break
      }
      case 'select-loc': {
        savedQuote = null
        getSelection()?.removeAllRanges()
        const el = target(m)
        selected = el || null
        if (el && m.scroll) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        repaint()
        break
      }
      case 'clear':
        selected = null
        savedQuote = null
        getSelection()?.removeAllRanges()
        repaint()
        break
      case 'get-quote': {
        const q = currentQuote()
        if (editing) commitEdit({ keepSelection: true })
        post('quote', { id: m.id, quote: q, silent: !!m.silent })
        break
      }
      case 'scroll-to':
        scrollTo(0, m.y || 0)
        break
    }
  })

  let scrollTimer = 0
  addEventListener(
    'scroll',
    () => {
      clearTimeout(scrollTimer)
      scrollTimer = setTimeout(() => post('scroll', { y: scrollY }), 150)
    },
    { passive: true },
  )

  const ready = () => post('ready', { rev: REV })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready)
  else ready()
})()
