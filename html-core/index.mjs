// Source-position core shared by the bridge (preview instrumentation) and the
// editor (write-back). Everything here is a pure function of the HTML source text.
//
// An element is identified by `loc`: the offset of its start tag in the source.
// The preview copy carries it as data-rh-loc, so a click in the page names the
// exact bytes to change. Bytes outside an edited range are never touched.
import { decodeHTML, decodeHTMLAttribute } from 'entities'
import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/decode'
import { parse } from 'parse5'

export const LOC_ATTR = 'data-rh-loc'

// Elements that hold text the browser never shows as editable content.
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript', 'plaintext'])
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen'])
// Chrome and Safari stop nesting at this depth (html = 1): deeper elements are
// attached to an ancestor instead, so the page's tree no longer matches parse5's.
export const MAX_DEPTH = 512
const HTML_NS = 'http://www.w3.org/1999/xhtml'

// Inside <svg> or <math> (foreignObject included): contentEditable does nothing there.
const inForeignContent = (node) => {
  for (let n = node; n; n = n.parentNode) if (n.namespaceURI && n.namespaceURI !== HTML_NS) return true
  return false
}

export function parseSource(source) {
  // The browser removes a UTF-8 BOM before parsing. Use a single ignored
  // character in its place to keep every reported offset in the original text.
  const input = source.startsWith('\uFEFF') ? ' ' + source.slice(1) : source
  return parse(input, { sourceCodeLocationInfo: true })
}

const childrenOf = (node) => (node.tagName === 'template' && node.content ? node.content.childNodes : node.childNodes) || []

// Every element written in the source (implied <html>/<head>/<body>/<tbody> have
// no start tag and are skipped), in document order. The walks in this file use
// an explicit stack: real pages can nest deeper than the call stack allows.
//
// Two kinds of element are left out:
// - Parser-made copies. The parser rebuilds formatting elements that were still
//   open (`<p><b>x</p>y</b>` gives two <b>); the copy reuses the start tag of the
//   element written in the source, which comes first in document order. That
//   first one is indexed; copies are listed in `copies` only. (Copies made by the
//   adoption agency carry no source location at all.) In the page every copy has
//   the same data-rh-loc as its original; the runtime keeps it on the first one.
// - Template content. It is not in the page: scripts clone it, and the clones
//   are script-made content (quote-only), so it carries no locations either.
export function indexElements(source, doc = parseSource(source)) {
  const byLoc = new Map()
  const list = []
  const copies = []
  const stack = [[doc, null, 0]] // node, entry of the nearest written ancestor, depth (html = 1)
  while (stack.length) {
    const [node, parent, depth] = stack.pop()
    const loc = node.sourceCodeLocation
    let entry = parent
    if (node.tagName && loc?.startTag && byLoc.has(loc.startTag.startOffset)) {
      copies.push({ loc: loc.startTag.startOffset, node })
    } else if (node.tagName && loc?.startTag) {
      entry = {
        loc: loc.startTag.startOffset,
        tag: node.tagName,
        node,
        start: loc.startOffset,
        end: loc.endOffset,
        tagEnd: loc.startTag.endOffset,
        // content range; void and unclosed elements have no end tag
        innerStart: loc.startTag.endOffset,
        innerEnd: loc.endTag ? loc.endTag.startOffset : null,
        lead: leadOf(source, node.tagName, loc.startTag.endOffset).length,
        parent: parent?.loc ?? null,
        depth,
      }
      byLoc.set(entry.loc, entry)
      list.push(entry)
      if (entry.lead) startOfLead(source, entry)
    }
    if (node.tagName === 'template' && node.content) continue
    const kids = node.childNodes || []
    for (let i = kids.length - 1; i >= 0; i--) if (kids[i].tagName) stack.push([kids[i], entry, depth + 1])
  }
  return { source, doc, byLoc, list, copies }
}

// The line break the parser drops right after these start tags ('' when there is none).
const DROPS_BREAK = new Set(['pre', 'listing'])
const leadOf = (source, tag, at) => (DROPS_BREAK.has(tag) ? /^(?:\r\n|\r|\n)/.exec(source.slice(at, at + 2))?.[0] ?? '' : '')

// The parser gives the text after that line break the wrong start when an entity comes
// first (that of the character after it). It begins right there if it reads the same.
function startOfLead(source, { node, innerStart, lead }) {
  const first = node.childNodes[0]
  const loc = first?.nodeName === '#text' && first.sourceCodeLocation
  if (!loc || loc.startOffset <= innerStart + lead) return
  if (decodeHTML(normalizeNewlines(source.slice(innerStart + lead, loc.endOffset))) === first.value) loc.startOffset = innerStart + lead
}

// True when the element's children sit in the source exactly as the parser
// placed them: in order and covering the whole content range. The parser moves
// nodes in a few places (text after </body>, foster-parented table content,
// implied wrappers); such elements are quoted, never rewritten from items.
export function isContiguous(entry) {
  if (entry.innerEnd == null) return false
  const kids = childrenOf(entry.node)
  let at = entry.innerStart
  // the line break after <pre> is in no child, or is where the first one starts
  if (entry.lead && kids[0]?.sourceCodeLocation?.startOffset !== at) at += entry.lead
  for (const n of kids) {
    const l = n.sourceCodeLocation
    if (!l || l.startOffset !== at) return false
    at = l.endOffset
  }
  return at === entry.innerEnd
}

// Where a new attribute can go inside a start tag: before `>`, or before `/>`
// when the slash really closes the tag (in `<a href=/x/>` it is part of the value).
export function attrInsertPoint(source, node) {
  const st = node.sourceCodeLocation.startTag
  const end = st.endOffset
  if (source[end - 2] === '/') {
    const attrs = Object.values(st.attrs || {})
    const slashInValue = attrs.some((a) => a.endOffset === end - 1)
    if (!slashInValue) return end - 2
  }
  return end - 1
}

function attrPadding(source, point) {
  return /[ \t\n\f\r]/.test(source[point - 1]) ? '' : ' '
}

function locationPatch(source, entry, offset = 0) {
  const attr = entry.node.sourceCodeLocation.startTag.attrs?.[LOC_ATTR]
  const text = LOC_ATTR + '="' + entry.loc + '"'
  if (attr) return [attr.startOffset - offset, text, attr.endOffset - offset]
  const at = attrInsertPoint(source, entry.node)
  return [at - offset, attrPadding(source, at) + text]
}

// The preview copy: data-rh-loc on every source element, plus an injected head
// snippet (the runtime), and with `root` root-relative URLs rebased (see below).
// With `noRefresh` (pages shown with scripts blocked), a <meta http-equiv=refresh>
// gets an inert http-equiv value, so the page cannot send the preview elsewhere.
// The original source is never written from here.
export function instrument(source, { inject = '', index = indexElements(source), root = '', noRefresh = false } = {}) {
  const inserts = []
  for (const e of index.list) {
    if (RAW_TEXT.has(e.tag) && e.tag !== 'iframe' && e.tag !== 'textarea') continue
    inserts.push(locationPatch(source, e))
  }
  if (root) for (const at of rootUrlOffsets(source, index.doc)) inserts.push([at, root])
  if (noRefresh) for (const at of refreshOffsets(source, index)) inserts.push([at, 'x-rh-'])
  if (inject) inserts.push([injectPoint(source, index), inject])
  return splice(source, inserts)
}

// Where the http-equiv value of each <meta http-equiv=refresh> starts. The parser
// keeps the first of duplicate attributes, and so does this: changing that one's
// value leaves no refresh behind. Template content is not in the page.
function refreshOffsets(source, index) {
  const out = []
  for (const e of index.list) {
    if (e.tag !== 'meta' || e.node.namespaceURI !== HTML_NS) continue
    const value = e.node.attrs.find((a) => a.name === 'http-equiv')?.value
    if (value?.trim().toLowerCase() !== 'refresh') continue
    const range = attrValueRange(source, e.node.sourceCodeLocation.startTag.attrs['http-equiv'])
    if (range) out.push(range[0])
  }
  return out
}

