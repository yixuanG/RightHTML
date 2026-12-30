// Formatting and block properties in the core: what the source becomes, byte by byte.
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  applyEdit,
  describeBlock,
  editBlock,
  editElement,
  EditError,
  indexElements,
  instrumentedStartTag,
  instrumentRange,
  invertShifts,
  setStyle,
  shiftLoc,
  styleDeclarations,
} from '../html-core/index.mjs'
import { readRuntime } from '../preview-runtime/bundle.mjs'
import { wordsOf } from '../web/src/block-edits.js'

const text = (value) => ({ kind: 'text', value })
const el = (loc, children, more) => ({ kind: 'el', loc, ...(children ? { children } : {}), ...more })
const copy = (loc, children, more) => ({ kind: 'copy', loc, children, ...more })
const strong = (...children) => ({ kind: 'new', tag: 'strong', children })
const edit = (src, items, loc = 0) => applyEdit(src, { type: 'content', loc, items })

test('a new mark around plain text keeps every other byte', () => {
  const src = '<p class=a>Caf&eacute;&nbsp;au&nbsp;lait</p>'
  assert.equal(edit(src, [text('Caf\u00e9\u00a0'), strong(text('au')), text('\u00a0lait')]), '<p class=a>Caf&eacute;&nbsp;<strong>au</strong>&nbsp;lait</p>')
})

test('a mark can wrap original elements, which stay byte for byte', () => {
  const src = '<p>one &mdash; <a  href="/x?a=1&amp;b" CLASS=k>two &lt; three</a> four</p>'
  const a = src.indexOf('<a')
  assert.equal(
    edit(src, [text('one '), strong(text('\u2014 '), el(a), text(' fo')), text('ur')]),
    '<p>one <strong>&mdash; <a  href="/x?a=1&amp;b" CLASS=k>two &lt; three</a> fo</strong>ur</p>',
  )
})

test('splitting an original mark repeats its start tag without the id', () => {
  const src = '<p>a <b id="q" class=\'k\'>beta &amp; gamma</b> z</p>'
  const b = src.indexOf('<b')
  assert.equal(
    edit(src, [text('a '), el(b, [text('be')]), text('ta & g'), copy(b, [text('amma')]), text(' z')]),
    `<p>a <b id="q" class='k'>be</b>ta &amp; g<b class='k'>amma</b> z</p>`,
  )
})

test('a mark taken off an element with a class leaves a span with that class', () => {
  const src = '<p><STRONG class=k id=i>word</STRONG> x</p>'
  assert.equal(edit(src, [el(3, null, { tag: 'span' }), text(' x')]), '<p><span class=k id=i>word</span> x</p>')
})

test('text typed next to formatting is escaped, the rest keeps its spelling', () => {
  const src = '<p>a&copy;b &#8212; c&hellip;</p>'
  assert.equal(
    edit(src, [text('a\u00a9'), strong(text('b <i>new</i> \u2014')), text(' c\u2026')]).replace(/&lt;(?=[a-z/])/g, '<'),
    '<p>a&copy;<strong>b <i>new</i> &#8212;</strong> c&hellip;</p>',
  )
  // a span only says "not bold" or "not italic"; other styles and tags are dropped
  assert.equal(edit('<h1>ab</h1>', [{ kind: 'new', tag: 'span', style: { 'font-weight': 'normal', color: 'red' }, children: [text('a')] }, text('b')]), '<h1><span style="font-weight: normal">a</span>b</h1>')
  assert.equal(edit('<p>ab</p>', [{ kind: 'new', tag: 'font', children: [text('a')] }, { kind: 'new', tag: 'span', children: [text('b')] }]), '<p>ab</p>')
})

test('a line break in the middle keeps the spelling on both sides', () => {
  assert.equal(edit('<p>one &mdash; two &hellip; three</p>', [text('one \u2014 '), { kind: 'new', tag: 'br' }, text('two \u2026 three')]), '<p>one &mdash; <br>two &hellip; three</p>')
})

