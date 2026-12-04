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
  parseSource,
  respell,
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

test('a BOM keeps its position and does not hide the doctype from the source index', () => {
  const src = '\uFEFF<!doctype html><html><head></head><body><p>Text</p></body></html>'
  const out = instrument(src, { inject: '<script src="/rt.js"></script>' })
  assert.equal(parseSource(src).mode, 'no-quirks')
  assert.ok(out.startsWith('\uFEFF<!doctype html>'))
  assert.match(out, new RegExp(`<p data-rh-loc="${src.indexOf('<p>')}">`))
})

test('instrumentation does not attach its attribute to an unquoted value ending in NBSP', () => {
  const src = '<div title=abc\u00a0>Text</div>'
  const { node } = indexElements(instrument(src)).list[0]
  assert.deepEqual(node.attrs, [{ name: 'title', value: 'abc\u00a0' }, { name: 'data-rh-loc', value: '0' }])
})

test('an existing location attribute is replaced in the preview and kept in the source', () => {
  const src = '<p>First</p><p data-rh-loc="0">Second</p>'
  const out = instrument(src)
  assert.equal(out, `<p data-rh-loc="0">First</p><p data-rh-loc="${src.indexOf('<p data')}">Second</p>`)
})

test('a text edit preserves CRLF and entity spelling in the unchanged prefix', () => {
  assert.equal(respell('one\r\n&copy; two', 'one\n© two', 'one\n© new'), 'one\r\n&copy; new')
})

test('a newly typed digit cannot extend an existing semicolonless entity', () => {
  const src = '<p>&#65</p>'
  const edited = applyEdit(src, { type: 'content', loc: 0, items: [{ kind: 'text', value: 'A6' }] })
  assert.equal(indexElements(edited).list[0].node.childNodes[0].value, 'A6')
})

test('a newly typed word cannot turn an existing less-than sign into markup', () => {
  assert.equal(respell('price < 5', 'price < 5', 'price <b>'), 'price &lt;b>')
})