// ---------- page scripts ----------
// Does this page run code of its own? The editor asks this of its own copy of
// the text, never of the page. A page that runs none is shown with scripts
// blocked (a CSP nonce for the runtime only), where nothing else can post the
// runtime's messages. Counted: <script> (HTML or SVG), event handler attributes,
// javascript: URLs, srcdoc frames (they share the page's origin), <object>,
// <embed>, and SVG animations that can set a link to javascript:. Erring
// either way is safe: a page counted wrongly as static only has its scripts
// blocked by the CSP; one counted wrongly as scripted asks before editing.
const JS_URL = /^javascript:/i
// a link an edit may not write: it would run code when clicked
const SCRIPT_URL = /^(?:javascript|vbscript|data):/i
// attributes a browser follows or loads as a URL (xlink:href is parsed as `href`)
const URL_ATTR = /^(href|src|action|formaction|data|poster|background|codebase|archive|classid|longdesc|lowsrc|dynsrc|cite|manifest|icon|ping)$/i
const SVG_NS = 'http://www.w3.org/2000/svg'
const SVG_ANIMATIONS = new Set(['set', 'animate', 'animateMotion', 'animateTransform', 'animateColor'])
const PLUGINS = new Set(['object', 'embed', 'applet'])
// How a browser reads a URL: tabs and newlines dropped, leading C0 and spaces trimmed.
const urlValue = (v) => v.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+/, '')

export function hasScripts(source, doc = parseSource(source)) {
  const stack = [doc]
  while (stack.length) {
    const node = stack.pop()
    for (const n of childrenOf(node)) if (n.tagName) stack.push(n)
    if (!node.tagName) continue
    const html = node.namespaceURI === HTML_NS
    if (node.tagName === 'script' || (html && PLUGINS.has(node.tagName))) return true
    if (html && node.tagName === 'iframe' && node.attrs.some((a) => a.name === 'srcdoc')) return true
    const animation = node.namespaceURI === SVG_NS && SVG_ANIMATIONS.has(node.tagName)
    for (const { name, value } of node.attrs) {
      if (/^on/i.test(name) || (URL_ATTR.test(name) && JS_URL.test(urlValue(value)))) return true
      if (animation && (/(^|:)href$/i.test(name === 'attributeName' ? value.trim() : '') || /javascript:/i.test(value.replace(/[\t\n\r]/g, '')))) return true
    }
  }
  return false
}

// The instrumented text of source[from, to): what the preview should hold for a
// piece of content after an edit (the edited element's new inner HTML).
export function instrumentRange(source, from, to, index = indexElements(source), { root = '' } = {}) {
  // set as innerHTML, the line break the parser drops after <pre> would show
  from = Math.min(to, from + (index.list.find((e) => e.lead && e.innerStart === from)?.lead ?? 0))
  const inserts = []
  for (const e of index.list) {
    if (e.loc < from || e.tagEnd > to) continue
    if (RAW_TEXT.has(e.tag) && e.tag !== 'iframe' && e.tag !== 'textarea') continue
    inserts.push(locationPatch(source, e, from))
  }
  if (root) for (const at of rootUrlOffsets(source, index.doc, from, to)) inserts.push([at - from, root])
  return splice(source.slice(from, to), inserts)
}

// ---------- root-relative URLs ----------
// The preview serves a page at /<capability>/f/<absolute path>, so a URL that
// starts with one "/" (src="/app.js", <base href="/slides/">) would drop the
// capability and miss. In the preview copy such URLs get `root` put in front:
// a path that stands for the workspace root, /<capability>/f/<root path>. Only
// markup is rebased: attributes that load or link something, style attributes,
// <style> text, and (rebaseCss) stylesheets the preview serves. URLs that
// scripts build at run time (fetch('/data.json'), import '/x.js') are not.
const URL_ATTRS = {
  a: ['href'], area: ['href'], base: ['href'], link: ['href', 'imagesrcset'],
  script: ['src'], img: ['src', 'srcset'], source: ['src', 'srcset'], iframe: ['src'], frame: ['src'],
  embed: ['src'], track: ['src'], audio: ['src'], video: ['src', 'poster'], input: ['src'], object: ['data'],
  body: ['background'], table: ['background'], td: ['background'], th: ['background'],
}
const SVG_URL_ATTRS = ['href', 'xlink:href']
// one leading slash: "//host" and "/\host" name another host
const rootRelative = (url) => /^[\x00-\x20]*\/(?![/\\])/.test(url.replace(/[\t\n\r]/g, ''))
const CSS_STRING = String.raw`"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'`
const CSS_COMMENT = String.raw`\/\*[\s\S]*?(?:\*\/|$)`
const CSS_SPACE = String.raw`[\t\n\f\r ]`
const CSS_BOUNDARY = String.raw`(?<![\w\u0080-\uFFFF@#\\-])`
const CSS_TOKENS = new RegExp([
  String.raw`${CSS_BOUNDARY}url\(${CSS_SPACE}*(?<url>${CSS_STRING}|(?:\\[\s\S]|[^()\t\n\f\r "'\\])+)${CSS_SPACE}*\)`,
  `${CSS_BOUNDARY}@import(?:${CSS_SPACE}|${CSS_COMMENT})*(?<import>${CSS_STRING})`,
  CSS_STRING,
  CSS_COMMENT,
].join('|'), 'dgi')

// Offsets of the leading "/" of root-relative url() and @import in CSS text.
function cssUrlOffsets(css, base = 0) {
  const out = []
  for (const m of css.matchAll(CSS_TOKENS)) {
    const token = m.groups.url ?? m.groups.import
    if (!token) continue // A standalone CSS string or comment.
    const quoted = token[0] === '"' || token[0] === "'"
    const value = quoted ? token.slice(1, -1) : token
    // Escaped CSS URLs need CSS decoding before they can be classified.
    if (value.includes('\\') || !rootRelative(value)) continue
    const [start] = m.indices.groups.url ?? m.indices.groups.import
    out.push(base + start + token.indexOf('/'))
  }
  return out
}

export function rebaseCss(css, root) {
  return splice(css, cssUrlOffsets(css).map((at) => [at, root]))
}

// The raw value of an attribute: [start, end) without quotes.
function attrValueRange(source, a) {
  const raw = source.slice(a.startOffset, a.endOffset)
  const eq = raw.indexOf('=')
  if (eq < 0) return null
  let i = eq + 1
  while (i < raw.length && /[\t\n\f\r ]/.test(raw[i])) i++
  let end = raw.length
  if ((raw[i] === '"' || raw[i] === "'") && raw.length - 1 > i && raw[raw.length - 1] === raw[i]) {
    i++
    end--
  }
  return [a.startOffset + i, a.startOffset + end]
}

// Match tokens after HTML decoding, then translate their offsets back to the
// original attribute so its entity spellings are preserved.
function attributeUrlOffsets(raw, base, offsetsOf) {
  if (!raw.includes('&')) return offsetsOf(raw).map((at) => base + at)
  let value = ''
  let start = 0
  let decoded = ''
  const shifts = []
  const decoder = new EntityDecoder(htmlDecodeTree, (cp) => { decoded += String.fromCodePoint(cp) })
  for (let at = raw.indexOf('&'); at >= 0; at = raw.indexOf('&', at + 1)) {
    decoder.startEntity(DecodingMode.Attribute)
    decoded = ''
    let length = decoder.write(raw, at + 1)
    if (length < 0) length = decoder.end()
    if (length === 0) continue
    value += raw.slice(start, at) + decoded
    start = at + length
    shifts.push([value.length, start - value.length])
    at = start - 1
  }
  value += raw.slice(start)
  let i = 0
  const out = []
  for (const at of offsetsOf(value)) {
    while (i < shifts.length && shifts[i][0] <= at) i++
    const offset = at + (shifts[i - 1]?.[1] ?? 0)
    if (raw[offset] === '/') out.push(base + offset)
  }
  return out
}

