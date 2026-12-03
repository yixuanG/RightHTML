import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyEdit,
  EditError,
  elementAtLines,
  escapeText,
  headingBefore,
  indexElements,
  instrument,
  isContiguous,
  lineRange,
  lineStarts,
} from '../html-core/index.mjs'

const locOf = (src, needle) => src.indexOf(needle)

test('instrument tags every written element and injects after <head>', () => {
  const src = '<!doctype html><html><head><title>T</title></head><body><p class=a>x</p><img src=a.png></body></html>'
  const out = instrument(src, { inject: '<script src="/rt.js"></script>' })
  assert.match(out, /<head data-rh-loc="\d+"><script src="\/rt.js"><\/script>/)
  assert.match(out, new RegExp(`<p class=a data-rh-loc="${locOf(src, '<p')}">`))
  assert.match(out, new RegExp(`<img src=a.png data-rh-loc="${locOf(src, '<img')}">`))
  assert.doesNotMatch(out, /<title data-rh-loc/)
})

test('a self-closing slash is kept, a slash inside an unquoted value is not split', () => {
  const src = '<svg><path d="M0"/><circle r=1 /></svg><a href=/x/>y</a>'
  const out = instrument(src)
  assert.match(out, /<path d="M0" data-rh-loc="\d+"\/>/)
  assert.match(out, /<circle r=1 data-rh-loc="\d+"\/>/)
  assert.match(out, /<a href=\/x\/ data-rh-loc="\d+">/)
})

test('a content edit keeps original spellings of unchanged text and child elements', () => {
  const src = '<p>A&nbsp;&amp; B <b class="k">bold</b> tail &gt; end</p>'
  const ix = indexElements(src)
  const p = ix.list.find((e) => e.tag === 'p')
  const b = ix.list.find((e) => e.tag === 'b')
  const same = applyEdit(src, { type: 'content', loc: p.loc, items: [
    { kind: 'text', value: 'A & B ' },
    { kind: 'el', loc: b.loc },
    { kind: 'text', value: ' tail > end' },
  ] }, ix)
  assert.equal(same, src)

  const edited = applyEdit(src, { type: 'content', loc: p.loc, items: [
    { kind: 'text', value: 'A & B ' },
    { kind: 'el', loc: b.loc },
    { kind: 'text', value: ' new <tail> & more' },
    { kind: 'new', tag: 'strong', children: [{ kind: 'text', value: 'S' }] },
    { kind: 'new', tag: 'div', children: [{ kind: 'text', value: 'unwrapped' }] },
  ] }, ix)
  assert.equal(edited, '<p>A&nbsp;&amp; B <b class="k">bold</b> new &lt;tail> & more<strong>S</strong>unwrapped</p>')
})

test('new links drop javascript: hrefs', () => {
  const src = '<p>x</p>'
  const ix = indexElements(src)
  const out = applyEdit(src, { type: 'content', loc: 0, items: [
    { kind: 'new', tag: 'a', href: 'javascript:alert(1)', children: [{ kind: 'text', value: 'x' }] },
    { kind: 'new', tag: 'a', href: 'https://e.x/?a="1"', children: [{ kind: 'text', value: 'y' }] },
  ] }, ix)
  assert.equal(out, '<p><a>x</a><a href="https://e.x/?a=&quot;1&quot;">y</a></p>')
})

test('attribute edits replace, insert and remove inside the start tag only', () => {
  const src = '<div id=a class="x y">t</div><br/>'
  const ix = indexElements(src)
  assert.equal(applyEdit(src, { type: 'attr', loc: 0, name: 'class', value: 'z' }, ix), '<div id=a class="z">t</div><br/>')
  assert.equal(applyEdit(src, { type: 'attr', loc: 0, name: 'class', value: null }, ix), '<div id=a>t</div><br/>')
  assert.equal(applyEdit(src, { type: 'attr', loc: 0, name: 'title', value: 'a&"' }, ix), '<div id=a class="x y" title="a&amp;&quot;">t</div><br/>')
  const br = locOf(src, '<br')
  assert.equal(applyEdit(src, { type: 'attr', loc: br, name: 'class', value: 'k' }, ix), '<div id=a class="x y">t</div><br class="k"/>')
  assert.throws(() => applyEdit(src, { type: 'attr', loc: 0, name: 'onclick', value: 'x()' }, ix), EditError)
  assert.throws(() => applyEdit(src, { type: 'attr', loc: 0, name: 'data-rh-loc', value: '1' }, ix), EditError)
})

test('edits refuse stale locations and rearranged content', () => {
  const src = '<table><tr><td>a</td></tr>stray</table>'
  const ix = indexElements(src)
  assert.throws(() => applyEdit(src, { type: 'inner', loc: 3, html: 'x' }, ix), /no element starts/)
  assert.throws(() => applyEdit(src, { type: 'inner', loc: 0, tag: 'div', html: 'x' }, ix), /expected <div>/)
  const table = ix.list.find((e) => e.tag === 'table')
  assert.equal(isContiguous(table), false)
  assert.throws(() => applyEdit(src, { type: 'content', loc: table.loc, items: [] }, ix), /rearranged/)
})

test('line helpers find elements and headings', () => {
  const src = '<body>\n<h2>Intro  part</h2>\n<section>\n  <p>one</p>\n</section>\n</body>'
  const ix = indexElements(src)
  const starts = lineStarts(src)
  const p = elementAtLines(src, ix, 4)
  assert.equal(p.tag, 'p')
  assert.equal(lineRange(starts, ix.list.find((e) => e.tag === 'section')), '3-5')
  assert.equal(headingBefore(ix, p), 'Intro part')
})

test('escapeText only escapes what would change parsing', () => {
  assert.equal(escapeText('a & b &amp; <c> < 1 > 0'), 'a & b &amp;amp; &lt;c> < 1 > 0')
})
