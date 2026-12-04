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
        parent: parent?.loc ?? null,
        depth,
      }
      byLoc.set(entry.loc, entry)
      list.push(entry)
    }
    if (node.tagName === 'template' && node.content) continue
    const kids = node.childNodes || []
    for (let i = kids.length - 1; i >= 0; i--) if (kids[i].tagName) stack.push([kids[i], entry, depth + 1])
  }
  return { doc, byLoc, list, copies }
}

// True when the element's children sit in the source exactly as the parser
// placed them: in order and covering the whole content range. The parser moves
// nodes in a few places (text after </body>, foster-parented table content,
// implied wrappers); such elements are quoted, never rewritten from items.
export function isContiguous(entry) {
  if (entry.innerEnd == null) return false
  let at = entry.innerStart
  for (const n of childrenOf(entry.node)) {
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
export function applyEdit(source, op, index = indexElements(source)) {
  const e = need(index, op.loc, op.tag)
  if (op.type === 'inner' || op.type === 'content') {
    if (e.innerEnd == null || VOID.has(e.tag)) throw new EditError(`<${e.tag}> at ${e.loc} has no closed content`)
    if (op.type === 'content' && !isContiguous(e)) throw new EditError(`<${e.tag}> at ${e.loc} was rearranged by the parser; edit its source instead`)
    const html = op.type === 'inner' ? op.html : serializeItems(source, index, e, op.items)
    return source.slice(0, e.innerStart) + html + source.slice(e.innerEnd)
  }
  if (op.type === 'attr') {
    if (!/^[A-Za-z_:][-A-Za-z0-9_:.]*$/.test(op.name) || op.name.toLowerCase() === LOC_ATTR) throw new EditError('bad attribute name')
    if (/^on/i.test(op.name)) throw new EditError('event handler attributes are not editable here')
    const name = op.name.toLowerCase()
    const at = e.node.sourceCodeLocation.startTag.attrs?.[name]
    if (op.value == null) {
      if (!at) return source
      // take the whitespace before the attribute with it
      let s = at.startOffset
      while (s > 0 && /[ \t\n\f\r]/.test(source[s - 1])) s--
      return source.slice(0, s) + source.slice(at.endOffset)
    }
    const text = `${op.name}="${escapeAttr(op.value)}"`
    if (at) return source.slice(0, at.startOffset) + text + source.slice(at.endOffset)
    const point = attrInsertPoint(source, e.node)
    const pad = attrPadding(source, point)
    return source.slice(0, point) + pad + text + source.slice(point)
  }
  throw new EditError(`unknown edit type ${op.type}`)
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
  let out = ''
  for (const item of items) {
    if (item.kind === 'el') {
      const pos = anchorPos.get(item.loc)
      if (pos == null) throw new EditError(`element ${item.loc} is not a child of ${parentEntry.loc}`)
      const child = index.byLoc.get(item.loc)
      if (item.children) {
        if (!isContiguous(child)) throw new EditError(`<${child.tag}> at ${child.loc} was rearranged by the parser`)
        out += source.slice(child.start, child.innerStart) + serializeItems(source, index, child, item.children) + source.slice(child.innerEnd, child.end)
      } else {
        out += source.slice(child.start, child.end)
      }
      cursor = pos + 1
      texts = segmentTexts(cursor)
      textSeen = 0
    } else if (item.kind === 'text') {
      const orig = texts[textSeen++]
      if (orig) {
        out += respell(source.slice(orig.sourceCodeLocation.startOffset, orig.sourceCodeLocation.endOffset), orig.value, item.value)
      } else {
        out += escapeText(item.value)
      }
    } else if (item.kind === 'new') {
      out += serializeNew(item)
    } else {
      throw new EditError(`unknown item kind ${item.kind}`)
    }
  }
  return out
}

// The new text, keeping the original raw spelling (entities, nbsp form, line
// breaks) for the parts before and after the change.
const UNIT = /&(?:#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[A-Za-z][A-Za-z0-9]*;?)|\r\n|[\s\S]/g
const normalizeNewlines = (text) => text.replace(/\r\n?/g, '\n')

export function respell(raw, oldValue, newValue) {
  if (oldValue === newValue) return raw
  const units = raw.match(UNIT) || []
  const decoded = units.map((u) => (u[0] === '&' ? decodeHTML(u) : normalizeNewlines(u)))
  if (decoded.join('') !== oldValue) return escapeText(newValue)
  // common prefix and suffix, in whole units
  let p = 0
  let pc = 0
  while (p < units.length && newValue.startsWith(decoded[p], pc)) pc += decoded[p++].length
  let q = units.length
  let qc = 0
  while (q > p && pc + qc + decoded[q - 1].length <= newValue.length && newValue.endsWith(decoded[q - 1], newValue.length - qc)) qc += decoded[--q].length
  const prefix = units.slice(0, p).join('')
  const suffix = units.slice(q).join('')
  const valid = (text) => !/<[A-Za-z/!?]/.test(text) && decodeHTML(normalizeNewlines(text)) === newValue
  const joined = prefix + escapeText(newValue.slice(pc, newValue.length - qc)) + suffix
  if (valid(joined)) return joined
  // Adjacent text can complete a tag opener or extend a semicolonless entity.
  // Keep the other side's spelling if only one splice boundary is unsafe.
  const keepStart = prefix + escapeText(newValue.slice(pc))
  if (valid(keepStart)) return keepStart
  const keepEnd = escapeText(newValue.slice(0, newValue.length - qc)) + suffix
  return valid(keepEnd) ? keepEnd : escapeText(newValue)
}

function serializeNew(item) {
  if (item.kind === 'text') return escapeText(item.value)
  if (item.kind !== 'new') throw new EditError('an original element cannot be nested in a new one')
  const tag = String(item.tag || '').toLowerCase()
  const inner = (item.children || []).map(serializeNew).join('')
  if (!INLINE_OK.has(tag)) return inner
  if (tag === 'br') return '<br>'
  const href = tag === 'a' && item.href && !/^\s*javascript:/i.test(item.href) ? ` href="${escapeAttr(item.href)}"` : ''
  return `<${tag}${href}>${inner}</${tag}>`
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