// Where to put the root in one URL written at source[start, end): before its
// raw leading "/", when the decoded value is root-relative.
function urlOffset(source, start, end) {
  if (!rootRelative(decodeHTMLAttribute(source.slice(start, end)))) return null
  let i = start
  while (i < end && /[\t\n\f\r ]/.test(source[i])) i++
  return source[i] === '/' ? i : null // an encoded slash (&#47;) is left alone
}

// Candidate URLs in a srcset: separated by commas, each followed by descriptors.
function srcsetOffsets(value) {
  const out = []
  const end = value.length
  let i = 0
  while (i < end) {
    while (i < end && /[\t\n\f\r ,]/.test(value[i])) i++
    const urlStart = i
    while (i < end && !/[\t\n\f\r ]/.test(value[i])) i++
    if (i === urlStart) break
    if (value[urlStart] === '/' && rootRelative(value.slice(urlStart, i))) out.push(urlStart)
    if (value[i - 1] === ',') continue
    for (let depth = 0; i < end && (value[i] !== ',' || depth); i++) {
      if (value[i] === '(') depth++
      else if (value[i] === ')') depth = Math.max(0, depth - 1)
    }
  }
  return out
}

// Every root-relative URL in the markup of source[from, to), template content
// included (its clones load the same URLs).
function rootUrlOffsets(source, doc, from = 0, to = source.length) {
  const out = []
  const seen = new Set() // parser copies share a start tag
  const stack = [doc]
  while (stack.length) {
    const node = stack.pop()
    const kids = childrenOf(node)
    for (let i = kids.length - 1; i >= 0; i--) if (kids[i].tagName) stack.push(kids[i])
    const loc = node.sourceCodeLocation
    const st = loc?.startTag
    if (!node.tagName || !st || seen.has(st.startOffset) || st.startOffset < from || st.endOffset > to) continue
    seen.add(st.startOffset)
    const html = node.namespaceURI === HTML_NS
    const names = html ? URL_ATTRS[node.tagName] || [] : node.namespaceURI === 'http://www.w3.org/2000/svg' ? SVG_URL_ATTRS : []
    for (const [name, a] of Object.entries(st.attrs || {})) {
      const range = (names.includes(name) || name === 'style') && attrValueRange(source, a)
      if (!range) continue
      const offsetsOf = name === 'style' ? cssUrlOffsets : name === 'srcset' || name === 'imagesrcset' ? srcsetOffsets : null
      if (offsetsOf) {
        const [start, end] = range
        for (const at of attributeUrlOffsets(source.slice(start, end), start, offsetsOf)) out.push(at)
      } else {
        const at = urlOffset(source, range[0], range[1])
        if (at != null) out.push(at)
      }
    }
    if (node.tagName === 'style') {
      const end = loc.endTag ? loc.endTag.startOffset : loc.endOffset
      if (end <= to) out.push(...cssUrlOffsets(source.slice(st.endOffset, end), st.endOffset))
    }
  }
  return out
}

// Can this element be edited in place as text? Its content must sit in the
// source as parsed, and hold only text and inline elements that do too, all
// above the browser's nesting limit and outside SVG and MathML.
export function textEditable(entry, index) {
  if (!isContiguous(entry) || VOID.has(entry.tag) || RAW_TEXT.has(entry.tag) || entry.depth >= MAX_DEPTH) return false
  if (inForeignContent(entry.node)) return false
  if (['html', 'head', 'body', 'svg', 'math', 'table', 'tbody', 'thead', 'tr', 'ul', 'ol', 'select', 'template'].includes(entry.tag)) return false
  if (!childrenOf(entry.node).some((n) => n.nodeName === '#text' && n.value.trim())) return false
  const stack = [entry.node]
  while (stack.length) {
    for (const n of childrenOf(stack.pop())) {
      if (n.nodeName === '#text') continue
      if (!n.tagName) return false // comments and the like
      const l = n.sourceCodeLocation?.startTag?.startOffset
      const e = l != null && index.byLoc.get(l)
      if (!e || e.node !== n || !INLINE_OK.has(n.tagName)) return false // not written, or a parser copy
      if (n.tagName === 'br') continue
      if (!isContiguous(e) || e.depth >= MAX_DEPTH) return false
      stack.push(n)
    }
  }
  return true
}

// Right after <head ...>, else after <html ...>, else after a doctype, else at 0.
function injectPoint(source, index) {
  const head = index.list.find((e) => e.tag === 'head')
  if (head) return head.tagEnd
  const html = index.list.find((e) => e.tag === 'html')
  if (html) return html.tagEnd
  const doctype = index.doc.childNodes.find((n) => n.nodeName === '#documentType')
  return doctype?.sourceCodeLocation?.endOffset ?? (source.startsWith('\uFEFF') ? 1 : 0)
}

function splice(source, inserts) {
  inserts.sort((a, b) => a[0] - b[0])
  let out = ''
  let last = 0
  for (const [at, text, end = at] of inserts) {
    if (at < last) continue // parser-created copies can share a start tag
    out += source.slice(last, at) + text
    last = end
  }
  return out + source.slice(last)
}

// ---------- write-back ----------

export class EditError extends Error {}