test('a link can point elsewhere; script URLs are refused', () => {
  const src = '<p><a class=x href=/old>go</a></p>'
  assert.equal(edit(src, [el(3, null, { attrs: { href: 'https://e.x/?a=1&b=2' } })]), '<p><a class=x href="https://e.x/?a=1&amp;b=2">go</a></p>')
  assert.equal(edit(src, [el(3, null, { attrs: { href: ' java\nscript:x()' } })]), src)
  assert.equal(edit(src, [{ kind: 'new', tag: 'a', href: 'data:text/html,x', children: [el(3)] }]), src)
})

test('rebuilt content takes only inline elements of the edited element', () => {
  const src = '<div><p>one</p><p>two <em>x</em></p></div><p><b>other</b></p>'
  const p2 = src.indexOf('<p>two')
  assert.throws(() => edit(src, [strong(el(src.indexOf('<b>')))], p2), EditError)
  assert.throws(() => edit(src, [strong(el(p2))], p2), EditError)
  assert.equal(edit(src, [strong(text('two '), el(src.indexOf('<em')))], p2), src.replace('two <em>x</em>', '<strong>two <em>x</em></strong>'))
})

test('style declarations survive strings, comments and parentheses', () => {
  const css = `/* a:b; */ color : red ; background: url("a;b.png") ; --X: {a;b}; content:";";width:calc((1px + 2px)*2)`
  assert.deepEqual(styleDeclarations(css).map((d) => d.name).filter((n) => /color|background|content|width/.test(n)), ['color', 'background', 'content', 'width'])
  assert.equal(setStyle(css, 'color', '#123456'), css.replace('color : red', 'color: #123456'))
  assert.equal(setStyle(css, 'color', null), css.replace('color : red ; ', ''))
})

test('setStyle adds, replaces the declaration in effect, and removes', () => {
  assert.equal(setStyle('', 'text-align', 'center'), 'text-align: center')
  assert.equal(setStyle('margin:0', 'text-align', 'center'), 'margin:0; text-align: center')
  assert.equal(setStyle('margin:0;', 'text-align', 'center'), 'margin:0; text-align: center')
  assert.equal(setStyle('color:red!important;color:blue', 'color', 'green'), 'color: green !important')
  assert.equal(setStyle('color:red;color:blue', 'color', 'green'), 'color: green')
  assert.equal(setStyle('a:1; color:red', 'color', null), 'a:1')
  assert.equal(setStyle('color:red', 'color', null), '')
})

const DOC = `<!doctype html>
<section class=hero><p class="lead" style='color:red; font-family:"A"'>Hi <b>there</b></p><ul start=3><li>one</li></ul></section>
<p>after</p>
`
const at = (needle) => DOC.indexOf(needle)

test('editBlock changes the tag and keeps attributes, content and everything around', () => {
  const r = editBlock(DOC, { loc: at('<p class'), changes: { tag: 'h2' } })
  assert.equal(r.source, DOC.replace('<p class="lead"', '<h2 class="lead"').replace('</b></p>', '</b></h2>'))
  assert.equal(r.tag, 'h2')
  // every later location follows
  for (const needle of ['<b>', '<ul', '<li>', '<p>after']) assert.equal(shiftLoc(at(needle), r.shifts), r.source.indexOf(needle), needle)
  const back = invertShifts(r.shifts)
  for (const needle of ['<b>', '<ul', '<li>', '<p>after']) assert.equal(shiftLoc(r.source.indexOf(needle), back), at(needle), needle)
})

test('editBlock merges style into the attribute with its own quotes', () => {
  const r = editBlock(DOC, { loc: at('<p class'), changes: { style: { 'text-align': 'center', color: null } } })
  assert.equal(r.source, DOC.replace(`style='color:red; font-family:"A"'`, `style='font-family:"A"; text-align: center'`))
  assert.deepEqual(r.names, ['style'])
  const gone = editBlock('<p style="color:red">x</p>', { loc: 0, changes: { style: { color: null } } })
  assert.equal(gone.source, '<p>x</p>')
  assert.equal(editBlock('<p>x</p>', { loc: 0, changes: { style: { color: null } } }).source, '<p>x</p>')
})