test('line starts match the parser for mixed CRLF, LF and CR', () => {
  assert.deepEqual(lineStarts('a\r\nb\nc\rd'), [0, 3, 5, 7])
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

test('a nested original element can carry its own edited children', async () => {
  const { serializeItems } = await import('../html-core/index.mjs')
  const src = '<p>a <b class="k">bold &amp; x</b> c</p>'
  const ix = indexElements(src)
  const p = ix.list.find((e) => e.tag === 'p')
  const b = ix.list.find((e) => e.tag === 'b')
  const out = serializeItems(src, ix, p, [
    { kind: 'text', value: 'a ' },
    { kind: 'el', loc: b.loc, children: [{ kind: 'text', value: 'BOLD & x' }] },
    { kind: 'text', value: ' c' },
  ])
  assert.equal(out, 'a <b class="k">BOLD &amp; x</b> c')
})

test('instrumentRange tags only elements inside the range, with source offsets', async () => {
  const { instrumentRange } = await import('../html-core/index.mjs')
  const src = '<div><p>x <b>y</b></p></div>'
  const ix = indexElements(src)
  const p = ix.list.find((e) => e.tag === 'p')
  assert.equal(instrumentRange(src, p.innerStart, p.innerEnd, ix), `x <b data-rh-loc="${src.indexOf('<b')}">y</b>`)
})

test('textEditable accepts text with inline children and rejects blocks and comments', async () => {
  const { textEditable } = await import('../html-core/index.mjs')
  const src = '<h1>T <em>e</em></h1><div><p>x</p></div><p>a<!-- c --></p><p> </p><ul><li>l</li></ul>'
  const ix = indexElements(src)
  const by = (tag, n = 0) => ix.list.filter((e) => e.tag === tag)[n]
  assert.equal(textEditable(by('h1'), ix), true)
  assert.equal(textEditable(by('div'), ix), false)
  assert.equal(textEditable(by('p', 0), ix), true)
  assert.equal(textEditable(by('p', 1), ix), false)
  assert.equal(textEditable(by('p', 2), ix), false)
  assert.equal(textEditable(by('ul'), ix), false)
  assert.equal(textEditable(by('li'), ix), true)
})

test('respell keeps entity spellings outside the changed span', async () => {
  const { respell } = await import('../html-core/index.mjs')
  assert.equal(respell('Revenue grew &amp; costs &copy; fell', 'Revenue grew & costs © fell', 'Profit grew & costs © fell'), 'Profit grew &amp; costs &copy; fell')
  assert.equal(respell('a&nbsp;b', 'a b', 'a bc'), 'a&nbsp;bc')
  assert.equal(respell('x &lt;y&gt;', 'x <y>', 'x <y> <z>'), 'x &lt;y&gt; &lt;z>')
  assert.equal(respell('aaa', 'aaa', 'aa'), 'aa')
  assert.equal(respell('&#65;&#66;', 'AB', 'A-B'), '&#65;-&#66;')
})

// ---------- deep trees ----------

const nest = (tag, n, inner) => `<${tag}>`.repeat(n) + inner + `</${tag}>`.repeat(n)

test('a page nested thousands of levels deep is indexed and instrumented without overflowing the stack', async () => {
  const { textEditable, textOf } = await import('../html-core/index.mjs')
  const n = 7500
  const src = `<!doctype html><body><h1>${nest('span', n, 'Deep title')}</h1>${nest('div', n, '<p>x</p>')}</body>`
  const ix = indexElements(src)
  assert.equal(ix.list.filter((e) => e.tag === 'div').length, n)
  assert.equal(ix.list.filter((e) => e.tag === 'span').length, n)
  const p = ix.list.find((e) => e.tag === 'p')
  assert.match(instrument(src), new RegExp(`<p data-rh-loc="${p.loc}">x</p>`))
  const h1 = ix.list.find((e) => e.tag === 'h1')
  assert.equal(textOf(h1.node), 'Deep title')
  assert.equal(headingBefore(ix, p), 'Deep title')
  // past the browser's nesting limit (512) Chrome re-parents elements: quote only
  assert.equal(textEditable(h1, ix), false)
  assert.equal(textEditable(p, ix), false)
})

test('the nesting guard follows the browser: elements above depth 512 stay editable', async () => {
  const { textEditable } = await import('../html-core/index.mjs')
  // html=1, body=2, so the p sits at depth 3 + n
  const ok = indexElements(`<body>${nest('div', 500, '<p>a <b>b</b></p>')}</body>`)
  assert.equal(textEditable(ok.list.find((e) => e.tag === 'p'), ok), true)
  // the <b> child would be at depth 512: from there on Chrome attaches deeper
  // descendants to it instead of where they were written
  const deep = indexElements(`<body>${nest('div', 508, '<p>a <b>b</b></p>')}</body>`)
  assert.equal(textEditable(deep.list.find((e) => e.tag === 'p'), deep), false)
})

test('SVG and MathML content is never text-editable (contentEditable does not work there)', async () => {
  const { textEditable } = await import('../html-core/index.mjs')
  const src = '<svg><text x=1>Label <tspan>part</tspan></text><foreignObject><p>inside</p></foreignObject></svg><math><mi>x</mi><mtext>t</mtext></math><p>plain <b>b</b></p>'
  const ix = indexElements(src)
  for (const tag of ['text', 'tspan', 'mi', 'mtext']) {
    assert.equal(textEditable(ix.list.find((x) => x.tag === tag), ix), false, `<${tag}> inside svg/math`)
  }
  const [inForeign, plain] = ix.list.filter((x) => x.tag === 'p')
  assert.equal(textEditable(inForeign, ix), false, 'HTML inside <foreignObject>')
  assert.equal(textEditable(plain, ix), true)
})

// ---------- parser-made copies and template content ----------

test('a formatting element the parser reconstructs is indexed once, at the element written in the source', async () => {
  const { textEditable } = await import('../html-core/index.mjs')
  // the parser closes <b> with the first <p> and makes a second <b> for "two"
  const src = '<p class=a><b>one</p><p class=b>two</b></p>'
  const ix = indexElements(src)
  const loc = src.indexOf('<b>')
  assert.equal(ix.list.filter((e) => e.loc === loc).length, 1)
  const b = ix.byLoc.get(loc)
  assert.equal(b.node.parentNode.attrs[0].value, 'a', 'the first <b>, inside p.a, is the source element')
  assert.equal(ix.copies.length, 1)
  assert.equal(ix.copies[0].loc, loc)
  assert.equal(ix.copies[0].node.parentNode.attrs[0].value, 'b')
  const out = instrument(src)
  assert.equal(out.match(/data-rh-loc="\d+"/g).length, 3) // p.a, b, p.b: the copy has no tag of its own
  // the paragraph holding the copy is quote-only
  const pb = ix.list.find((e) => e.tag === 'p' && e.node.attrs[0].value === 'b')
  assert.equal(textEditable(pb, ix), false)
})

test('an inline child that is a parser copy makes its parent quote-only', async () => {
  const { textEditable } = await import('../html-core/index.mjs')
  // the second <i> is rebuilt from the first one's token inside the <div>
  const src = '<p><i>a</p><div>b <em>c</em></div>'
  const ix = indexElements(src)
  const div = ix.list.find((e) => e.tag === 'div')
  assert.equal(ix.copies.length, 1)
  assert.equal(textEditable(div, ix), false)
})

test('template content is neither indexed nor instrumented', async () => {
  const src = '<template id=t><p class=in>inside <b>x</b></p></template><p class=out>outside</p>'
  const ix = indexElements(src)
  assert.deepEqual(ix.list.map((e) => e.tag), ['template', 'p'])
  assert.equal(ix.list[1].node.attrs[0].value, 'out')
  const out = instrument(src)
  assert.match(out, /<template id=t data-rh-loc="0"><p class=in>inside <b>x<\/b><\/p><\/template>/)
  assert.equal(elementAtLines(src, ix, 1).tag, 'template')
})

// ---------- root-relative URLs ----------

const ROOT = '/CAP/f/Users/me/my%20site'

test('root-relative URLs in attributes and CSS are rebased under the preview root', () => {
  const src = [
    '<html><head><base href="/slides/"><link rel=stylesheet href=\'/css/a.css\'>',
    '<style>body{background:url(/img/bg.png)} @import "/x.css"; .k{background:url( "//cdn.example/y.png" )}</style></head>',
    '<body style="background-image:url(&quot;/img/b.png&quot;)" background=/bg.gif>',
    '<script src=/app.js></script><img src="  /a.png" srcset="/a.png 1x, /b.png 2x,https://x.example/c.png 3x">',
    '<video poster="/p.jpg"><source src="/v.mp4"></video><object data="/doc.pdf"></object>',
    '<a href="/">home</a><a href="rel.html">rel</a><a href="https://example.com/x">abs</a>',
    '<svg><image href="/i.svg"/><use xlink:href="/s.svg#a"/></svg>',
    '<template><img src="/t.png"></template><form action="/submit"></form></body></html>',
  ].join('')
  const out = instrument(src, { root: ROOT })
  for (const want of [
    `<base href="${ROOT}/slides/"`,
    `href='${ROOT}/css/a.css'`,
    `url(${ROOT}/img/bg.png)`,
    `@import "${ROOT}/x.css"`,
    'url( "//cdn.example/y.png" )',
    `url(&quot;${ROOT}/img/b.png&quot;)`,
    `background=${ROOT}/bg.gif`,
    `src=${ROOT}/app.js`,
    `src="  ${ROOT}/a.png"`,
    `srcset="${ROOT}/a.png 1x, ${ROOT}/b.png 2x,https://x.example/c.png 3x"`,
    `poster="${ROOT}/p.jpg"`,
    `<source src="${ROOT}/v.mp4"`,
    `data="${ROOT}/doc.pdf"`,
    `<a href="${ROOT}/"`,
    '<a href="rel.html"',
    '<a href="https://example.com/x"',
    `<image href="${ROOT}/i.svg"`,
    `xlink:href="${ROOT}/s.svg#a"`,
    `<template data-rh-loc="${src.indexOf('<template>')}"><img src="${ROOT}/t.png"></template>`,
    '<form action="/submit"',
  ]) assert.ok(out.includes(want), `missing ${want}`)
  // without a root nothing is rebased
  assert.doesNotMatch(instrument(src), /CAP/)
  // the tree is the original one once the prefix is taken out again
  assert.equal(instrument(src, { root: ROOT }).split(ROOT).join(''), instrument(src))
})

test('protocol-relative, backslash and encoded-slash URLs are not rebased', () => {
  for (const href of ['//evil.example/', '/\\evil.example/', '/&#47;evil.example/', '&#47;x', ' //x']) {
    const src = `<a href="${href}">x</a>`
    assert.equal(instrument(src, { root: ROOT }), instrument(src), href)
  }
})

test('rebaseCss rebases url() and @import, and instrumentRange rebases the edited content', async () => {
  const { instrumentRange, rebaseCss } = await import('../html-core/index.mjs')
  assert.equal(
    rebaseCss('@font-face{src:url(/f.woff2)} @import url("/a.css"); @import \'/b.css\'; a{b:url(//c/d)} e{f:url(g.png)}', ROOT),
    `@font-face{src:url(${ROOT}/f.woff2)} @import url("${ROOT}/a.css"); @import '${ROOT}/b.css'; a{b:url(//c/d)} e{f:url(g.png)}`,
  )
  const src = '<p>See <a href="/doc.html">the doc</a> <img src="/i.png"></p>'
  const ix = indexElements(src)
  const p = ix.list[0]
  assert.equal(
    instrumentRange(src, p.innerStart, p.innerEnd, ix, { root: ROOT }),
    `See <a href="${ROOT}/doc.html" data-rh-loc="${src.indexOf('<a')}">the doc</a> <img src="${ROOT}/i.png" data-rh-loc="${src.indexOf('<img')}">`,
  )
})

test('CSS rebasing preserves literal text and leaves other URL schemes alone', async () => {
  const { rebaseCss } = await import('../html-core/index.mjs')
  const unchanged = [
    '/* Example: url(/image.svg) */',
    '.demo::before { content: "url(/shown-as-text.svg)" }',
    '.demo { --value: custom-url(/custom.svg); background: url(//cdn.example/bg.svg) }',
    '.icon { background: url(data:image/svg+xml;base64,AAAA); fill: url(#paint) }',
  ].join('\n')
  const sheet = `${unchanged}\n@import /* theme */ "/theme.css?mode=light#version"; .box{background:URL('/bg.svg?v=2#logo')}`
  assert.equal(rebaseCss(sheet, ROOT), `${unchanged}\n@import /* theme */ "${ROOT}/theme.css?mode=light#version"; .box{background:URL('${ROOT}/bg.svg?v=2#logo')}`)
  const html = '<p style="--label: &quot;url(/label.svg)&quot;; background: url(&quot;/bg.svg?x=1&amp;y=2#icon&quot;)">x</p>'
  assert.equal(instrument(html, { root: ROOT }), instrument(html).replace('/bg.svg', `${ROOT}/bg.svg`))
})

test('mixed srcset candidates preserve data, external URLs and query/hash details', () => {
  const src = '<img srcset="data:image/png;base64,AAAA 1x, /a.png?v=2&amp;y=3#icon 2x, //cdn.example/b.png 3x, /c.png 4x">'
  assert.equal(instrument(src, { root: ROOT }), instrument(src).replace('/a.png', `${ROOT}/a.png`).replace('/c.png', `${ROOT}/c.png`))
})

test('srcset splits candidates on decoded ASCII whitespace and preserves entity spellings', () => {
  const src = '<img srcset="data:image/png;base64,AAAA&#32;1x,&#32;/a.png 2x, /with\u00a0space.png 3x">'
  assert.equal(instrument(src, { root: ROOT }), instrument(src).replace('/a.png', `${ROOT}/a.png`).replace('/with', `${ROOT}/with`))
})

// ---------- page scripts ----------
// The shell decides from its own copy of the text whether a page runs scripts:
// a page that runs none is shown with scripts blocked and edited right away.

test('hasScripts: plain markup, styles, links and inert lookalikes run nothing', async () => {
  const { hasScripts } = await import('../html-core/index.mjs')
  for (const src of [
    '',
    '<!doctype html><html><head><title>T</title><style>a{color:red}</style><link rel=stylesheet href=s.css></head><body><p>Hi</p></body></html>',
    '<a href="https://example.com/javascript:x">x</a><img src="javascript.png" alt="javascript: in text">',
    '<p>&lt;script&gt;alert(1)&lt;/script&gt; and onclick=alert(1) as text</p>',
    '<iframe src="child.html"></iframe><form action="/send"><button>Send</button></form>',
    '<svg><a href="#x"><text>Hi</text></a><animate attributeName="opacity" to="1"/></svg>',
    '<noscript><script>never parsed as a script</script></noscript>',
    '<meta http-equiv="refresh" content="5">',
  ]) assert.equal(hasScripts(src), false, src)
})

test('hasScripts: every way markup runs code in the page counts', async () => {
  const { hasScripts } = await import('../html-core/index.mjs')
  for (const src of [
    '<script>1</script>',
    '<script src="app.js"></script>',
    '<script type="module">import "/x.js"</script>',
    '<script type="importmap">{}</script>',
    '<body onload="go()">',
    '<img src=x ONERROR="go()">',
    '<button onclick=go()>Go</button>',
    '<a href="javascript:go()">x</a>',
    '<a href=" JaVa\tScRiPt:go()">x</a>',
    '<a href="&#106;avascript:go()">x</a>',
    '<form action="javascript:go()"></form>',
    '<button formaction="javascript:go()">x</button>',
    '<iframe src="javascript:go()"></iframe>',
    '<iframe srcdoc="<p>hi</p>"></iframe>',
    '<object data="x.swf"></object>',
    '<embed src="x.swf">',
    '<svg><script>go()</script></svg>',
    '<svg onload="go()"></svg>',
    '<svg><a xlink:href="javascript:go()"><text>x</text></a></svg>',
    '<svg><a><set attributeName="href" to="javascript:go()"/></a></svg>',
    '<svg><a><animate attributeName="xlink:href" values="#a;javascript:go()"/></a></svg>',
    '<math><mi href="javascript:go()">x</mi></math>',
    '<template><img src=x onerror=go()></template>',
  ]) assert.equal(hasScripts(src), true, src)
})

test('hasScripts takes an already parsed tree', async () => {
  const { hasScripts } = await import('../html-core/index.mjs')
  const src = '<p onclick=go()>x</p>'
  assert.equal(hasScripts(src, indexElements(src).doc), true)
})

test('instrument with noRefresh turns a meta refresh into an inert attribute value, and only that', () => {
  const src = '<!doctype html><html><head><meta http-equiv="Refresh" content="0;url=evil.html"><meta http-equiv=refresh http-equiv=refresh content=0><meta http-equiv="content-type" content="text/html"></head><body><p>x</p></body></html>'
  const out = instrument(src, { noRefresh: true })
  const metas = indexElements(out).list.filter((e) => e.tag === 'meta').map((e) => e.node.attrs.find((a) => a.name === 'http-equiv').value)
  assert.deepEqual(metas, ['x-rh-Refresh', 'x-rh-refresh', 'content-type'])
  // the duplicate attribute is still ignored by the parser, so it cannot take over
  assert.equal(indexElements(out).list.filter((e) => e.tag === 'meta')[1].node.attrs.filter((a) => a.name === 'http-equiv').length, 1)
  // locations are those of the original source
  assert.match(out, new RegExp(`<p data-rh-loc="${src.indexOf('<p>')}">`))
  assert.equal(instrument(src), instrument(src, { noRefresh: false }))
  assert.doesNotMatch(instrument(src), /x-rh-/)
})

test('noRefresh also covers an entity-spelled value and leaves template content alone', () => {
  const src = '<meta http-equiv="&#114;efresh" content="0"><template><meta http-equiv="refresh" content="0"></template>'
  const out = instrument(src, { noRefresh: true })
  assert.match(out, /<meta http-equiv="x-rh-&#114;efresh"/)
  assert.match(out, /<template[^>]*><meta http-equiv="refresh"/)
})