const escapeAttr = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;')
// Minimal text escaping: only what would change how the text parses. `>` and a
// lone `&` stay raw so untouched characters keep their original spelling.
export const escapeText = (v) =>
  String(v)
    .replace(/&(?=[A-Za-z0-9#])/g, '&amp;')
    .replace(/<(?=[A-Za-z/!?])/g, '&lt;')
    .replace(/ /g, '&nbsp;')

function need(index, loc, tag) {
  const e = index.byLoc.get(loc)
  if (!e) throw new EditError(`no element starts at offset ${loc}`)
  if (tag && e.tag !== tag) throw new EditError(`element at ${loc} is <${e.tag}>, expected <${tag}>`)
  return e
}

// Apply one edit and return the new source. Ops:
//   { type: 'inner', loc, tag?, html }         replace an element's content (raw HTML)
//   { type: 'content', loc, tag?, items }      replace content from editor items (see serializeItems)
//   { type: 'attr', loc, tag?, name, value }   set an attribute; value null removes it
// editBlock (below) is the checked way to change an element's tag, attributes or style.
export function applyEdit(source, op, index = indexElements(source)) {
  const e = need(index, op.loc, op.tag)
  if (op.type === 'inner' || op.type === 'content') {
    if (e.innerEnd == null || VOID.has(e.tag)) throw new EditError(`<${e.tag}> at ${e.loc} has no closed content`)
    if (op.type === 'content' && !isContiguous(e)) throw new EditError(`<${e.tag}> at ${e.loc} was rearranged by the parser; edit its source instead`)
    if (op.type === 'inner') return source.slice(0, e.innerStart) + op.html + source.slice(e.innerEnd)
    const after = source.slice(0, e.innerStart) + keepLead(source, e, serializeItems(source, index, e, op.items)) + source.slice(e.innerEnd)
    if (after !== source) staysInside(index, after, e)
    return after
  }
  if (op.type === 'attr') {
    checkAttrName(op.name)
    return spliceEdits(source, attrEdits(source, e, op.name, op.value))
  }
  throw new EditError(`unknown edit type ${op.type}`)
}

// The line break after <pre> stays, and content that begins with a line break of its
// own needs one more before it.
function keepLead(source, e, html) {
  if (!DROPS_BREAK.has(e.tag)) return html
  const lead = leadOf(source, e.tag, e.innerStart) || leadOf(html, e.tag, 0)
  return lead + (lead === '\r' && html[0] === '\n' ? `\r${html.slice(1)}` : html) // (or the two would be one break)
}

// New content must stay where it was put and change nothing around it: a link inside a
// link, for one, ends the outer one.
function staysInside(index, after, e) {
  const next = indexElements(after)
  const at = next.byLoc.get(e.loc)
  const ok = at?.innerEnd === e.innerEnd + after.length - index.source.length && isContiguous(at) && sameOutline(outline(index.doc, { hide: e.node }), outline(next.doc, { hide: at.node })) && asWritten(at, next)
  if (!ok) throw new EditError(`this content does not fit inside <${e.tag}> at ${e.loc}`)
}
// Nothing in it was added or rebuilt by the parser.
function asWritten(entry, index) {
  const stack = [...childrenOf(entry.node)]
  while (stack.length) {
    const n = stack.pop()
    if (n.tagName && index.byLoc.get(n.sourceCodeLocation?.startTag?.startOffset)?.node !== n) return false
    for (const c of childrenOf(n)) stack.push(c)
  }
  return true
}

// The page's tree as a flat list of tags and text (without spaces), as it is or as an
// edit means it to be: `skip` one node, have one `twice`, `swap` two neighbors, or show
// one `as` another tag. `hide` leaves out what is in a node. The parser moves and adds
// things of its own where tags do not fit, so an edit's result is held against this.
const IMPLIED = new Set(['tbody', 'colgroup'])
const AROUND = new Set(['#document', 'html', 'head', 'body'])
function outline(doc, { hide, skip, twice, swap, as } = {}) {
  const out = []
  const stack = [doc]
  while (stack.length) {
    const n = stack.pop()
    if (n === '>') out.push(n)
    else if (n === skip) continue
    else if (n.nodeName === '#comment' && AROUND.has(n.parentNode.nodeName)) continue // in or before <body>: no one can tell
    else if (n.nodeName === '#text') {
      const text = n.value.replace(/\s+/g, '')
      if (text && out.at(-1)?.[0] === '"') out[out.length - 1] += text
      else if (text) out.push(`"${text}`)
    } else {
      // a <tbody> nobody wrote comes and goes with its rows
      if (!IMPLIED.has(n.tagName) || n.sourceCodeLocation?.startTag) {
        out.push(`<${n === as?.node ? as.tag : n.nodeName}`)
        stack.push('>')
      }
      if (n === hide) continue
      let kids = childrenOf(n)
      if (twice?.parentNode === n) kids = kids.flatMap((c) => (c === twice ? [c, c] : [c]))
      if (swap?.[0].parentNode === n) kids = kids.map((c) => (c === swap[0] ? swap[1] : c === swap[1] ? swap[0] : c))
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
    }
  }
  return out
}
const sameOutline = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])

function checkAttrName(name) {
  if (!/^[A-Za-z_:][-A-Za-z0-9_:.]*$/.test(name) || name.toLowerCase() === LOC_ATTR) throw new EditError('bad attribute name')
  if (/^on/i.test(name)) throw new EditError('event handler attributes are not editable here')
}

// Edits are [start, end, text], applied to non-overlapping ranges.
function spliceEdits(source, edits) {
  return splice(source, edits.filter(Boolean).map(([start, end, text]) => [start, text, end]))
}

// Taking an attribute out takes the whitespace before it too. Of an attribute written
// twice the parser keeps the first: all of them go, or the second would come into force.
function attrRemovals(source, entry, name) {
  const want = name.toLowerCase()
  if (!entry.node.sourceCodeLocation.startTag.attrs?.[want]) return []
  const at = entry.loc + 1 + entry.tag.length
  const out = []
  for (const m of source.slice(at, entry.tagEnd).matchAll(/[\s/]*([^\s/>=][^\s/>=]*)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*))?/g)) {
    if (m[1].toLowerCase() !== want) continue
    const lead = /^[\s/]*/.exec(m[0])[0]
    out.push([at + m.index + lead.length - /\s*$/.exec(lead)[0].length, at + m.index + m[0].length, ''])
  }
  return out
}