test('editBlock writes several attributes at once, and tag and attributes together', () => {
  const r = editBlock('<p>x</p><p>y</p>', { loc: 0, changes: { tag: 'h1', attrs: { class: 'a "b"', id: 'i' }, style: { 'text-align': 'right' } } })
  assert.equal(r.source, '<h1 class="a &quot;b&quot;" id="i" style="text-align: right">x</h1><p>y</p>')
  assert.equal(shiftLoc(8, r.shifts), r.source.indexOf('<p>y'))
  assert.equal(editBlock('<img src=a.png />', { loc: 0, changes: { attrs: { alt: 'A & B', src: 'b.png' } } }).source, '<img src="b.png" alt="A &amp; B"/>')
})

test('a list changes kind; items, tables and complex quotes do not change tag', () => {
  const r = editBlock(DOC, { loc: at('<ul'), changes: { tag: 'ol' } })
  assert.equal(r.source, DOC.replace('<ul start=3>', '<ol start=3>').replace('</ul>', '</ol>'))
  const index = indexElements(DOC)
  assert.deepEqual(describeBlock(index.byLoc.get(at('<li>')), index).list, { loc: at('<ul'), tag: 'ul', numbered: true })
  assert.deepEqual(describeBlock(index.byLoc.get(at('<li>')), index).turnInto, [])
  assert.throws(() => editBlock(DOC, { loc: at('<li>'), changes: { tag: 'p' } }), EditError)
  assert.throws(() => editBlock(DOC, { loc: at('<p class'), changes: { tag: 'ul' } }), EditError)
  assert.throws(() => editBlock('<blockquote><p>a</p></blockquote>', { loc: 0, changes: { tag: 'p' } }), EditError)
  assert.equal(editBlock('<blockquote>a</blockquote>', { loc: 0, changes: { tag: 'p' } }).source, '<p>a</p>')
})

test('a tag that would make the parser rearrange the page is refused', () => {
  assert.throws(() => editBlock('<h2><p>x</p></h2>', { loc: 4, changes: { tag: 'h1' } }), EditError)
})

