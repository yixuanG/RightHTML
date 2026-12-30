// RightHTML preview runtime. Injected at the top of <head> of the page being
// edited, inside a sandboxed iframe (opaque origin). It talks to the editor
// shell through postMessage, on a channel of this document's own. The shell
// owns the source and decides every write. marks.js (bold, links, ...) and
// format-ui.js (the bar, the element's label, its properties) share its scope;
// bundle.mjs puts the three together. Page
// scripts share this realm and could forge messages, so the shell
// treats them as requests about this one file, never as authority over others,
// and takes an edit only when it reports real input (see "trusted input" below).
// A page with scripts is edited only once the person allows it; a page without
// is served with scripts blocked (data-rh-noscript), where this is the only code.
;(() => {
  if (window.__rhRuntime) return
  window.__rhRuntime = true
  const LOC = 'data-rh-loc'
  const COPY = 'data-rh-copy' // while editing: the other part of a split element (marks.js)
  const MARK = 'data-rh-mark' // while editing: an element the formatting added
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
  let leaf = null // the element clicked, at or inside `selected`: where the panel's path ends
  let preview = null // outlined while the pointer is on its name in the panel
  let editing = null // { el, loc, before, snapshot, links, tags, history, began, typed, dirty, pending }
  let asked = null // { loc, locs, trusted, x, y, caret, range, span, run }: the last edit this runtime asked the shell for
  let picked = null // { el, range, why }: text selected outside an open edit
  // Backspace and Delete remove the selected element only while it was selected as one:
  // not after Enter or a cancelled edit, where the key was likely meant for the text.
  let armed = false
  let dropped = null // { loc, before, html, span }: typing that Esc threw away, to bring back
  let savedQuote = null // text selection captured on blur before committing
  let pointerInPage = false
  let commitSeq = 0
  let awaitingSettle = 0
  let pendingClick = null // { el, x, y, caret, trusted, timer }
  const flashes = new Set()

  // ---------- overlay (in a shadow root so page CSS cannot reach it) ----------
  const OVERLAY_CSS = `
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
    `
  let host
  let boxes = {}
  function overlay() {
    if (host?.isConnected) return
    if (!host) {
      host = document.createElement('rh-overlay')
      host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647'
      const root = host.attachShadow({ mode: 'open' })
      // an adopted sheet: a page's own Content-Security-Policy may refuse a <style>
      try {
        const sheet = new CSSStyleSheet()
        sheet.replaceSync(OVERLAY_CSS + ui.CSS)
        root.adoptedStyleSheets = [sheet]
      } catch {
        const style = document.createElement('style')
        style.textContent = OVERLAY_CSS + ui.CSS
        root.append(style)
      }
      const box = (name) => {
        const el = document.createElement('div')
        el.className = name
        root.append(el)
        return el
      }
      boxes = { hover: box('b hover'), sel: box('b sel'), edit: box('b edit'), tag: box('tag'), root }
      root.append(ui.ui)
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
    place(boxes.sel, editing || mode !== 'edit' ? null : selected)
    boxes.sel.style.background = ui.panelOpen() ? 'none' : '' // no tint over the colors being chosen
    // (while text is being selected or formatted, nothing else is outlined)
    const over = preview || (mode === 'edit' && hovered && hovered !== selected && hovered !== editing?.el && !ui.barShown() ? hovered : null)
    const r = place(boxes.hover, over)
    // the selected element has a label of its own (format-ui.js): one label at a time
    if (r && (preview || !selected)) {
      boxes.tag.textContent = label(over)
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
    ui.paint()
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
  // A URL as the source writes it, and as the preview has it.
  const authored = (url) => (ROOT && url?.startsWith(`${ROOT}/`) ? url.slice(ROOT.length) : url)
  const rebased = (url) => (ROOT && /^\/(?!\/)/.test(url) ? ROOT + url : url)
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
  const marks = createMarks({ LOC, COPY, MARK, adopt: (loc, el) => owners.set(loc, new WeakRef(el)) })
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
    // (and no focus ring on the text being edited: the dashed outline shows it)
    frameSheet.replaceSync(`${FRAME_TAGS.join(',')}{pointer-events:none!important} [contenteditable][${LOC}]:focus{outline:none!important}`)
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

  function placeCaret(el, point, was) {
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
    // the selection that was in it already; otherwise the end
    const r = was ?? document.createRange()
    if (!was) r.selectNodeContents(el), r.collapse(false)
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

  function select(el, { inside = el } = {}) {
    selected = el
    leaf = inside
    picked = null
    armed = !!el
    post('select', { element: el ? describe(el) : null })
    repaint()
  }

  let told = null
  function onWords(el, x, y, caret) {
    const node = caret?.node
    if (node?.nodeType !== 3 || !node.data.trim() || !el.contains(node)) return false
    const r = document.createRange()
    r.selectNodeContents(node)
    return [...r.getClientRects()].some((b) => x >= b.left - 1 && x <= b.right + 1 && y >= b.top - 1 && y <= b.bottom + 1)
  }

  function handleElementClick(el, { x, y, caret, trusted, detail = 1 } = {}) {
    if (!el || el === document.documentElement || el === document.body) return select(null)
    select(el)
    // a click on words means the words: Backspace after it does not take the element, and
    // where they cannot be edited the editor says so (once)
    const words = trusted === true && onWords(el, x, y, caret)
    if (words) armed = false
    if (trusted === true && detail === 1 && !el.closest?.('button, summary, label')) {
      requestEdit(el, true, { via: 'click', x, y, caret, words: words && told !== el })
      if (words) told = el
    }
  }

  addEventListener(
    'pointerdown',
    (e) => {
      if (mode !== 'edit' || isOurs(e.target)) return
      savedQuote = null
      dragging = e.button === 0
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
      if (dragging && !(e.buttons & 1)) endDrag() // let go outside the page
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
      if (mode !== 'edit' || isOurs(e.target)) return
      if (editing?.el.contains(e.target)) {
        leaf = pointed(e) // the caret moved, maybe into a link: the panel's path ends there
        return
      }
      ui.closePanel({ resume: false })
      const s = getSelection()
      const dragged = s && !s.isCollapsed && !!s.toString().trim()
      if (editing && dragged && marks.getSpan(editing.el)) return // a drag that ended outside the text being edited
      if (editing) commitEdit()
      if (dragged) return void afterSettle(() => pickText(e.isTrusted === true))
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

  // ---------- selected text ----------
  let dragging = false
  let composing = false
  function endDrag() {
    if (!dragging) return
    dragging = false
    setTimeout(refreshBar, 0)
  }
  addEventListener('pointerup', endDrag, true)
  addEventListener('pointercancel', endDrag, true)
  document.addEventListener('selectionchange', () => {
    if (editing?.pending && !composing) {
      const span = marks.getSpan(editing.el)
      if (!span || span.start !== span.end || span.start !== editing.pending.caret) editing.pending = null
    }
    refreshBar()
  })

  function selectionRects() {
    const s = getSelection()
    if (!s?.rangeCount || s.isCollapsed || !s.toString().trim()) return null
    const range = s.getRangeAt(0)
    if (isOurs(range.startContainer) || range.startContainer.getRootNode() !== document) return null
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5 && r.bottom > 0 && r.top < innerHeight)
    return rects.length ? rects : null
  }

  // Text selected by dragging, with no edit open: open one around it, so a format
  // applies right away. A page still locked is not asked about it here, only once the
  // person presses a format (the selection may be for the AI).
  function pickText(trusted) {
    const s = getSelection()
    if (!s?.rangeCount || s.isCollapsed) return
    const range = s.getRangeAt(0).cloneRange()
    let el = range.commonAncestorContainer
    if (el.nodeType !== 1) el = el.parentElement
    const page = !el || el === document.body || el === document.documentElement
    select(page ? null : el)
    picked = { el, range, why: page ? 'fmt.oneBlock' : undefined }
    if (!page && trusted) {
      if (locOf(el) == null) picked.why = 'fmt.generated'
      else if (!requestEdit(el, true, { via: 'select', range })) picked.why = 'fmt.oneBlock'
    }
    refreshBar()
  }

  function refreshBar() {
    if (mode !== 'edit' || dragging || composing || ui.linkOpen() || ui.panelOpen()) return
    const rects = selectionRects()
    if (!rects) ui.showBar(null)
    else if (editing) ui.showBar(rects, marks.getSpan(editing.el) ? null : 'fmt.oneBlock')
    else if (picked && picked.why !== undefined) ui.showBar(rects, picked.why === 'locked' ? null : picked.why)
    else ui.showBar(null) // the shell has not said yet
    repaint()
  }

  // Registered after the select/edit listeners above: stopImmediatePropagation
  // here must only keep the page's own listeners from running.
  for (const t of held) addEventListener(t, holdBack, true)

  // `via`: 'explicit' (double-click, Enter), 'click', 'select' (text dragged over),
  // 'format' (a format pressed on it) or 'resume' (the panel closed). `span` or `range`:
  // what to select in it. `run`: what to do once it is open. Returns whether it asked.
  function requestEdit(el, trusted, { via = 'explicit', x = null, y = null, caret = null, range = null, span = null, run = null, words = false } = {}) {
    if (!el) return false
    const loc = locOf(el)
    if (loc == null) {
      if (via === 'explicit') post('edit-denied', { reason: 'generated', element: describe(el) })
      return false
    }
    if (!unique(el)) {
      if (via === 'explicit') post('edit-denied', { reason: 'ambiguous', element: describe(el) })
      return false
    }
    const candidates = editCandidates(el, via === 'explicit' ? via : 'click')
    if (!candidates.length) return false
    asked = {
      loc,
      locs: candidates.map((c) => c.loc),
      trusted: trusted === true,
      x,
      y,
      caret,
      range,
      span,
      run,
    }
    post('edit-request', {
      loc,
      tag: el.tagName.toLowerCase(),
      candidates,
      element: describe(el),
      trusted: trusted === true,
      via,
      words,
    })
    return true
  }

  // ---------- trusted input ----------
  // A page script can post edit messages itself and change an element while it is
  // being edited. The shell takes an edit only when it began with a real
  // double-click or Enter (isTrusted) and real input reached the element while it
  // was open: a key, beforeinput/input (typing, IME, spelling fixes, undo), a paste
  // or a drop, or a format (formatted(), below). Enter and Escape alone (which end
  // the edit) and other ⌘/Ctrl shortcuts do not count. Registered before any page script, so the page cannot stop them.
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
  // `el` turns contentEditable and stays so until the edit is committed or cancelled.
  // Plain contentEditable, not plaintext-only: that one forces white-space: pre-wrap,
  // so the source's indentation showed up as lines, and Shift+Enter put in a line feed
  // that the page then collapses to a space. What plain contentEditable would add on its
  // own (rich paste, its bold) is stopped in onBeforeInput; leftovers go in marks.scrub.
  function beginEdit(loc) {
    const all = withLoc(loc)
    const el = all.length === 1 ? all[0] : null
    if (!el) {
      // gone, or shared by copies since the request: never edit a guess
      post('edit-cancel', { loc })
      return
    }
    const mine = !!asked && (asked.loc === loc || asked.locs?.includes(loc)) ? asked : null
    asked = null
    marks.reset()
    const snapshot = new Map()
    const links = new Map()
    const tags = new Map()
    for (const d of el.querySelectorAll(`[${LOC}]`)) {
      snapshot.set(locOf(d), d.innerHTML)
      tags.set(locOf(d), d.tagName)
      if (d.tagName === 'A') links.set(locOf(d), d.getAttribute('href'))
    }
    // the selection to go back to, before turning on editing moves it
    const range = mine?.range
    const span = mine?.span ?? (range && el.contains(range.startContainer) && el.contains(range.endContainer) ? spanOf(el, range) : null)
    editing = { el, loc, before: el.innerHTML, snapshot, links, tags, history: createHistory(el), began: !!mine?.trusted, typed: false, dirty: false, pending: null }
    if (selected !== el) selected = el
    if (!leaf || !el.contains(leaf)) leaf = el
    picked = null
    hovered = hovered === el ? null : hovered
    const now = getSelection()
    const was = now?.rangeCount && el.contains(now.anchorNode) && el.contains(now.focusNode) ? now.getRangeAt(0).cloneRange() : null
    el.contentEditable = 'true'
    el.focus({ preventScroll: true })
    if (span) marks.setSpan(el, span)
    else placeCaret(el, mine && { x: mine.x, y: mine.y, caret: mine.caret }, was)
    el.addEventListener('blur', onBlur)
    el.addEventListener('keydown', onEditKey)
    el.addEventListener('beforeinput', onBeforeInput)
    el.addEventListener('input', onEditInput)
    el.addEventListener('compositionstart', onCompose)
    el.addEventListener('compositionend', onCompose)
    ui.showHint()
    mine?.run?.()
    refreshBar()
    repaint()
  }
  function spanOf(el, range) {
    const s = getSelection()
    s.removeAllRanges()
    s.addRange(range)
    return marks.getSpan(el)
  }

  // ---------- undo inside an edit ----------
  // The browser's own undo loses track once the formatting changes the tree, so one
  // history covers typing and formats: the content and selection before each step.
  function createHistory(el) {
    const done = []
    const undone = []
    let last = null // { kind, at }: typing in one go is one step
    const take = () => ({ html: el.innerHTML, span: marks.getSpan(el) })
    const put = (s) => {
      restoreInner(el, s.html)
      marks.setSpan(el, s.span ?? { start: 0, end: 0 })
      last = null
    }
    const step = (from, to) => {
      while (from.length) {
        const s = from.pop()
        if (s.html === el.innerHTML) continue
        to.push(take())
        put(s)
        return true
      }
      return false
    }
    return {
      record(kind) {
        const now = Date.now()
        const goesOn = last && last.kind === kind && now - last.at < 800 && kind !== 'format'
        last = { kind, at: now }
        if (goesOn) return
        done.push(take())
        if (done.length > 200) done.shift()
        undone.length = 0
      },
      undo: () => step(done, undone),
      redo: () => step(undone, done),
    }
  }
  // Put saved content back; its elements take their locations again.
  function restoreInner(el, html) {
    claimAdded(copies.takeRecords())
    const locs = new Set(editing?.snapshot.keys())
    for (const d of el.querySelectorAll(`[${LOC}]`)) locs.add(locOf(d))
    for (const loc of locs) releaseChild(loc, el)
    el.innerHTML = html
    claimTree(el)
  }

  // ---------- input ----------
  const BROWSER_MARKS = { formatBold: 'bold', formatItalic: 'italic', formatUnderline: 'underline', formatStrikeThrough: 'strike' }
  function onBeforeInput(e) {
    if (!editing || e.isComposing) return
    const type = e.inputType || ''
    if (type === 'historyUndo' || type === 'historyRedo') {
      e.preventDefault()
      stepHistory(type === 'historyRedo')
    } else if (type.startsWith('format')) {
      e.preventDefault()
      if (e.isTrusted && BROWSER_MARKS[type]) toggleMark(BROWSER_MARKS[type])
    } else if (type === 'insertParagraph') {
      e.preventDefault() // Enter ends the edit (onEditKey); this is a keyboard without that key event
      commitEdit()
    } else if (/^insertFrom(Paste|Drop|Yank)/.test(type)) {
      const text = e.dataTransfer?.getData('text/plain')
      e.preventDefault()
      const at = type === 'insertFromDrop' ? e.getTargetRanges?.()[0] : null
      if (at && editing.el.contains(at.startContainer)) {
        const s = getSelection()
        s.collapse(at.startContainer, at.startOffset)
      }
      if (text) insertPlain(text)
    } else if (type === 'insertLink' || type === 'insertHorizontalRule' || type.startsWith('insertOrdered') || type.startsWith('insertUnordered')) {
      e.preventDefault()
    } else editing.history.record(type.startsWith('delete') ? 'delete' : type === 'insertLineBreak' ? 'break' : 'type')
  }
  // Pasted or dropped text: its lines become line breaks, as Shift+Enter makes them.
  function insertPlain(text) {
    const { el, history } = editing
    history.record('paste')
    if (!getSelection().isCollapsed) document.execCommand('delete')
    const at = marks.getSpan(el)
    if (!at) return
    const range = marks.rangeOf(el, { start: at.start, end: at.start })
    const clean = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
    const parts = keepsBreaks(el) ? [clean] : clean.split('\n')
    const added = document.createDocumentFragment()
    parts.forEach((line, i) => {
      if (i) added.append(document.createElement('br'))
      if (line) added.append(line)
    })
    range.insertNode(added)
    el.normalize()
    const end = at.start + clean.length
    marks.setSpan(el, { start: end, end })
    changed()
  }
  const keepsBreaks = (el) => /^(pre|pre-wrap|pre-line|break-spaces)$/.test(getComputedStyle(el).whiteSpace)

  function onCompose(e) {
    if (!editing) return
    composing = e.type === 'compositionstart'
    if (composing) editing.history.record('compose')
    else onEditInput(e)
  }
  function onEditInput(e) {
    if (!editing || e.isComposing) return
    marks.scrub(editing.el)
    applyPending()
    changed()
  }
  // tell the shell a draft exists, once per edit, so an external change does not reload it away
  function draft() {
    if (!editing || editing.dirty) return
    editing.dirty = true
    post('edit-dirty', { loc: editing.loc })
  }
  // What is typed so far goes along with every change: the editor can be closed with the
  // page still in the middle of an edit, and then this is all it has. Long texts, which
  // take longer to read, follow less often.
  let mirror = 0
  let mirrorFree = 0 // from when on the next one may go
  function mirrorDraft() {
    if (mirror) return
    const wait = mirrorFree - performance.now()
    if (wait > 0) mirror = setTimeout(sendDraft, wait)
    else sendDraft()
  }
  function sendDraft() {
    mirror = 0
    if (!editing || composing) return
    const began = performance.now()
    const copy = editing.el.cloneNode(true)
    dropFiller(copy)
    settleSpaces(copy, editing.before, keepsBreaks(editing.el))
    post('edit-draft', { loc: editing.loc, items: itemsOf(copy, editing), trusted: editing.began && editing.typed })
    const now = performance.now()
    const took = now - began
    mirrorFree = took > 4 ? now + Math.min(400, took * 8) : 0
  }
  function changed() {
    if (!editing) return
    draft()
    mirrorDraft()
    refreshBar()
    repaint()
  }

  // ---------- formats ----------
  // Each of these follows a real key press or click (the callers check), and counts as
  // the person's input the way typing does.
  function toggleMark(name) {
    if (!editing) {
      // selected text in a page still locked: the shell asks, and then this runs
      if (picked?.why === 'locked') requestEdit(picked.el, true, { via: 'format', range: picked.range, run: () => toggleMark(name) })
      return
    }
    if (name === 'link') return ui.editLink()
    const { el } = editing
    const span = marks.getSpan(el)
    if (!span) return
    if (span.start === span.end) return togglePending(name, span.start)
    const on = marks.state(el, span)[name] !== 'on'
    formatted(() => {
      marks.apply(el, span, name, on)
      return span
    })
  }
  function formatted(run) {
    const { el, history } = editing
    history.record('format')
    editing.typed = true
    marks.setSpan(el, run())
    changed()
  }
  // With only a caret: the format goes on what is typed next.
  function togglePending(name, at) {
    const now = marks.state(editing.el, { start: at, end: at })[name] === 'on'
    const p = editing.pending || { at, caret: at, marks: new Map() }
    const want = !(p.marks.get(name) ?? now)
    if (want === now) p.marks.delete(name)
    else p.marks.set(name, want)
    editing.pending = p.marks.size ? p : null
    repaint()
  }
  function applyPending() {
    const p = editing.pending
    if (!p) return
    const { el } = editing
    const span = marks.getSpan(el)
    if (!span || span.start <= p.at) return void (editing.pending = null)
    p.caret = span.start
    const typed = { start: p.at, end: span.start }
    if (!marks.rangeOf(el, typed).toString().trim()) return // only spaces so far
    for (const [name, on] of p.marks) marks.apply(el, typed, name, on)
    marks.setSpan(el, { start: span.start, end: span.start })
    editing.pending = null
    editing.typed = true
  }
  function stepHistory(redo) {
    if (!editing) return
    editing.pending = null
    if (redo ? editing.history.redo() : editing.history.undo()) {
      editing.typed = true
      changed()
    }
  }

  // The link field takes the focus while the edit stays open, with this selection.
  let linking = null // { el, span } while the link field is open
  function holdSelection() {
    linking = null
    if (!editing) return null
    const { el } = editing
    let span = marks.getSpan(el)
    if (!span) return null
    if (span.start === span.end) span = linkSpan(el, span.start) || wordSpan(el, span.start)
    if (!span) return null
    marks.setSpan(el, span)
    linking = { el, span }
    return linking
  }
  function linkSpan(el, at) {
    const { node } = { node: marks.rangeOf(el, { start: at, end: at }).startContainer }
    const a = (node.nodeType === 1 ? node : node.parentElement)?.closest('a')
    if (!a || !el.contains(a) || a === el) return null
    const r = document.createRange()
    r.selectNodeContents(a)
    return spanOf(el, r)
  }
  function wordSpan(el, at) {
    const all = document.createRange()
    all.selectNodeContents(el)
    const text = all.toString()
    if (el.querySelector('br') || !text.trim()) return null // positions count breaks, this text does not
    const words = typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter(undefined, { granularity: 'word' }).segment(text)].filter((w) => w.isWordLike) : []
    const w = words.find((x) => x.index <= at && at <= x.index + x.segment.length)
    return w ? { start: w.index, end: w.index + w.segment.length } : null
  }
  function releaseSelection({ el, span }, run) {
    linking = null
    if (editing?.el !== el) return
    el.focus({ preventScroll: true })
    marks.setSpan(el, span)
    run?.()
    refreshBar()
  }
  // The link the edited element is, or is in (a card, a menu entry).
  const outerLink = () => editing?.el.closest('a') ?? null
  function setLink(value) {
    if (!editing || outerLink()) return
    let href = value
    if (href != null) {
      href = href.trim()
      // eslint-disable-next-line no-control-regex
      if (!href || /^(javascript|vbscript|data):/i.test(href.replace(/[\x00-\x20]/g, ''))) return
      if (/^www\.|^[\w-]+(\.[\w-]+)*\.(com|org|net|io|cn|dev|ai|app|co|edu|gov|me|info)([/?#:]|$)/i.test(href)) href = `https://${href}`
      else if (/^[^\s/@:]+@[^\s/@:]+\.\w+$/.test(href)) href = `mailto:${href}`
    }
    const { el } = editing
    const span = marks.getSpan(el)
    if (!span) return
    formatted(() => {
      marks.apply(el, span, 'link', href != null, href == null ? null : rebased(href))
      return span
    })
  }

  // ---------- leaving an edit ----------
  function onBlur(e) {
    // a blur caused by the shell taking focus (e.g. the quote popover) commits too;
    // preserve any non-collapsed text selection when focus left the page.
    if (!editing || e.relatedTarget === host) return // the formatting controls are part of the edit
    if (!pointerInPage) {
      const selQ = textSelectionQuote()
      if (selQ) savedQuote = selQ
    }
    commitEdit({ keepSelection: !pointerInPage })
  }
  function onEditKey(e) {
    if (e.isComposing || e.keyCode === 229) return // these keys are the input method's
    if (e.key === 'Escape') {
      e.preventDefault()
      cancelEdit()
    } else if (e.key === 'Enter') {
      if (e.shiftKey) return // a line break, by the browser: <br>, or a line feed in <pre>
      e.preventDefault()
      // ⌥Enter breaks the line too, as in RightMD
      if (e.altKey) document.execCommand('insertLineBreak')
      else commitEdit()
    }
  }
  function stopEditing({ keepSelection = false } = {}) {
    const { el } = editing
    el.removeEventListener('blur', onBlur)
    el.removeEventListener('keydown', onEditKey)
    el.removeEventListener('beforeinput', onBeforeInput)
    el.removeEventListener('input', onEditInput)
    el.removeEventListener('compositionstart', onCompose)
    el.removeEventListener('compositionend', onCompose)
    el.removeAttribute('contenteditable')
    composing = false
    ui.closeLink()
    if (!keepSelection) {
      const s = getSelection()
      if (s && el.contains(s.anchorNode)) s.removeAllRanges()
    }
    editing = null
    refreshBar()
    repaint()
  }
  function cancelEdit() {
    if (!editing) return
    savedQuote = null
    const { el, before, loc, typed } = editing
    dropped = null
    let items = null
    if (el.innerHTML !== before) {
      if (typed) items = itemsOf(el, editing), dropped = { loc, before, html: el.innerHTML, span: marks.getSpan(el) }
      restoreInner(el, before)
    }
    stopEditing()
    armed = !dropped
    post('edit-cancel', { loc, dropped: !!dropped, items })
  }
  // The shell offered it back and the person took it: the edit is open again as it was.
  // Returns whether there was a place for it.
  function restoreDropped() {
    const d = dropped
    const el = d && withLoc(d.loc)[0]
    if (!el || editing || el.innerHTML !== d.before) return false
    select(el)
    return requestEdit(el, true, {
      via: 'resume',
      run: () => {
        editing.history.record('format')
        restoreInner(el, d.html)
        marks.setSpan(el, d.span ?? { start: 0, end: 0 })
        editing.typed = true
        changed()
      },
    })
  }

  // The edited content, for html-core's serializeItems.
  function itemsOf(el, { snapshot, links, tags }) {
    const out = []
    const walk = (parent, into) => {
      for (const n of parent.childNodes) {
        if (n.nodeType === 3) {
          if (into.at(-1)?.kind === 'text') into.at(-1).value += n.data
          else into.push({ kind: 'text', value: n.data })
          continue
        }
        if (n.nodeType !== 1) continue
        const tag = n.tagName.toLowerCase()
        const copy = n.getAttribute(COPY)
        const loc = locOf(n) ?? (copy != null ? Number(copy) : null)
        const children = []
        if (loc != null && snapshot.has(loc)) {
          const item = { kind: copy != null ? 'copy' : 'el', loc }
          if (n.tagName !== tags.get(loc)) item.tag = tag
          const href = n.getAttribute('href')
          if (links.has(loc) && href !== links.get(loc)) item.attrs = { href: authored(href) }
          if (copy != null || item.tag || n.innerHTML !== snapshot.get(loc)) {
            walk(n, children)
            item.children = children
          }
          into.push(item)
        } else if (tag === 'br') into.push({ kind: 'new', tag })
        else if (n.hasAttribute(MARK)) {
          walk(n, children)
          into.push({
            kind: 'new',
            tag,
            children,
            ...(tag === 'a' ? { href: authored(n.getAttribute('href')) || '' } : {}),
            ...(tag === 'span' ? { style: Object.fromEntries([...n.style].map((k) => [k, n.style.getPropertyValue(k)])) } : {}),
          })
        } else walk(n, into) // the browser's own, or a page script's: its text stays
      }
    }
    walk(el, out)
    return out
  }
  // While typing, the browser holds a space open with a no-break space where a plain one
  // would collapse. Where a plain one does now, it is a plain one again.
  function settleSpaces(el, before, asWritten = keepsBreaks(el)) {
    if (asWritten || /\u00a0|&nbsp;/.test(before)) return
    const nodes = []
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.nodeType === 3 || n.tagName === 'BR') nodes.push(n)
    const text = nodes.map((n) => (n.nodeType === 3 ? n.data : '\n')).join('')
    if (!text.includes('\u00a0')) return
    const inked = (c) => c !== undefined && !/\s/.test(c)
    let at = 0
    for (const n of nodes) {
      if (n.nodeType !== 3) {
        at++
        continue
      }
      const from = at
      at += n.length
      if (!n.data.includes('\u00a0')) continue
      n.data = [...n.data].map((c, i) => (c === '\u00a0' && inked(text[from + i - 1]) && (inked(text[from + i + 1]) || text[from + i + 1] === undefined) ? ' ' : c)).join('')
    }
  }
  // A last <br> shows nothing by itself: the browser put it there to hold the line
  // open. After another <br> it is an empty line the person made, and stays.
  function dropFiller(el) {
    const isBreak = (n) => n?.nodeType === 1 && n.tagName === 'BR'
    const last = el.lastChild
    if (isBreak(last) && locOf(last) == null && !isBreak(last.previousSibling)) last.remove()
  }
  let written = null // the last content sent to be written, in case it is refused
  function commitEdit({ keepSelection = false } = {}) {
    if (!editing) return
    const { el, loc, before, began, typed } = editing
    dropFiller(el)
    if (el.innerHTML !== before) {
      marks.scrub(el)
      settleSpaces(el, before)
      marks.tidy(el)
    }
    const changed = el.innerHTML !== before
    const items = changed ? itemsOf(el, editing) : null
    written = changed ? { loc, html: el.innerHTML, span: marks.getSpan(el) } : null
    stopEditing({ keepSelection })
    armed = false
    dropped = null
    if (changed) {
      const seq = ++commitSeq
      awaitingSettle = seq
      post('edit-commit', { loc, items, trusted: began && typed, commitSeq: seq })
    } else {
      post('edit-cancel', { loc })
    }
  }

  // Run once the shell has written the last commit and moved the locations.
  const settling = []
  function afterSettle(run) {
    if (awaitingSettle === 0) return run()
    settling.push(run)
    setTimeout(settled, 1500)
  }
  function settled() {
    for (const run of settling.splice(0)) run()
  }

  // ---------- the element's own properties ----------
  // The shell answers from the source and does the writing; the panel only asks.
  let reqSeq = 0
  const replies = new Map()
  function ask(type, data) {
    const id = ++reqSeq
    return new Promise((resolve) => {
      replies.set(id, resolve)
      post(type, { ...data, id })
    })
  }
  let resume = null // { loc, span }: the text edit to go back to when the panel closes
  let writing = Promise.resolve()
  async function blockInfo(el, { suspend = false } = {}) {
    if (suspend) {
      resume = editing ? { loc: editing.loc, span: marks.getSpan(editing.el) } : null
      if (editing) commitEdit()
      await new Promise((resolve) => afterSettle(resolve))
      if (!el.isConnected) el = selected
    }
    if (!el || !unique(el)) return null
    return (await ask('block-info', { loc: locOf(el) })).info ?? null
  }
  function editBlock(loc, changes) {
    const asked = ask('block-edit', { loc, changes, trusted: true })
    writing = Promise.allSettled([writing, asked])
    return asked.then((r) => {
      if (!r.ok) dropPreviewStyle()
      previewed = null
      return r.info ?? null
    })
  }
  // Remove, copy or move the element itself.
  async function act(el, action) {
    if (!el || !unique(el)) return post('edit-denied', { reason: el && locOf(el) == null ? 'generated' : 'ambiguous' })
    const asked = ask('element-edit', { loc: locOf(el), action, trusted: true })
    writing = Promise.allSettled([writing, asked])
    return (await asked).ok
  }
  // ... by key: a container of several blocks goes from the panel only, named there.
  async function actByKey(action) {
    const el = selected
    const info = await blockInfo(el)
    if (selected !== el || editing) return
    if (info && action === 'remove' && !info.ops.one) return post('edit-denied', { reason: 'container' })
    if (!info || info.ops[action]) return void act(el, action)
    if (action === 'remove' || action === 'copy') post('edit-denied', { reason: 'fixed' })
  }
  async function panelClosed(back) {
    dropPreviewStyle()
    const to = resume
    resume = null
    if (!back || !to?.span) return
    await writing
    const el = withLoc(to.loc)[0]
    if (el && el === selected && !editing && mode === 'edit' && !ui.panelOpen()) requestEdit(el, true, { via: 'resume', span: to.span })
  }
  // A color being dragged in the picker shows without being written.
  let previewed = null // { el, style }
  function previewStyle(el, prop, value) {
    if (!el) return
    previewed ??= { el, style: el.getAttribute('style') }
    el.style.setProperty(prop, value)
  }
  function dropPreviewStyle() {
    if (!previewed) return
    const { el, style } = previewed
    previewed = null
    if (style == null) el.removeAttribute('style')
    else el.setAttribute('style', style)
  }
  // Does a rule of the page's win over this inline value?
  function overridden(el, prop, value) {
    const cs = getComputedStyle(el)
    const now = cs.getPropertyValue(prop)
    const style = el.getAttribute('style')
    el.style.setProperty(prop, value, 'important')
    const forced = cs.getPropertyValue(prop)
    if (style == null) el.removeAttribute('style')
    else el.setAttribute('style', style)
    return forced !== now
  }

  // An element was removed, copied or moved in the source: do the same here. `map`: the
  // locations that moved, as ranges [from, to) of the old ones.
  function structure({ remove, map, insert, swap, select: to }) {
    claimAdded(copies.takeRecords())
    if (editing) stopEditing()
    dropped = null
    preview = null
    if (remove != null) {
      const el = withLoc(remove)[0]
      for (const x of el ? [el, ...el.querySelectorAll(`[${LOC}]`)] : []) owners.delete(locOf(x))
      el?.remove()
    }
    const move = (at) => {
      for (const { from, to: end, delta } of map) if (at >= from && (end == null || at < end)) return at + delta
      return at
    }
    const moved = [...owners].map(([at, owner]) => [move(at), owner])
    owners.clear()
    for (const [at, owner] of moved) owners.set(at, owner)
    for (const x of document.querySelectorAll(`[${LOC}]`)) x.setAttribute(LOC, String(move(locOf(x))))
    // (its neighbor is named as the new text has it)
    const near = insert && withLoc(insert.after ?? insert.before ?? insert.into)[0]
    if (near) {
      const tpl = document.createElement('template')
      tpl.innerHTML = insert.html
      const added = tpl.content.firstElementChild
      if (insert.after != null) near.after(tpl.content)
      else if (insert.before != null) near.before(tpl.content)
      else near.prepend(tpl.content)
      if (added) claimTree(added)
    }
    if (swap) {
      const el = withLoc(swap.loc)[0]
      // its neighbor in the source; a page script may have put things between them, or a
      // box of its own around that one
      let other = withLoc(swap.other)[0]
      while (el && other?.parentElement && !other.parentElement.contains(el)) other = other.parentElement
      if (other) swap.dir === 'up' ? other.before(el) : other.after(el)
    }
    showAt(to)
  }
  // Select what an edit left at a location, and bring it into view.
  function showAt(loc) {
    claimAdded(copies.takeRecords())
    const el = loc == null ? null : (withLoc(loc)[0] ?? null)
    if (!el) ui.closePanel({ resume: false })
    hovered = null
    select(el)
    const r = el?.getBoundingClientRect()
    if (r && (r.top < 0 || r.bottom > innerHeight)) el.scrollIntoView({ block: r.height > innerHeight ? 'start' : 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
    ui.refresh()
    repaint()
  }

  // The element itself changed in the source: follow it here without a reload.
  function patch({ loc, shifts, names, start, tag }) {
    claimAdded(copies.takeRecords())
    dropped = null
    let el = withLoc(loc)[0]
    if (editing && el && (editing.el === el || editing.el.contains(el))) stopEditing()
    if (el) {
      const tpl = document.createElement('template')
      tpl.innerHTML = start
      const now = tpl.content.firstElementChild
      for (const name of now ? names : []) {
        if (now.hasAttribute(name)) el.setAttribute(name, now.getAttribute(name))
        else el.removeAttribute(name)
      }
      if (tag && tag.toUpperCase() !== el.tagName) {
        const next = document.createElement(tag)
        for (const a of el.attributes) next.setAttribute(a.name, a.value)
        next.append(...el.childNodes)
        el.removeAttribute(LOC)
        el.replaceWith(next)
        owners.set(loc, new WeakRef(next))
        if (selected === el) selected = next
        if (leaf === el) leaf = next
        if (hovered === el) hovered = null
        el = next
      }
    }
    const move = (at) => shifts.reduce((to, { from, delta }) => (at >= from ? to + delta : to), at)
    const moved = [...owners].map(([at, owner]) => [move(at), owner])
    owners.clear()
    for (const [at, owner] of moved) owners.set(at, owner)
    if (shifts.length) for (const x of document.querySelectorAll(`[${LOC}]`)) x.setAttribute(LOC, String(move(locOf(x))))
    if (selected) post('select', { element: describe(selected) })
    ui.refresh()
    repaint()
  }

  // From the page down to what was clicked, without <html> and <body>.
  function pathToLeaf() {
    if (!leaf?.isConnected || !(leaf === selected || selected?.contains(leaf))) leaf = selected
    const out = []
    for (let n = leaf; n && n !== document.body && n !== document.documentElement; n = n.parentElement) out.unshift(n)
    return out
  }

  const ui = createFormatUi({
    post,
    mode: () => mode,
    selected: () => (selected?.isConnected ? selected : null),
    isEditing: () => !!editing,
    label,
    path: pathToLeaf,
    select: (el) => select(el, { inside: leaf }),
    setPreview(el) {
      preview = el
      repaint()
    },
    focused: () => host?.shadowRoot.activeElement ?? null,
    caretAt,
    selectionRects,
    heldRects: () => (linking?.el.isConnected ? [...marks.rangeOf(linking.el, linking.span).getClientRects()] : []),
    quote: quoteNow,
    canFormat: () => !!editing && !!marks.getSpan(editing.el),
    formatState() {
      const s = marks.state(editing.el, marks.getSpan(editing.el))
      const outer = outerLink()
      return outer ? { ...s, link: 'on', href: authored(outer.getAttribute('href')) } : { ...s, href: authored(s.href) }
    },
    outerLink,
    pendingMarks: () => (editing?.pending ? [...editing.pending.marks].filter(([, on]) => on).map(([name]) => name) : []),
    toggle: toggleMark,
    hold: holdSelection,
    release: releaseSelection,
    setLink,
    backToText: () => (editing ? editing.el.focus({ preventScroll: true }) : null),
    linkTyped: draft, // an address being typed for the open edit
    fieldTyped: (on, draft = null) => post('field-dirty', { on, draft: draft && { ...draft, trusted: true } }),
    blockInfo,
    editBlock,
    act,
    panelClosed,
    previewStyle,
    overridden,
  })
  // The focus went from the controls to somewhere outside the page: the edit is over.
  ui.ui.addEventListener('focusout', (e) => {
    if (e.relatedTarget) return
    setTimeout(() => {
      if (!editing || document.activeElement === editing.el || (document.hasFocus() && document.activeElement === host)) return
      if (document.hasFocus() && document.activeElement === document.body) return editing.el.focus({ preventScroll: true })
      commitEdit()
    }, 0)
  })

  // After the shell wrote an edit (or undid one, or refused one): shift every
  // later location, and put the instrumented content in place so nested elements
  // get their locations.
  function reloc({ from, delta, inner, select: to }) {
    claimAdded(copies.takeRecords())
    dropped = null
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
    if (to !== undefined) showAt(to)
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
      let html = el.outerHTML.replace(/ (?:data-rh-(?:loc|copy|mark)|contenteditable)="[^"]*"/g, '')
      if (ROOT) html = html.split(`${ROOT}/`).join('/') // URLs as the source writes them
      return { kind: 'element', ...d, html: html.length > 4000 ? `${html.slice(0, 4000)}…` : html }
    }
    return null
  }

  function quoteNow() {
    const q = currentQuote()
    if (editing) commitEdit({ keepSelection: true })
    post('quote', { quote: q })
  }

  // ---------- keys ----------
  const FORMAT_KEYS = { b: 'bold', i: 'italic', u: 'underline', k: 'link' }
  addEventListener(
    'keydown',
    (e) => {
      const mod = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      if (isOurs(e.target)) {
        // in the panel or the link field: its own keys, but no browser "Save page"
        if (mod && 'sp'.includes(k)) e.preventDefault()
        // undo belongs to a field while one has the focus, else to the page
        const field = ui.focusedField() === 'text'
        if (e.isTrusted && !e.altKey && (k === 's' || (!field && !editing && (k === 'z' || (k === 'y' && e.ctrlKey)))) && mod) {
          e.preventDefault()
          if (k !== 's') post('key', { key: 'z', shift: k === 'y' || e.shiftKey, trusted: true })
          else void Promise.resolve(ui.flush()).then(() => post('key', { key: 's', shift: false, trusted: true }))
        }
        return
      }
      if (mode === 'edit' && e.isTrusted && !e.isComposing) {
        const mark = mod && !e.altKey ? (e.shiftKey ? (k === 'x' ? 'strike' : null) : FORMAT_KEYS[k]) : null
        if (mark && (editing || picked?.why === 'locked')) {
          e.preventDefault()
          e.stopImmediatePropagation()
          toggleMark(mark)
          return
        }
        if (e.altKey && e.key === 'F10') {
          e.preventDefault()
          ui.focusFirst()
          return
        }
      }
      const redo = k === 'y' && e.ctrlKey && !e.metaKey && !e.shiftKey
      if (mod && !e.altKey && ('lspze'.includes(k) || redo)) {
        if ((k === 'z' || redo) && editing) {
          if (e.isComposing) return
          e.preventDefault()
          e.stopImmediatePropagation()
          if (e.isTrusted) stepHistory(redo || e.shiftKey)
          return
        }
        e.preventDefault()
        e.stopImmediatePropagation()
        // only a key the person pressed goes to the shell (it may save on it)
        if (!e.isTrusted) return
        if (k === 'l') {
          if (!e.isComposing) quoteNow()
        } else {
          if (k === 's' && editing && !e.isComposing) commitEdit()
          post('key', { key: redo ? 'z' : k, shift: redo || e.shiftKey, trusted: e.isTrusted })
        }
        return
      }
      if (mode === 'edit' && !editing) {
        if (e.key === 'Enter' && selected) {
          e.preventDefault()
          requestEdit(selected, e.isTrusted, { via: 'explicit' })
          return
        }
        // the selected element itself: these keys do nothing while text is being edited
        const action =
          e.key === 'Backspace' || e.key === 'Delete'
            ? !mod && !e.altKey && armed && 'remove'
            : mod && !e.shiftKey && !e.altKey && k === 'd'
              ? 'copy'
              : e.altKey && !mod && !e.shiftKey && { ArrowUp: 'up', ArrowDown: 'down' }[e.key]
        if (action && selected && !picked && !e.isComposing && !isEditable(e.target)) {
          e.preventDefault()
          e.stopImmediatePropagation()
          if (e.isTrusted && !e.repeat) void actByKey(action)
          return
        }
        if (e.key === 'Escape' && selected) {
          savedQuote = null
          getSelection()?.removeAllRanges()
          select(null)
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
          ui.closePanel({ resume: false })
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
      case 'edit-refused':
        // only text selected by dragging waits for this: what the bar may offer on it
        if (picked) {
          picked.why = { locked: 'locked', readOnly: 'file.readOnly' }[m.reason] ?? 'fmt.oneBlock'
          refreshBar()
        }
        break
      case 'patch':
        patch(m)
        break
      case 'block-reply':
        replies.get(m.id)?.(m)
        replies.delete(m.id)
        break
      case 'ui':
        ui.setUi(m)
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
      case 'structure':
        structure(m)
        break
      case 'where':
        where()
        break
      case 'edit-unwritten': {
        // refused, and the element is as the source has it again: what was typed can come back
        const el = withLoc(m.loc)[0]
        if (el && written?.loc === m.loc) dropped = { ...written, before: el.innerHTML }
        written = null
        break
      }
      case 'restore-edit':
        post('finished', { id: m.id, ok: restoreDropped() })
        break
      case 'finish':
        // the editor is about to save, close or switch: end what is being typed
        if (editing) commitEdit()
        Promise.resolve(ui.flush()).then(() => afterSettle(() => post('finished', { id: m.id })))
        break
      case 'edit-settled':
        if (!m.commitSeq || m.commitSeq === awaitingSettle) {
          awaitingSettle = 0
          settled()
          if (pendingClick) {
            const next = pendingClick
            dropPendingClick()
            if (next.el?.isConnected && mode === 'edit' && !editing) {
              if (next.via === 'explicit') {
                select(next.el)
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
        ui.closePanel({ resume: false })
        if (el && el !== document.body) {
          selected = leaf = el
          repaint()
        }
        post('located', { id: m.id, ok: flash(el, { text: m.text || '' }) })
        break
      }
      case 'select-loc': {
        savedQuote = null
        getSelection()?.removeAllRanges()
        const el = target(m)
        ui.closePanel({ resume: false })
        selected = leaf = el || null
        if (el && m.scroll) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        repaint()
        break
      }
      case 'clear':
        ui.closePanel({ resume: false })
        selected = leaf = null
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
      scrollTimer = setTimeout(where, 150)
    },
    { passive: true },
  )
  // Where the person is reading: the scroll position and the heading above it.
  function where() {
    let heading = null
    for (const el of document.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const r = el.getBoundingClientRect()
      if (!r.height || locOf(el) == null) continue
      if (r.top > Math.min(120, innerHeight / 3)) break
      heading = locOf(el)
    }
    post('scroll', { y: scrollY, heading })
  }

  const ready = () => post('ready', { rev: REV })
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready)
  else ready()
})()