// The edits that give an element's attribute a value (null removes it). An attribute
// already there keeps its name as spelled, its kind of quotes, and the spelling of the
// part that stays. `steps`: the values on the way there, when the change is in several
// places (each step then touches one of them only).
function attrEdits(source, entry, name, value, steps = [value]) {
  if (value == null) return attrRemovals(source, entry, name)
  const at = entry.node.sourceCodeLocation.startTag.attrs?.[name.toLowerCase()]
  if (at) {
    const range = attrValueRange(source, at)
    const quote = range && source[range[0] - 1] === source[range[1]] ? source[range[1]] : ''
    if (quote === '"' || quote === "'") {
      let raw = source.slice(range[0], range[1])
      let was = attrValue(entry.node, name) ?? ''
      for (const next of steps) {
        raw = respellAttr(raw, was, next, quote)
        was = next
      }
      return [[range[0], range[1], raw]]
    }
    const spelled = source.slice(at.startOffset, at.endOffset).match(/^[^\s=]+/)[0]
    return [[at.startOffset, at.endOffset, `${spelled}="${escapeAttr(value)}"`]]
  }
  const point = attrInsertPoint(source, entry.node)
  return [[point, point, `${attrPadding(source, point)}${name}="${escapeAttr(value)}"`]]
}
function respellAttr(raw, oldValue, newValue, quote) {
  const escape = quote === '"' ? escapeAttr : (v) => String(v).replace(/&/g, '&amp;').replace(/'/g, '&#39;')
  return respellWith(raw, oldValue, newValue, { decode: decodeHTMLAttribute, escape, safe: (text) => !text.includes(quote) })
}

// ---------- block properties ----------
// Tags one text block can become. All hold text and inline elements, and none needs
// a particular parent. (<p> to <ul> or <li> to <p> move content between parents:
// that is a rewrite, not a property.)
export const TURN_INTO = ['p', 'h1', 'h2', 'h3', 'h4', 'blockquote']
const TURN_FROM = new Set([...TURN_INTO, 'h5', 'h6', 'div'])
const LISTS = ['ul', 'ol']

// Attributes the properties panel may write: these on any element, those by tag.
const COMMON_ATTRS = ['class', 'id', 'title']
const TAG_ATTRS = { a: ['href', 'target'], img: ['src', 'alt'] }
const attrsOf = (tag) => [...(TAG_ATTRS[tag] || []), ...COMMON_ATTRS]

// Style properties it may write inline, and what a value may look like: one plain
// value, nothing that could end the declaration or load a URL.
const STYLE_PROPS = ['text-align', 'color', 'background-color', 'font-size', 'width', 'height']
const STYLE_VALUE = /^(?!.*(?:url|expression|image-set)\s*\()[-#%.,\w\s()+*/]{1,120}$/i

const attrValue = (node, name) => node.attrs.find((a) => !a.prefix && a.name === name)?.value ?? null

// What the properties panel shows for an element, as the source has it (the page's
// computed look is the page's to say).
export function describeBlock(entry, index) {
  const { node, tag } = entry
  const html = node.namespaceURI === HTML_NS
  const text = textEditable(entry, index)
  const parent = entry.parent != null ? index.byLoc.get(entry.parent) : null
  const list = LISTS.includes(tag) ? entry : tag === 'li' && LISTS.includes(parent?.tag) ? parent : null
  const css = styleDeclarations(attrValue(node, 'style') ?? '')
  return {
    loc: entry.loc,
    tag,
    // SVG and MathML have attributes of their own rules: shown, not written here
    editable: html && !['html', 'head', 'body'].includes(tag),
    text,
    turnInto: text && TURN_FROM.has(tag) ? TURN_INTO : [],
    list: list && list.innerEnd != null ? { loc: list.loc, tag: list.tag, numbered: ['start', 'reversed', 'type'].some((name) => attrValue(list.node, name) != null) } : null,
    attrs: Object.fromEntries(attrsOf(tag).map((name) => [name, attrValue(node, name)])),
    style: Object.fromEntries(STYLE_PROPS.map((name) => [name, inEffect(css.filter((d) => d.name === name))?.value ?? null])),
    ops: describeOps(entry, index),
  }
}

// ---------- a whole element: remove, copy, move ----------
// Not offered where a tag means its place (page parts, table cells) or where the parser
// would not have the element as written.
const FIXED = new Set(['html', 'head', 'body', 'td', 'th', 'thead', 'tbody', 'tfoot', 'caption', 'colgroup', 'col', 'title', 'base', 'link', 'meta', 'script', 'style', 'source', 'track', 'param'])
// A copy of these would answer to the same name, or run twice.
const NO_COPY = new Set(['form', 'input', 'select', 'textarea', 'button', 'label', 'fieldset', 'output', 'datalist', 'script', 'style', 'iframe', 'object', 'embed', 'dialog', 'map'])
const MEDIA = new Set(['img', 'video', 'audio', 'picture', 'svg', 'canvas', 'iframe', 'object', 'embed', 'table', 'hr', 'button', 'input', 'select', 'textarea'])

const within = (index, entry) => index.list.filter((e) => e.start >= entry.start && e.end <= entry.end && e !== entry)
const movable = (entry) => entry.node.namespaceURI === HTML_NS && !FIXED.has(entry.tag) && entry.end != null

// What can be done to it: `one` is false when it holds several blocks (a section, a list).
function describeOps(entry, index) {
  const can = movable(entry)
  const inner = can ? within(index, entry) : []
  let blocks = textEditable(entry, index) || MEDIA.has(entry.tag) ? 1 : 0
  for (const e of inner) if (blocks < 2 && ((!INLINE_OK.has(e.tag) && textEditable(e, index)) || MEDIA.has(e.tag))) blocks++
  return {
    remove: can,
    copy: can && ![entry, ...inner].some((e) => NO_COPY.has(e.tag)),
    up: can && !!neighbor(entry, index, -1),
    down: can && !!neighbor(entry, index, 1),
    one: blocks < 2,
  }
}
// The element right before or after it in the same parent, with nothing but space between.
function neighbor(entry, index, dir) {
  const all = childrenOf(entry.node.parentNode ?? {})
  for (let i = all.indexOf(entry.node) + dir; i >= 0 && i < all.length; i += dir) {
    const n = all[i]
    if (n.nodeName === '#text' && !n.value.trim()) continue
    const loc = n.sourceCodeLocation?.startTag?.startOffset
    const e = loc == null ? null : index.byLoc.get(loc)
    return e?.node === n && e.end != null && movable(e) ? e : null
  }
  return null
}

// Remove, copy or move an element ('remove' | 'copy' | 'up' | 'down'). Returns the new
// source and what the open page needs to follow: `map`, ranges of locations that moved
// ([from, to) by delta; to null is the end), counted before the change; `at`, the
// element's own location afterwards (the copy's, or null once removed); `beside`, the
// neighbor it changed places with, [before, after].
export function editElement(source, { loc, tag, action }, index = indexElements(source)) {
  const e = need(index, loc, tag)
  if (!describeOps(e, index)[action]) throw new EditError(`<${e.tag}> at ${e.loc}: ${action} is not possible here`)
  const plan = { remove: planRemove, copy: planCopy, up: planMove, down: planMove }[action](source, e, index, action)
  const next = indexElements(plan.source)
  const want = plan.expect(index)
  const ok =
    next.list.length === want.length &&
    next.list.every((n, i) => n.loc === want[i].loc && n.tag === want[i].tag && n.parent === want[i].parent) &&
    sameOutline(outline(index.doc, plan.means), outline(next.doc))
  if (!ok) throw new EditError(`<${e.tag}> at ${e.loc} is held in place by the tags around it`)
  return { source: plan.source, map: plan.map, at: plan.at, beside: plan.beside ?? null, from: plan.from ?? null, to: plan.to ?? null }
}
export const mapLoc = (loc, map) => {
  for (const { from, to, delta } of map) if (loc >= from && (to == null || loc < to)) return loc + delta
  return loc
}
const mapped = (list, map) =>
  list.map((e) => ({ loc: mapLoc(e.loc, map), tag: e.tag, parent: e.parent == null ? null : mapLoc(e.parent, map) })).sort((a, b) => a.loc - b.loc)

// An element alone on its lines goes with the lines.
function ownLines(source, e) {
  let a = e.start
  while (a > 0 && /[ \t]/.test(source[a - 1])) a--
  let b = e.end
  while (b < source.length && /[ \t]/.test(source[b])) b++
  const starts = a === 0 || /[\r\n]/.test(source[a - 1])
  const br = /^(?:\r\n|\r|\n)/.exec(source.slice(b, b + 2))?.[0] ?? ''
  return starts && (br || b === source.length) ? { a, b: b + br.length, indent: source.slice(a, e.start) } : null
}
function planRemove(source, e, index) {
  const { a, b } = ownLines(source, e) ?? { a: e.start, b: e.end }
  const map = [{ from: b, to: null, delta: a - b }]
  return {
    source: source.slice(0, a) + source.slice(b),
    map,
    at: null,
    from: a,
    to: b,
    means: { skip: e.node },
    expect: () => mapped(index.list.filter((x) => x.start < e.start || x.end > e.end), map),
  }
}
function planCopy(source, e, index) {
  const lines = ownLines(source, e)
  const eol = /\r\n|\r|\n/.exec(source.slice(0, e.start))?.[0] ?? '\n'
  const gap = lines ? eol + lines.indent : ''
  // ids name one element: the copy has none
  const all = [e, ...within(index, e)]
  const cuts = all.flatMap((x) => attrRemovals(source, x, 'id')).map(([s, t]) => [s - e.start, t - e.start, ''])
  const text = spliceEdits(source.slice(e.start, e.end), cuts)
  const inCopy = (loc) => e.end + gap.length + (loc - e.start) - cuts.reduce((n, [s, t]) => (loc - e.start >= t ? n + t - s : n), 0)
  const map = [{ from: e.end, to: null, delta: gap.length + text.length }]
  return {
    source: source.slice(0, e.end) + gap + text + source.slice(e.end),
    map,
    at: inCopy(e.loc),
    from: e.end,
    to: e.end + gap.length + text.length,
    means: { twice: e.node },
    expect: () =>
      [...mapped(index.list, map), ...all.map((x) => ({ loc: inCopy(x.loc), tag: x.tag, parent: x === e ? e.parent : inCopy(x.parent) }))].sort((x, y) => x.loc - y.loc),
  }
}
function planMove(source, e, index, action) {
  const other = neighbor(e, index, action === 'up' ? -1 : 1)
  const [x, y] = action === 'up' ? [other, e] : [e, other]
  const gap = source.slice(x.end, y.start)
  const map = [
    { from: x.start, to: x.end, delta: y.end - x.end },
    { from: y.start, to: y.end, delta: x.start - y.start },
  ]
  return {
    source: source.slice(0, x.start) + source.slice(y.start, y.end) + gap + source.slice(x.start, x.end) + source.slice(y.end),
    map,
    at: mapLoc(e.loc, map),
    means: { swap: [x.node, y.node] },
    beside: [other.loc, mapLoc(other.loc, map)],
    expect: () => mapped(index.list, map),
  }
}

// Split a style attribute's text into declarations, minding strings, comments and
// brackets of all kinds (a custom property may hold whole blocks). Offsets are into `css`.
export function styleDeclarations(css) {
  const out = []
  let start = 0
  const open = [] // the closing brackets still to come
  const push = (end) => {
    const m = /^((?:\s|\/\*[\s\S]*?\*\/)*)([-\w]+)\s*:([\s\S]*)$/.exec(css.slice(start, end))
    if (!m) return
    const value = m[3].replace(/\/\*[\s\S]*?\*\//g, ' ').trim()
    out.push({
      name: m[2].startsWith('--') ? m[2] : m[2].toLowerCase(),
      value: value.replace(/\s*!\s*important$/i, ''),
      important: /!\s*important$/i.test(value),
      start: start + m[1].length,
      end: start + css.slice(start, end).trimEnd().length,
    })
  }
  for (let i = 0; i <= css.length; i++) {
    const c = css[i]
    if (c === undefined || (c === ';' && !open.length)) {
      push(Math.min(i, css.length))
      start = i + 1
    } else if (c === '"' || c === "'") {
      for (i++; i < css.length && css[i] !== c; i++) if (css[i] === '\\') i++
    } else if (c === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2)
      i = close < 0 ? css.length - 1 : close + 1
    } else if (c === '\\') i++
    else if ('([{'.includes(c)) open.push({ '(': ')', '[': ']', '{': '}' }[c])
    else if (c === open.at(-1)) open.pop()
  }
  return out
}

// Of declarations of one property: the last, or the last !important one if any is.
const inEffect = (list) => list.findLast((d) => d.important) ?? list.at(-1)

// `css` with one property set (null takes it out). Every other declaration, comment
// and space keeps its text. Of duplicates, the one in effect takes the value and the
// others go. `step` hears of the text after each single change.
export function setStyle(css, name, value, step = () => {}) {
  const mine = styleDeclarations(css).filter((d) => d.name === name)
  const keep = value == null ? null : inEffect(mine)
  let text = css
  const to = (next) => {
    text = next
    step(text)
  }
  for (const d of mine.reverse()) {
    if (d === keep) {
      to(`${text.slice(0, d.start)}${name}: ${value}${d.important ? ' !important' : ''}${text.slice(d.end)}`)
      continue
    }
    const after = /^\s*;\s*/.exec(text.slice(d.end))
    to(after ? text.slice(0, d.start) + text.slice(d.end + after[0].length) : text.slice(0, d.start).replace(/;?\s*$/, ''))
  }
  if (value == null || keep) return text
  const base = text.trimEnd()
  to(`${base}${base && !base.endsWith(';') ? ';' : ''}${base ? ' ' : ''}${name}: ${value}`)
  return text
}

// Change an element itself rather than its content. `changes`, any of:
//   tag:   one of TURN_INTO (or ul <-> ol)
//   attrs: { name: value | null }
//   style: { property: value | null }   merged into the style attribute
// Returns the new source, and what the open page needs to follow without a reload:
//   shifts  [{ from, delta }], ascending: a location >= from moves by delta (all
//           counted from the offsets before the change)
//   names   the attributes that changed
//   tag     the new tag, or null
export function editBlock(source, { loc, tag, changes }, index = indexElements(source)) {
  const e = need(index, loc, tag)
  if (!describeBlock(e, index).editable) throw new EditError(`<${e.tag}> at ${e.loc} has no properties to edit here`)
  const values = new Map()
  for (const [name, raw] of Object.entries(changes.attrs || {})) {
    if (!attrsOf(e.tag).includes(name)) throw new EditError(`${name} is not editable on <${e.tag}>`)
    const value = raw == null ? null : String(raw)
    const link = name === 'href' || name === 'src'
    if (value != null && link && SCRIPT_URL.test(urlValue(value)) && !(name === 'src' && /^data:image\//i.test(urlValue(value)))) {
      throw new EditError(`${name} cannot run code`)
    }
    values.set(name, value)
  }
  const steps = []
  if (changes.style) {
    let css = attrValue(e.node, 'style') ?? ''
    for (const [name, value] of Object.entries(changes.style)) {
      if (!STYLE_PROPS.includes(name)) throw new EditError(`${name} is not editable here`)
      if (value != null && !STYLE_VALUE.test(value)) throw new EditError(`"${value}" is not a value for ${name}`)
      css = setStyle(css, name, value, (text) => steps.push(text))
    }
    values.set('style', css.trim() ? css : null)
  }
  const edits = []
  const names = []
  for (const [name, value] of values) {
    if (attrValue(e.node, name) === value) continue
    names.push(name)
    edits.push(...attrEdits(source, e, name, value, name === 'style' ? steps : undefined))
  }
  let to = null
  if (changes.tag != null && changes.tag !== e.tag) {
    to = changes.tag
    const lists = LISTS.includes(e.tag) && LISTS.includes(to)
    if (!lists && !describeBlock(e, index).turnInto.includes(to)) throw new EditError(`<${e.tag}> cannot become <${to}>`)
    if (e.innerEnd == null) throw new EditError(`<${e.tag}> at ${e.loc} has no end tag`)
    edits.push([e.loc + 1, e.loc + 1 + e.tag.length, to], [e.innerEnd + 2, e.innerEnd + 2 + e.tag.length, to])
  }
  edits.sort((a, b) => a[0] - b[0])
  // several attributes added at one point are one insertion
  const merged = []
  for (const x of edits) {
    const last = merged.at(-1)
    if (last && x[0] === x[1] && last[0] === x[0] && last[1] === x[1]) last[2] += /^\s/.test(x[2]) ? x[2] : ` ${x[2]}`
    else merged.push([...x])
  }
  const after = spliceEdits(source, merged)
  const shifts = merged.map(([start, end, text]) => ({ from: end, delta: text.length - (end - start) })).filter((x) => x.delta)
  if (to) sameShape(index, after, shifts, e, to)
  return { source: after, shifts, names, tag: to }
}

// A new tag must change nothing else: where a tag closes others (a heading inside a
// heading), the parser would rearrange the page around it.
function sameShape(index, after, shifts, entry, to) {
  const next = indexElements(after)
  const moved = (loc) => (loc == null ? null : shiftLoc(loc, shifts))
  const ok = next.list.length === index.list.length && next.list.every((n, i) => {
    const o = index.list[i]
    return n.loc === moved(o.loc) && n.parent === moved(o.parent) && n.tag === (o === entry ? to : o.tag)
  }) && sameOutline(outline(index.doc, { as: { node: entry.node, tag: to } }), outline(next.doc))
  if (!ok) throw new EditError(`<${entry.tag}> cannot become <${to}> here`)
}

export const shiftLoc = (loc, shifts) => shifts.reduce((at, { from, delta }) => (loc >= from ? at + delta : at), loc)
// The shifts that lead back.
export function invertShifts(shifts) {
  let sum = 0
  return shifts.map(({ from, delta }) => ({ from: from + (sum += delta), delta: -delta }))
}
// An element's start tag as the preview has it (location, rebased URLs).
export function instrumentedStartTag(source, loc, index = indexElements(source), { root = '' } = {}) {
  const e = need(index, loc)
  return instrumentRange(source, e.loc, e.tagEnd, index, { root })
}

// Inline tags a direct text edit may keep or create. Anything else the browser
// inserts while editing (div, p, span with styles, font) is unwrapped.
export const INLINE_OK = new Set(['a', 'b', 'strong', 'i', 'em', 'u', 's', 'code', 'mark', 'sub', 'sup', 'small', 'span', 'br', 'kbd', 'abbr', 'time', 'q', 'cite', 'del', 'ins'])

// Turn the edited element's new children into source text, reusing original
// bytes wherever the content did not change.
//
// items: [{ kind: 'text', value } | { kind: 'el', loc, children? } (an original
//         child, kept byte-for-byte, or with its own content rebuilt from
//         children) | { kind: 'new', tag, children: items } (created by editing)]
// A text item keeps its original raw spelling (entities, nbsp form) when its
// decoded value equals the original text at the same position between anchors.
export function serializeItems(source, index, parentEntry, items) {
  // Text can also move into or out of an element that stays (a format joined to the one
  // beside it). Then the whole is as it was while an element's content is not.
  const moved = () => items.some((item) => item.children) && textOfItems(index, items) === textOf(parentEntry.node)
  return keepsShape(index, parentEntry, items) && !moved()
    ? serializeInPlace(source, index, parentEntry, items)
    : serializeRebuilt(source, index, parentEntry, items)
}
const textOfItems = (index, items) =>
  items.map((item) => (item.kind === 'text' ? item.value : item.children ? textOfItems(index, item.children) : item.loc != null && index.byLoc.has(item.loc) ? textOf(index.byLoc.get(item.loc).node) : '')).join('')

// True when only text changed: every original child is still a child of the same
// element, once and in order, and nothing was added.
function keepsShape(index, parentEntry, items) {
  let last = -1
  for (const item of items) {
    if (item.kind === 'text') continue
    if (item.kind !== 'el' || item.attrs || item.tag) return false
    const child = index.byLoc.get(item.loc)
    if (!child) throw new EditError(`no element starts at offset ${item.loc}`)
    if (child.parent !== parentEntry.loc || item.loc <= last) return false
    last = item.loc
    if (item.children && !keepsShape(index, child, item.children)) return false
  }
  return true
}

function serializeInPlace(source, index, parentEntry, items) {
  const original = childrenOf(parentEntry.node)
  // original children grouped into segments between anchored elements
  const anchorPos = new Map()
  original.forEach((n, i) => {
    const l = n.sourceCodeLocation?.startTag?.startOffset
    if (n.tagName && l != null && index.byLoc.get(l)?.node === n) anchorPos.set(l, i) // a parser copy is no anchor
  })
  let cursor = 0 // index into original children of the current segment start
  let textSeen = 0 // text items seen in the current segment
  const segmentTexts = (from) => {
    const out = []
    for (let i = from; i < original.length; i++) {
      const n = original[i]
      if (n.tagName && anchorPos.get(n.sourceCodeLocation?.startTag?.startOffset) === i) break
      if (n.nodeName === '#text') out.push(n)
    }
    return out
  }
  let texts = segmentTexts(0)
  const from = contentStart(source, parentEntry.node)
  let out = ''
  for (const item of items) {
    if (item.kind === 'el') {
      const pos = anchorPos.get(item.loc)
      if (pos == null) throw new EditError(`element ${item.loc} is not a child of ${parentEntry.loc}`)
      const child = index.byLoc.get(item.loc)
      if (item.children) {
        if (!isContiguous(child)) throw new EditError(`<${child.tag}> at ${child.loc} was rearranged by the parser`)
        out += source.slice(child.start, child.innerStart) + serializeInPlace(source, index, child, item.children) + source.slice(child.innerEnd, child.end)
      } else {
        out += source.slice(child.start, child.end)
      }
      cursor = pos + 1
      texts = segmentTexts(cursor)
      textSeen = 0
    } else if (item.kind === 'text') {
      const orig = texts[textSeen++]
      if (orig) {
        out += respell(source.slice(Math.max(orig.sourceCodeLocation.startOffset, from), orig.sourceCodeLocation.endOffset), orig.value, item.value)
      } else {
        out += escapeText(item.value)
      }
    }
  }
  return out
}

// Content whose structure changed: something was added (a mark, a line break), or an
// original was wrapped, split or unwrapped. Items may then also be
//   { kind: 'copy', loc, children }   the other part of a split original: the same
//                                     start tag, without its id
//   el / copy with attrs: { href }    a link pointed elsewhere
//   el / copy with tag: 'span'        a mark taken off an element that has a class or
//                                     style of its own, which stays
//   { kind: 'new', tag: 'span', style, children }   see NEW_STYLE
// Text no longer lines up with the original text nodes, so it is matched as one
// stream: characters found again in the original keep their original spelling.
function serializeRebuilt(source, index, parentEntry, items) {
  const spelled = textUnits(source, parentEntry.node)
  const stream = []
  const within = (loc) => {
    const e = index.byLoc.get(loc)
    if (!e || e.loc <= parentEntry.loc || e.end > parentEntry.innerEnd) {
      throw new EditError(`element ${loc} is not inside ${parentEntry.loc}`)
    }
    if (!INLINE_OK.has(e.tag)) throw new EditError(`<${e.tag}> at ${loc} cannot be moved by a text edit`)
    return e
  }
  const collect = (list) => {
    for (const item of list) {
      if (item.kind === 'text') for (const ch of item.value) stream.push(ch)
      else if (item.kind === 'el' && !item.children) for (const u of textUnits(source, within(item.loc).node)) stream.push(u.text)
      else if (item.children) collect(item.children)
    }
  }
  collect(items)
  const match = alignUnits(spelled, stream)
  let at = 0
  const used = new Set()
  const text = (value) => {
    let plain = ''
    let out = ''
    const flush = () => {
      out += escapeText(plain)
      plain = ''
    }
    const chars = [...value]
    // an entity that stands for several characters is kept when all of them are here
    const whole = (u, i) => {
      for (let k = 1; k <= spelled[u].tail; k++) if (i + k >= chars.length || match[at + i + k] !== u + k) return false
      return true
    }
    for (let i = 0; i < chars.length; i++) {
      const u = match[at + i]
      if (u == null || spelled[u].raw == null || !whole(u, i)) plain += chars[i]
      else {
        flush()
        out += spelled[u].raw
        i += spelled[u].tail
      }
    }
    at += chars.length
    flush()
    return !/<[A-Za-z/!?]/.test(out) && decodeHTML(normalizeNewlines(out)) === value ? out : escapeText(value)
  }
  const emit = (list) => {
    let out = ''
    for (const item of list) {
      if (item.kind === 'text') out += text(item.value)
      else if (item.kind === 'new') {
        const [open, close] = newTags(item)
        out += open + emit(item.children || []) + close
      } else if (item.kind === 'el' || item.kind === 'copy') {
        const e = within(item.loc)
        const copy = item.kind === 'copy' || used.has(item.loc)
        used.add(item.loc)
        if (!copy && !item.children && !item.attrs && !item.tag) {
          at += textUnits(source, e.node).length
          out += source.slice(e.start, e.end)
          continue
        }
        if (e.innerEnd == null || !isContiguous(e)) throw new EditError(`<${e.tag}> at ${e.loc} was rearranged by the parser`)
        const edits = []
        if (copy) edits.push(...attrRemovals(source, e, 'id'))
        const href = item.attrs?.href
        if (href && e.tag === 'a' && href !== attrValue(e.node, 'href') && !SCRIPT_URL.test(urlValue(href))) edits.push(...attrEdits(source, e, 'href', href))
        const as = item.tag === 'span' && e.tag !== 'span' ? 'span' : null
        if (as) edits.push([e.loc + 1, e.loc + 1 + e.tag.length, as])
        const open = spliceEdits(source.slice(e.start, e.tagEnd), edits.map(([a, b, t]) => [a - e.start, b - e.start, t]))
        out += open + (item.children ? emit(item.children) : ((at += textUnits(source, e.node).length), source.slice(e.innerStart, e.innerEnd))) + (as ? `</${as}>` : source.slice(e.innerEnd, e.end))
      } else throw new EditError(`unknown item kind ${item.kind}`)
    }
    return out
  }
  return emit(items)
}

// One character as the source spells it: an entity, a line break or itself.
const UNIT = /&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[A-Za-z][A-Za-z0-9]*;?)|\r\n|[\s\S]/g
const normalizeNewlines = (text) => text.replace(/\r\n?/g, '\n')

// Where a node's text begins in the source (see leadOf).
function contentStart(source, node) {
  const at = node.sourceCodeLocation?.startTag?.endOffset
  return at == null ? 0 : at + leadOf(source, node.tagName, at).length
}

// The decoded text under a node, one entry per character as spelled in the source.
const CHAR = new RegExp(UNIT.source, 'gu')
function textUnits(source, node) {
  const out = []
  const from = contentStart(source, node)
  const stack = [node]
  while (stack.length) {
    const n = stack.pop()
    if (n.nodeName !== '#text') {
      const kids = childrenOf(n)
      for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
      continue
    }
    const loc = n.sourceCodeLocation
    const units = []
    for (const raw of (loc ? source.slice(Math.max(loc.startOffset, from), loc.endOffset) : '').match(CHAR) || []) {
      const text = raw[0] === '&' ? decodeHTML(raw) : normalizeNewlines(raw)
      // "&copyright" is &copy and letters; "&b" is no entity at all
      const [entity, after] = raw[0] === '&' ? splitEntity(raw, text) : [raw, '']
      const chars = [...text.slice(0, text.length - after.length)]
      chars.forEach((ch, i) => units.push({ text: ch, raw: i ? null : entity, tail: i ? 0 : chars.length - 1 }))
      for (const ch of after) units.push({ text: ch, raw: ch, tail: 0 })
    }
    if (units.map((u) => u.text).join('') === n.value) for (const u of units) out.push(u)
    else for (const ch of n.value) out.push({ text: ch, raw: escapeText(ch), tail: 0 })
  }
  return out
}

// The entity at the start of `raw`, and the letters after it that are not part of it.
function splitEntity(raw, text) {
  let same = 0
  while (same < raw.length - 1 && same < text.length - 1 && raw.at(-1 - same) === text.at(-1 - same)) same++
  return same ? [raw.slice(0, raw.length - same), raw.slice(raw.length - same)] : [raw, '']
}

// For each character of `stream`, the index of the original unit it is (or null).
// Common start and end first; a small middle is matched character by character.
const ALIGN_CELLS = 4_000_000
function alignUnits(units, stream) {
  const match = new Array(stream.length).fill(null)
  let a = 0
  while (a < units.length && a < stream.length && units[a].text === stream[a]) match[a] = a++
  let i = units.length
  let j = stream.length
  while (i > a && j > a && units[i - 1].text === stream[j - 1]) match[--j] = --i
  const n = i - a
  const m = j - a
  if (!n || !m || n * m > ALIGN_CELLS) return match
  const w = m + 1
  const lcs = new Uint32Array((n + 1) * w)
  for (let x = n - 1; x >= 0; x--) {
    for (let y = m - 1; y >= 0; y--) {
      lcs[x * w + y] = units[a + x].text === stream[a + y] ? lcs[(x + 1) * w + y + 1] + 1 : Math.max(lcs[(x + 1) * w + y], lcs[x * w + y + 1])
    }
  }
  for (let x = 0, y = 0; x < n && y < m; ) {
    if (units[a + x].text === stream[a + y]) match[a + y++] = a + x++
    else if (lcs[(x + 1) * w + y] >= lcs[x * w + y + 1]) x++
    else y++
  }
  return match
}

// The new text, keeping the original raw spelling (entities, nbsp form, line
// breaks) for the parts before and after the change.

export const respell = (raw, oldValue, newValue) =>
  respellWith(raw, oldValue, newValue, { decode: decodeHTML, escape: escapeText, safe: (text) => !/<[A-Za-z/!?]/.test(text) })

function respellWith(raw, oldValue, newValue, { decode, escape, safe }) {
  if (oldValue === newValue) return raw
  const units = raw.match(UNIT) || []
  const decoded = units.map((u) => (u[0] === '&' ? decode(u) : normalizeNewlines(u)))
  if (decoded.join('') !== oldValue) return escape(newValue)
  // common prefix and suffix, in whole units
  let p = 0
  let pc = 0
  while (p < units.length && newValue.startsWith(decoded[p], pc)) pc += decoded[p++].length
  let q = units.length
  let qc = 0
  while (q > p && pc + qc + decoded[q - 1].length <= newValue.length && newValue.endsWith(decoded[q - 1], newValue.length - qc)) qc += decoded[--q].length
  const prefix = units.slice(0, p).join('')
  const suffix = units.slice(q).join('')
  const valid = (text) => safe(text) && decode(normalizeNewlines(text)) === newValue
  const joined = prefix + escape(newValue.slice(pc, newValue.length - qc)) + suffix
  if (valid(joined)) return joined
  // Adjacent text can complete a tag opener or extend a semicolonless entity.
  // Keep the other side's spelling if only one splice boundary is unsafe.
  const keepStart = prefix + escape(newValue.slice(pc))
  if (valid(keepStart)) return keepStart
  const keepEnd = escape(newValue.slice(0, newValue.length - qc)) + suffix
  return valid(keepEnd) ? keepEnd : escape(newValue)
}

// A <span> an edit may create carries one of these only: turning bold or italic
// off where the page's own CSS turns it on (a heading), which no tag can say.
const NEW_STYLE = { 'font-weight': /^normal$/, 'font-style': /^normal$/ }

// The tags around a new element's content; nothing for tags an edit may not create.
function newTags(item) {
  const tag = String(item.tag || '').toLowerCase()
  if (!INLINE_OK.has(tag)) return ['', '']
  if (tag === 'br') return ['<br>', '']
  if (tag === 'span') {
    const css = Object.entries(item.style || {}).filter(([k, v]) => NEW_STYLE[k]?.test(v)).map(([k, v]) => `${k}: ${v}`)
    return css.length ? [`<span style="${css.join('; ')}">`, '</span>'] : ['', '']
  }
  const href = tag === 'a' && item.href && !SCRIPT_URL.test(urlValue(item.href)) ? ` href="${escapeAttr(item.href)}"` : ''
  return tag === 'a' && !href ? ['', ''] : [`<${tag}${href}>`, `</${tag}>`]
}

// ---------- positions ----------

export function lineStarts(source) {
  const starts = [0]
  for (const match of source.matchAll(/\r\n?|\n/g)) starts.push(match.index + match[0].length)
  return starts
}

export function lineOf(starts, offset) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

export function lineRange(starts, entry) {
  const a = lineOf(starts, entry.start)
  const b = lineOf(starts, Math.max(entry.start, entry.end - 1))
  return a === b ? `${a}` : `${a}-${b}`
}

// The innermost visible element whose source covers [from, to) (lines are 1-based).
export function elementAtRange(index, from, to = from) {
  let best = null
  for (const e of index.list) {
    if (e.start <= from && e.end >= to && !RAW_TEXT.has(e.tag) && !['html', 'head', 'meta', 'link'].includes(e.tag)) {
      if (!best || e.end - e.start <= best.end - best.start) best = e
    }
  }
  return best
}

export function elementAtLines(source, index, a, b = a) {
  const starts = lineStarts(source)
  const from = starts[a - 1] ?? source.length
  const to = (starts[b] ?? source.length + 1) - 1
  // first element starting inside the range, else the innermost covering it
  const inside = index.list.find((e) => e.start >= from && e.start < to && !['html', 'head', 'body'].includes(e.tag))
  return inside ?? elementAtRange(index, from, Math.max(from, to))
}

// The nearest heading before an element, as plain text, for quote context.
export function headingBefore(index, entry) {
  let found = null
  for (const e of index.list) {
    if (e.start > entry.start) break
    if (/^h[1-6]$/.test(e.tag)) found = e
  }
  return found ? textOf(found.node).replace(/\s+/g, ' ').trim().slice(0, 120) : undefined
}

export function textOf(node) {
  let out = ''
  const stack = [node]
  while (stack.length) {
    const n = stack.pop()
    if (n.nodeName === '#text') {
      out += n.value
      continue
    }
    const kids = childrenOf(n)
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i])
  }
  return out
}