test('editBlock refuses scripts, URLs in values and attributes outside the list', () => {
  const src = '<p>x</p><a href=/>y</a><img src=a.png>'
  const a = src.indexOf('<a')
  const img = src.indexOf('<img')
  for (const [loc, changes] of [
    [0, { attrs: { onclick: 'x()' } }],
    [0, { attrs: { style: 'color:red' } }],
    [0, { attrs: { href: '/' } }],
    [a, { attrs: { href: 'javascript:x()' } }],
    [a, { attrs: { href: '\u0001java\tscript:x()' } }],
    [img, { attrs: { src: 'data:text/html,<script>' } }],
    [0, { style: { color: 'red;position:fixed' } }],
    [0, { style: { 'background-color': 'url(//e.x)' } }],
    [0, { style: { position: 'fixed' } }],
    [0, { tag: 'script' }],
  ]) assert.throws(() => editBlock(src, { loc, changes }), EditError, JSON.stringify(changes))
  assert.match(editBlock(src, { loc: img, changes: { attrs: { src: 'data:image/png;base64,AA' } } }).source, /src="data:image/)
  assert.throws(() => editBlock('<svg><text>x</text></svg>', { loc: 5, changes: { attrs: { class: 'a' } } }), EditError)
})

test('describeBlock reports the source, not the page', () => {
  const index = indexElements(DOC)
  const d = describeBlock(index.byLoc.get(at('<p class')), index)
  assert.equal(d.attrs.class, 'lead')
  assert.equal(d.attrs.id, null)
  assert.equal(d.style.color, 'red')
  assert.equal(d.style['font-size'], null)
  assert.ok(d.turnInto.includes('h2') && d.text)
  assert.equal(describeBlock(index.byLoc.get(at('<section')), index).turnInto.length, 0)
})

test('the start tag for the page carries its location and rebased URLs', () => {
  const src = '<p>x</p><a href=/y>z</a>'
  assert.equal(instrumentedStartTag(src, 8, undefined, { root: '/cap/f/site' }), '<a href=/cap/f/site/y data-rh-loc="8">')
})

test('odd spellings stay: a bare &, entities without a semicolon, characters beyond the BMP', () => {
  const src = '<p>a&b &amp; &copyright &#x1F600; 😀 x</p>'
  const value = 'a&b & \u00a9right 😀 😀 x'
  assert.equal(edit(src, [strong(text('a&b ')), text(value.slice(4))]), '<p><strong>a&b </strong>&amp; &copyright &#x1F600; 😀 x</p>')
  assert.equal(edit(src, [text('a&'), strong(text('b & \u00a9')), text('right 😀 😀 x')]), '<p>a&<strong>b &amp; &copy</strong>right &#x1F600; 😀 x</p>')
})

test('text moved into an element that was there keeps its spelling', () => {
  const src = '<p><code>a </code>&copy;<i>b&hellip;</i></p>'
  assert.equal(edit(src, [el(3, [text('a \u00a9')]), el(src.indexOf('<i>'))]), '<p><code>a &copy;</code><i>b&hellip;</i></p>')
})

test('the runtime files make one valid script', async () => {
  const code = await readRuntime()
  assert.doesNotThrow(() => new Function(code))
  for (const name of ['createMarks', 'createFormatUi', '__rhRuntime']) assert.match(code, new RegExp(name))
})

test('a custom property with a block in it is one declaration', () => {
  const src = '<p style="--settings: { x: 1; color: red; y: [a;b] }">a</p>'
  assert.equal(editBlock(src, { loc: 0, changes: { style: { color: 'blue' } } }).source, '<p style="--settings: { x: 1; color: red; y: [a;b] }; color: blue">a</p>')
})

test('a style change keeps the spelling of the other declarations', () => {
  const src = `<p style="font-family: &#39;A&#39;, &apos;B&apos;; color:red; content: &quot;x&quot;; background-color: red">a</p>`
  assert.equal(
    editBlock(src, { loc: 0, changes: { style: { color: 'blue', 'background-color': null } } }).source,
    `<p style="font-family: &#39;A&#39;, &apos;B&apos;; color: blue; content: &quot;x&quot;">a</p>`,
  )
  assert.equal(editBlock(`<p title='a &amp; b'>a</p>`, { loc: 0, changes: { attrs: { title: `a & b's` } } }).source, `<p title='a &amp; b&#39;s'>a</p>`)
})

test('an attribute written twice goes as a whole', () => {
  assert.equal(editBlock('<p CLASS=first id=a class="second" >hey</p>', { loc: 0, changes: { attrs: { class: null } } }).source, '<p id=a >hey</p>')
})

test('entities of several characters keep their spelling around a new mark', () => {
  assert.equal(edit('<p>A &NotEqualTilde; B</p>', [strong(text('A')), text(' \u2242\u0338 B')]), '<p><strong>A</strong> &NotEqualTilde; B</p>')
})

test('a very long paragraph can be formatted', () => {
  const long = 'x'.repeat(150_000)
  assert.equal(edit(`<p>${long}</p>`, [strong(text('x')), text(long.slice(1))]), `<p><strong>x</strong>${long.slice(1)}</p>`)
})

const LIST = `<main>
  <section id="a" class="card"><h2 id="t">One</h2><p>text</p></section>
  <section class="card">
    <h2>Two</h2>
  </section>
  <p>Hello <a id="l" href="#t">link</a> and <img src=x> more</p><p>last</p>
</main>
`
const act = (src, needle, action) => editElement(src, { loc: src.indexOf(needle), action })

test('a line break after <pre>, which the parser drops, stays, and is added where it is needed', () => {
  // typing changes the one place, and keeps every spelling around it
  assert.equal(edit('<pre>\n\nfirst &lt;b&gt; &#169;</pre>', [text('\nfirst <b> \u00a9Z')]), '<pre>\n\nfirst &lt;b&gt; &#169;Z</pre>')
  assert.equal(edit('<pre>\n  in &gt; out\n</pre>', [text('  in > Out\n')]), '<pre>\n  in &gt; Out\n</pre>')
  assert.equal(edit('<pre>\r\nab</pre>', [text('abc')]), '<pre>\r\nabc</pre>')
  assert.equal(edit('<pre>\n\n&gt; a</pre>', [text('\n> '), strong(text('a'))]), '<pre>\n\n&gt; <strong>a</strong></pre>')
  // content that now begins with a line break
  assert.equal(edit('<pre>ab</pre>', [text('\nab')]), '<pre>\n\nab</pre>')
  assert.equal(edit('<pre>\nab</pre>', [text('\nab')]), '<pre>\n\nab</pre>')
  // an entity first: the parser gives such text the wrong start
  const tags = '<pre>\n&lt;div&gt; x\n</pre>'
  assert.equal(describeBlock(indexElements(tags).byLoc.get(0), indexElements(tags)).text, true)
  assert.equal(edit(tags, [text('<div> xy\n')]), '<pre>\n&lt;div&gt; xy\n</pre>')
  assert.equal(edit('<pre>\nline</pre>', [text('<div> & line')]), '<pre>\n&lt;div> & line</pre>')
  assert.equal(edit('<pre>line</pre>', [text('\u00a0&x line')]), '<pre>&nbsp;&amp;x line</pre>')
  // an old Mac line break and a new one after it would be one
  assert.equal(edit('<pre>\rab</pre>', [text('\nab')]), '<pre>\r\rab</pre>')
  // put into the page as innerHTML, that line break would show
  const src = '<pre>\n\nab</pre>'
  assert.equal(instrumentRange(src, 5, src.length - 6), '\nab')
})

test('content that would not stay where it is put is refused', () => {
  const link = (...children) => ({ kind: 'new', tag: 'a', href: 'https://x.y/', children })
  const card = '<a href=/one><p>Card text</p></a><p>z</p>'
  assert.throws(() => edit(card, [link(text('Card')), text(' text')], 13), EditError)
  assert.throws(() => edit('<a href=/one>Read on</a>', [link(text('Read')), text(' on')]), EditError)
  assert.equal(edit('<p>Read on</p>', [link(text('Read')), text(' on')]), '<p><a href="https://x.y/">Read</a> on</p>')
})

test('a table does not take along what the parser shows outside of it', () => {
  const odd = '<div><p>a</p>\n<table>stray<tr><td>x</td></tr></table>\n<p>b</p></div>'
  const at = odd.indexOf('<table')
  for (const action of ['remove', 'copy', 'up', 'down']) assert.throws(() => editElement(odd, { loc: at, action }), EditError, action)
  assert.throws(() => editElement(odd, { loc: odd.indexOf('<p>b'), action: 'up' }), EditError)
  const fine = odd.replace('stray', '\n ')
  assert.equal(editElement(fine, { loc: at, action: 'remove' }).source, '<div><p>a</p>\n<p>b</p></div>')
  assert.equal(editElement(odd, { loc: odd.indexOf('<p>a'), action: 'remove' }).source.includes('stray'), true)
})

test('a script does not move from the page into its head', () => {
  const bare = '<!doctype html><meta charset=utf-8><canvas id=c></canvas><script src=a.js></script>'
  assert.throws(() => editElement(bare, { loc: bare.indexOf('<canvas'), action: 'remove' }), EditError)
  const whole = bare.replace('<canvas', '<body><canvas')
  assert.equal(editElement(whole, { loc: whole.indexOf('<canvas'), action: 'remove' }).source, '<!doctype html><meta charset=utf-8><body><script src=a.js></script>')
  // a comment that ends up before <body> is still a comment
  const noted = '<!doctype html><h1>T</h1><!-- intro -->\n<p>x</p>'
  assert.equal(editElement(noted, { loc: 15, action: 'remove' }).source, '<!doctype html><!-- intro -->\n<p>x</p>')
  const row = '<table><tr><td>x</td></tr></table>'
  assert.equal(editElement(row, { loc: 7, action: 'remove' }).source, '<table></table>')
})

test('the words of an edit that was not written, for the clipboard', () => {
  const src = '<p>One <b>two</b> three<br>four</p>'
  const index = indexElements(src)
  const [b, br] = [src.indexOf('<b>'), src.indexOf('<br>')]
  assert.equal(wordsOf([text('One '), el(b), strong(text(' and')), text(' three'), el(br), text('four'), { kind: 'new', tag: 'br', children: [] }, text('five')], index), 'One two and three\nfour\nfive')
  assert.equal(wordsOf([null, 5, { kind: 'el', loc: 'x' }], index), '')
  assert.equal(wordsOf(undefined, index), '')
})

test('removing an element takes its lines, and nothing else', () => {
  assert.equal(act(LIST, '<section class', 'remove').source, LIST.replace(/  <section class="card">[^]*?<\/section>\n/, ''))
  assert.equal(act(LIST, '<p>last', 'remove').source, LIST.replace('<p>last</p>', ''))
  assert.equal(act(LIST, '<img', 'remove').source, LIST.replace('<img src=x>', ''))
  const crlf = LIST.replaceAll('\n', '\r\n')
  assert.equal(act(crlf, '<section class', 'remove').source, crlf.replace(/  <section class="card">[^]*?<\/section>\r\n/, ''))
})

test('a copy goes on the next line and leaves the ids behind', () => {
  const r = act(LIST, '<section id', 'copy')
  const line = '  <section id="a" class="card"><h2 id="t">One</h2><p>text</p></section>\n'
  assert.equal(r.source, LIST.replace(line, line + '  <section class="card"><h2>One</h2><p>text</p></section>\n'))
  assert.equal(r.source.slice(r.at, r.at + 21), '<section class="card"')
  assert.equal(act(LIST, '<p>last', 'copy').source, LIST.replace('<p>last</p>', '<p>last</p><p>last</p>'))
})

test('moving swaps two neighbors and keeps the space between them', () => {
  const down = act(LIST, '<section id', 'down')
  assert.equal(down.source.slice(down.at, down.at + 15), '<section id="a"')
  assert.equal(editElement(down.source, { loc: down.at, action: 'up' }).source, LIST)
  assert.throws(() => act(LIST, '<section id', 'up'), EditError)
})

test('what can be done to an element is said beforehand', () => {
  const src = '<body><table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table><form><input></form><ul><li>one</li><li>two</li></ul>text<b>x</b> y <p>p</p></body>'
  const index = indexElements(src)
  const ops = (needle) => describeBlock(index.byLoc.get(src.indexOf(needle)), index).ops
  assert.deepEqual(ops('<td>'), { remove: false, copy: false, up: false, down: false, one: true })
  assert.deepEqual(ops('<tr>'), { remove: true, copy: true, up: false, down: true, one: false })
  assert.equal(ops('<form>').copy, false)
  assert.equal(ops('<ul>').one, false)
  assert.equal(ops('<li>one').one, true)
  assert.equal(ops('<p>').up, false, 'text is in between')
  assert.equal(ops('<body>').remove, false)
})

test('an unclosed element that others lean on stays', () => {
  const src = '<ul><li>one<li>two<li>three</ul>'
  assert.equal(act(src, '<li>two', 'remove').source, '<ul><li>one<li>three</ul>')
  assert.equal(act(src, '<li>two', 'up').source, '<ul><li>two<li>one<li>three</ul>')
  assert.equal(act(src, '<li>two', 'copy').source, '<ul><li>one<li>two<li>two<li>three</ul>')
})
