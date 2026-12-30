#!/usr/bin/env node
// End-to-end check of formatting and element properties, in headless Chrome with real
// mouse and key events: what the person does, and the bytes that end up in the file.
//   node scripts/smoke-format.mjs [t3]    (t3: in the T3 Code panel instead of the web
//                                          editor; SHOTS=dir also saves screenshots)
import fs from 'node:fs/promises'
import path from 'node:path'

import { checker, MOD, openSession, sleep } from './smoke-harness.mjs'
import { startT3Host } from './smoke-t3-host.mjs'

const T3 = process.argv[2] === 't3'
const { check, report } = checker(T3 ? 'smoke:format t3' : 'smoke:format')
// the same controls in either editor
const TOP = T3
  ? { frame: '.rht-frame', undo: '.rht-toasts .rht-toast.undo button', banner: '.rht-banner' }
  : { frame: '#page', undo: '#toasts .toast.undo button', banner: '#banner' }
const SHIFT = 8
const ALT = 1

const PAGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Format</title>
<style>
  body{font:16px/1.6 sans-serif;margin:0;padding:48px 24px 400px;color:#222}
  .lead{color:#334}
  .hero{background:#eef2ff;padding:16px}
  .strong{letter-spacing:1px}
  .forced{color:#aa0000 !important}
  pre{background:#f5f5f5}
</style></head>
<body>
<h1 id="h">Quarterly report</h1>
<section class="hero" id="hero"><p class="lead" id="p1">
  Revenue &mdash; up <strong class="strong" id="s1">twelve percent</strong> &amp; costs
  fell, see <a id="a1" href="/notes.html?a=1&amp;b=2">the notes</a> now.
</p></section>
<p id="p2">Alpha beta gamma delta</p>
<p id="p3">&copy; First half. Second half&hellip;</p>
<ul id="u"><li id="l1">one</li><li id="l2">two</li></ul>
<pre id="pre">line one</pre>
<img id="img" src="/a.svg" alt="old" width="40" height="40">
<p id="p4" class="forced" style="margin: 0; font-family: 'A;B'">Forced color</p>
<p id="p5">Last one</p>
<p id="p6">Alpha <strong>beta</strong><span id="anchor"></span>gamma</p>
<div class="w1"><div class="w2"><div class="w3"><div class="w4"><p id="deep">Deep text</p></div></div></div></div>
<div class="cards">
  <div class="card" id="c1"><h3 id="t1">Card one</h3><p>First card</p></div>
  <div class="card" id="c2"><h3 id="t2">Card two</h3><p>Second card</p></div>
</div>
<p id="p7">Before the end</p>
<p id="p8">The end</p>
</body></html>
`

const MORE = `<!doctype html>
<html><head><meta charset="utf-8"><title>More</title></head>
<body style="margin:40px;font:16px/1.6 sans-serif">
<a class="card" id="card" href="/one.html"><h3>Card title</h3><p id="cd">Card text here</p></a>
<p id="pic">Words with <img alt="" src="/a.svg" width="20" height="20"> a picture</p>
<pre id="code">

first &lt;b&gt; &#169;
  second</pre>
<p><button id="btn" type="button">Press me</button></p>
<p id="end" class="old">Last words</p>
</body></html>
`

const SCRIPTED = `<!doctype html>
<html><head><meta charset="utf-8"><title>Scripted</title></head>
<body style="margin:40px"><p id="s">Scripted words here</p><p id="t">Second line</p><div id="gen"></div>
<script>document.getElementById('gen').innerHTML = '<p id="made">drawn text</p>'</script>
</body></html>
`

const s = await openSession({ files: () => ({ 'page.html': PAGE, 'scripted.html': SCRIPTED, 'a.svg': '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="teal"/></svg>' }), open: 'page.html', width: 700, height: 820, frame: TOP.frame, ...(T3 ? { start: startT3Host } : {}) })
const { ROOT, evalPage, evalTop, waitFor, mouse, key, click, send, pointOf } = s
const file = path.join(ROOT, 'page.html')
const disk = () => fs.readFile(file, 'utf8')
let shots = 0
const shot = async (name) => {
  if (!process.env.SHOTS) return
  const { data } = await send('Page.captureScreenshot', { format: 'png' })
  await fs.writeFile(path.join(process.env.SHOTS, `${String(++shots).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'))
}

// ---------- what a person does ----------
const inTop = async (p) => {
  const f = await evalTop(`(() => { const r = document.querySelector('${TOP.frame}').getBoundingClientRect(); return { x: r.left, y: r.top } })()`)
  return { x: f.x + p.x, y: f.y + p.y }
}
const WALK = `const at = (el, i) => { const w = document.createTreeWalker(el, 4); let n; while ((n = w.nextNode())) { if (i <= n.length) return [n, i]; i -= n.length } }`
const spotOf = async (sel, text, end) =>
  inTop(
    await evalPage(`(() => { ${WALK}
      const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center' })
      const from = el.textContent.indexOf(${JSON.stringify(text)})
      const r = document.createRange(); r.setStart(...at(el, from + ${end ? -1 : 0} + ${end ? text.length : 0})); r.setEnd(...at(el, from + ${end ? text.length : 1}))
      const b = r.getBoundingClientRect(); return { x: ${end ? 'b.right - 0.5' : 'b.left + 0.5'}, y: (b.top + b.bottom) / 2 } })()`),
  )
async function drag(sel, text) {
  const a = await spotOf(sel, text)
  const b = await spotOf(sel, text, true)
  await mouse('mouseMoved', a)
  await mouse('mousePressed', a)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: (a.x + b.x) / 2, y: b.y, button: 'left', buttons: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x, y: b.y, button: 'left', buttons: 1 })
  await mouse('mouseReleased', b)
}
const UI = `document.querySelector('rh-overlay').shadowRoot`
// the middle of a control, once it is there (not hidden or disabled) and stays put
async function control(find) {
  let last = null
  return waitFor(
    async () => {
      const p = await evalPage(`(() => { const el = ${UI}.querySelector(${JSON.stringify(find)}); if (!el || el.disabled || !el.getBoundingClientRect().width) return null; el.scrollIntoView({ block: 'nearest' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
      const steady = p && last && p.x === last.x && p.y === last.y
      last = p
      return steady && inTop(p)
    },
    `control ${find}`,
    3000,
  )
}
const press = async (find) => click(await control(find))
const LABELS = { bold: /Bold|加粗/, italic: /Italic|斜体/, underline: /Underline|下划线/, strike: /Strike|删除线/, code: /code|代码/, link: /^(Link|链接)$/ }
const markButton = async (name) => {
  const i = await waitFor(() => evalPage(`(() => { const all = [...${UI}.querySelectorAll('.bar .m')]; const i = all.findIndex((b) => ${LABELS[name]}.test(b.getAttribute('aria-label'))); return i >= 0 && all[i].getBoundingClientRect().width ? i + 1 : 0 })()`), `bar ${name}`, 3000)
  return `.bar .m:nth-of-type(${i + 1})`
}
const mark = async (name) => press(await markButton(name))
const pressed = async (name) => evalPage(`${UI}.querySelector(${JSON.stringify(await markButton(name))}).getAttribute('aria-pressed')`)
const barShown = () => evalPage(`(() => { const b = ${UI}.querySelector('.bar'); return !!b && !b.hidden })()`)
const type = (text) => send('Input.insertText', { text })
const selected = () => evalPage(`getSelection().toString()`)
const html = (sel) => evalPage(`document.querySelector(${JSON.stringify(sel)}).innerHTML.replace(/ data-rh-(loc|mark|copy)="[^"]*"/g, '')`)
const editable = (sel, on = true) => waitFor(() => evalPage(`document.querySelector(${JSON.stringify(sel)}).isContentEditable === ${on}`), `${sel} editing ${on}`, 3000)
const saved = async (want, what) => {
  const ok = await waitFor(async () => (await disk()) === want, what, 5000).catch(() => false)
  check(ok, what)
  if (!ok) {
    const got = (await disk()).split('\n')
    want.split('\n').forEach((l, i) => l !== got[i] && console.log(`    want ${l}\n    got  ${got[i]}`))
  }
}
let now = PAGE // the file as it should be
const step = async (from, to, what) => {
  if (!now.includes(from)) throw new Error(`fixture: ${from}`)
  now = now.replace(from, to)
  await saved(now, what)
}
const undo = async (times) => {
  for (let i = 0; i < times; i++) {
    await key('z', MOD)
    await sleep(180)
  }
}
// the label is drawn on the next frame
const chipSays = (re) => waitFor(async () => { const c = await chip(); return re.test(c) && c }, `label ${re}`, 2000).catch(() => null)
const chip = () => evalPage(`(() => { const c = ${UI}.querySelector('.chip'); return c.hidden ? null : c.textContent })()`)

try {
  // ---------- line breaks ----------
  const high = () => evalPage(`document.querySelector('#p2').getBoundingClientRect().height`)
  const oneLine = await high()
  await click(await spotOf('#p2', ' gamma'))
  await editable('#p2')
  await key('Enter', SHIFT)
  await type('new')
  await key('Enter')
  await editable('#p2', false)
  await step('Alpha beta gamma delta', 'Alpha beta<br>new gamma delta', 'Shift+Enter writes a <br> into the source')
  check((await high()) > oneLine * 1.5, 'the line break still shows after the edit is over')

  const p1High = () => evalPage(`document.querySelector('#p1').getBoundingClientRect().height`)
  const quiet = await p1High()
  await click(await spotOf('#p1', 'Revenue'))
  await editable('#p1')
  check(Math.abs((await p1High()) - quiet) < 1, 'opening an indented paragraph does not change its height')
  await key('Escape')
  await editable('#p1', false)
  check((await disk()) === now, 'a cancelled edit writes nothing')

  await click(await spotOf('#pre', ' one'))
  await editable('#pre')
  await key('Enter', SHIFT)
  await key('Enter')
  await step('line one', 'line<br> one', 'Shift+Enter works in <pre> as well')

  await click(await spotOf('#p5', 'e', true))
  await editable('#p5')
  await key('End')
  await key('Enter', ALT)
  await type('two')
  await key('Enter', SHIFT)
  const tall = await evalPage(`document.querySelector('#p5').getBoundingClientRect().height`)
  await key('Enter')
  await step('Last one', 'Last one<br>two<br><br>', '⌥Enter breaks the line too')
  check(tall > oneLine * 2.5 && Math.abs((await evalPage(`document.querySelector('#p5').getBoundingClientRect().height`)) - tall) < 1, 'an empty last line is there while editing and after')
  await click(await spotOf('#h', 'report'))
  await editable('#h')
  await key('Escape')
  await key('z', MOD)
  now = now.replace('Last one<br>two<br><br>', 'Last one')
  await saved(now, '⌘Z outside an edit undoes the last one')

  // ---------- marks ----------
  await drag('#p2', 'gamma')
  check(await waitFor(barShown, 'bar').catch(() => false), 'dragging over text shows the format bar, with no click first')
  await shot('bar')
  await mark('bold')
  check((await selected()) === 'gamma', `the selection stays after Bold (${await selected()})`)
  await mark('italic')
  check((await html('#p2')) === 'Alpha beta<br>new <strong><em>gamma</em></strong> delta' || (await html('#p2')) === 'Alpha beta<br>new <em><strong>gamma</strong></em> delta', `Bold then Italic: ${await html('#p2')}`)
  check((await pressed('bold')) === 'true' && (await pressed('underline')) === 'false', 'the bar shows what is on')
  await shot('bold-italic')
  await key('z', MOD)
  await key('z', MOD)
  check((await html('#p2')) === 'Alpha beta<br>new gamma delta', '⌘Z takes back one format at a time')
  await key('z', MOD | SHIFT)
  check((await html('#p2')) === 'Alpha beta<br>new <strong>gamma</strong> delta', '⇧⌘Z puts it back')
  await key('Enter')
  await step('new gamma delta', 'new <strong>gamma</strong> delta', 'Enter writes the bold text')

  // across the author's own tags, entities kept
  await drag('#p1', 'up twelve')
  await waitFor(barShown, 'bar')
  check((await pressed('bold')) === 'mixed', 'a selection partly bold reads as mixed')
  await key('b', MOD)
  await key('Enter')
  await step('&mdash; up <strong class', '&mdash; <strong>up </strong><strong class', '⌘B on a mixed selection bolds the rest and leaves the author’s tag and entities')
  await undo(4)
  now = now.replace('<strong>up </strong><strong class', 'up <strong class').replace('new <strong>gamma</strong> delta', 'new gamma delta').replace('line<br> one', 'line one').replace('Alpha beta<br>new gamma delta', 'Alpha beta gamma delta')
  await saved(now, '⌘Z step by step restores every byte')
  await sleep(100)

  await drag('#p1', 'percent & costs')
  await waitFor(barShown, 'bar')
  await key('i', MOD)
  await key('Enter')
  await step('<strong class="strong" id="s1">twelve percent</strong> &amp; costs', '<strong class="strong" id="s1">twelve <em>percent</em></strong><em> &amp; costs</em>', 'italic across the end of an original tag stays well nested')
  await drag('#p1', 'twelve')
  await waitFor(barShown, 'bar')
  await key('b', MOD)
  await key('Enter')
  await step('<strong class="strong" id="s1">twelve <em>percent</em></strong>', '<span class="strong" id="s1">twelve</span><strong class="strong"> <em>percent</em></strong>', 'un-bolding part of an original tag keeps its class, and its id once')

  // a heading is bold without a tag
  await drag('#h', 'Quarterly')
  await waitFor(barShown, 'bar')
  check((await pressed('bold')) === 'true', 'heading text reads as bold')
  await mark('bold')
  check((await evalPage(`getComputedStyle(document.querySelector('#h span')).fontWeight`)) === '400', 'Bold off makes heading text light')
  await mark('bold')
  check((await html('#h')) === 'Quarterly report', 'Bold on again takes that back, with nothing left over')
  await key('Escape')

  // the caret alone
  await click(await spotOf('#p5', ' one'))
  await editable('#p5')
  await key('b', MOD)
  check(await chipSays(/B▾/), 'with only a caret, the label shows the format that comes next')
  await type('不')
  await type('错')
  await key('b', MOD)
  await type('x')
  await key('Enter')
  await step('Last one', 'Last<strong>不错</strong>x one', '⌘B with a caret formats what is typed next, until pressed again')

  // input method: composition, then commit
  await click(await spotOf('#p3', ' half.'))
  await editable('#p3')
  await key('i', MOD)
  await send('Input.imeSetComposition', { text: 'ni', selectionStart: 2, selectionEnd: 2 })
  await send('Input.imeSetComposition', { text: '你好', selectionStart: 2, selectionEnd: 2 })
  await type('你好')
  await key('Enter')
  await step('&copy; First half. Second half&hellip;', '&copy; First<em>你好</em> half. Second half&hellip;', 'text composed with an input method takes the format; entities stay')

  // links
  await drag('#p2', 'beta')
  await waitFor(barShown, 'bar')
  await key('k', MOD)
  await control('.bar .url input')
  await waitFor(() => evalPage(`!!${UI}.querySelector('.held')?.getBoundingClientRect().width`), 'held text').then(() => check(true, 'the words a link is for stay marked'), () => check(false, 'the words a link is for stay marked'))
  await shot('link')
  await type('example.com/?a=1&b=2')
  await key('Enter')
  check((await html('#p2')).includes('<a href="https://example.com/?a=1&amp;b=2">beta</a>'), `⌘K adds the link and goes back to the text: ${await html('#p2')}`)
  check(await evalPage(`document.querySelector('#p2').isContentEditable`), 'the edit stays open while the link is typed')
  await key('Enter')
  await step('Alpha beta gamma', 'Alpha <a href="https://example.com/?a=1&amp;b=2">beta</a> gamma', 'the link is written')
  await click(await spotOf('#a1', 'notes'))
  await editable('#p1')
  await key('k', MOD)
  await control('.bar .url input')
  check((await evalPage(`${UI}.querySelector('.bar .url input').value`)).endsWith('/notes.html?a=1&b=2'), 'inside a link, ⌘K shows its address')
  await evalPage(`${UI}.querySelector('.bar .url input').select()`)
  await type('/new.html')
  await key('Enter')
  await key('Enter')
  await step('href="/notes.html?a=1&amp;b=2"', 'href="/new.html"', 'and changes it in place')

  // pasted text
  await click(await spotOf('#p5', ' one'))
  await editable('#p5')
  await evalPage(`(() => { const d = new DataTransfer(); d.setData('text/plain', 'a\\nb'); d.setData('text/html', '<h1 style="color:red">a</h1><div>b</div>'); document.querySelector('#p5').dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertFromPaste', dataTransfer: d, bubbles: true, cancelable: true })) })()`)
  await type('!')
  await key('Enter')
  await step('x one', 'xa<br>b! one', 'rich text is pasted as plain text, lines as <br>')

  // ---------- the element's label and its properties ----------
  await click(await spotOf('#p1', 'Revenue'))
  await editable('#p1')
  check(await chipSays(/p#p1\.lead/), 'the label names the element while it is edited')
  await shot('chip')
  await press('.chip')
  await control('.panel [data-value="h2"]')
  await shot('panel')
  await press('.panel [data-value="h2"]')
  now = now.replace('<p class="lead" id="p1">', '<h2 class="lead" id="p1">').replace('now.\n</p>', 'now.\n</h2>')
  await saved(now, 'Turn into H2 changes the tag and keeps class and id')
  check(await evalPage(`document.querySelector('#p1').tagName === 'H2' && !!document.querySelector('#p1 a')`), 'the page follows without a reload')
  await press('.panel [data-value="center"]')
  await step('<h2 class="lead" id="p1">', '<h2 class="lead" id="p1" style="text-align: center">', 'Center writes one inline declaration')
  await press('.panel [data-color]:nth-of-type(1)')
  const color = await waitFor(() => evalPage(`document.querySelector('#p1').style.color`), 'color')
  const hex = '#' + color.match(/\d+/g).map((n) => Number(n).toString(16).padStart(2, '0')).join('')
  await step('style="text-align: center"', `style="text-align: center; color: ${hex}"`, 'a page color is one click')
  await press('.panel .step button:last-child')
  check(/font-size: [\d.]+px/.test(await waitFor(async () => /font-size: [\d.]+px/.exec(await disk())?.[0], 'font size', 4000).catch(() => '')), 'plus steps the font size')
  await undo(4)
  now = now.replace(/<h2 class="lead" id="p1" style="[^"]*">/, '<p class="lead" id="p1">').replace('now.\n</h2>', 'now.\n</p>')
  await saved(now, 'each property change is an undo step')
  check(await evalPage(`document.querySelector('#p1').tagName === 'P' && !document.querySelector('#p1').hasAttribute('style')`), 'undo shows in the page too')

  // the path: an inline link, its paragraph, the section
  await key('Escape')
  await click(await spotOf('#a1', 'notes'))
  await editable('#p1')
  await press('.chip')
  const crumbs = await waitFor(() => evalPage(`[...${UI}.querySelectorAll('.panel .path button')].map((b) => b.textContent).join(' ')`), 'path', 3000)
  check(crumbs === 'section#hero.hero p#p1.lead a#a1', `the path goes from the section down to the link (${crumbs})`)
  await press('.panel .path button:nth-of-type(3)')
  await control('.panel [data-name="href"]')
  await shot('link-props')
  await press('.panel label.ck input')
  await step('<a id="a1" href="/new.html">', '<a id="a1" href="/new.html" target="_blank">', 'a link opens in a new tab with a checkbox')
  await press('.panel .path button:nth-of-type(1)')
  await waitFor(() => evalPage(`${UI}.querySelector('.panel .path [aria-current]').textContent === 'section#hero.hero'`), 'section in the panel')
  await press('.panel summary')
  await press('.panel [data-name="class"]')
  await key('End')
  await type(' wide')
  await press('.panel .x')
  await step('<section class="hero" id="hero">', '<section class="hero wide" id="hero">', 'a class typed in the panel is written when the panel closes')

  // list, image, forced color
  await click(await spotOf('#l1', 'one'))
  await editable('#l1')
  await press('.chip')
  await press('.panel [data-value="ol"]')
  now = now.replace('<ul id="u">', '<ol id="u">').replace('</ul>', '</ol>')
  await saved(now, 'an item’s panel changes the whole list')
  await key('Escape')
  await editable('#l1')
  check(true, 'closing the panel goes back to the text edit')
  await key('Escape')
  await click(await pointOf('#img'))
  await press('.chip')
  await press('.panel [data-name="alt"]')
  await evalPage(`${UI}.querySelector('.panel [data-name="alt"]').select()`)
  await type('New "alt"')
  await key('Enter')
  await step('alt="old"', 'alt="New &quot;alt&quot;"', 'an image’s alt text')
  await shot('image')
  await press('.panel .x')
  await click(await spotOf('#p4', 'Forced'))
  await editable('#p4')
  await press('.chip')
  await press('.panel [data-color]:nth-of-type(1)')
  const forced = await waitFor(() => evalPage(`${UI}.querySelector('.panel .note.warn')?.textContent`), 'overridden note', 3000).catch(() => null)
  check(!!forced, `a change the page’s CSS overrides says so (${forced})`)
  check((await disk()).includes(`font-family: 'A;B'; color: #`) || (await waitFor(async () => (await disk()).includes(`font-family: 'A;B'; color: #`), 'kept', 3000).catch(() => false)), 'other inline declarations stay as written')
  await undo(1)
  await key('Escape')
  await key('Escape')

  // ---------- across blocks, and with the keyboard ----------
  const from = await spotOf('#p3', 'First')
  const to = await spotOf('#u', 'one', true)
  await mouse('mousePressed', from)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: to.x, y: to.y, button: 'left', buttons: 1 })
  await mouse('mouseReleased', to)
  await sleep(200)
  check(await evalPage(`(() => { const b = ${UI}.querySelector('.bar'); return !b.hidden && ![...b.querySelectorAll('.m')].some((x) => x.getBoundingClientRect().width) && !!b.querySelector('.why').textContent })()`), 'over two blocks the bar offers the AI only, and says why')
  await shot('two-blocks')
  await click(await spotOf('#p5', 'Last'))
  await editable('#p5')
  await control('.chip')
  await key('F10', ALT)
  check(await evalPage(`${UI}.activeElement?.classList.contains('chip')`), 'Alt+F10 goes to the label')
  check(await evalPage(`document.querySelector('#p5').isContentEditable`), 'and the edit stays open')
  await key('Escape')

  // ---------- marks beside an empty element of the page ----------
  await drag('#p6', 'gamma')
  await waitFor(barShown, 'bar')
  await mark('bold')
  await key('Enter')
  await step('<span id="anchor"></span>gamma', '<span id="anchor"></span><strong>gamma</strong>', 'bold next to an anchor leaves the anchor where it is')

  // ---------- the whole element ----------
  const focusIn = () => evalPage(`${UI}.activeElement?.dataset.key ?? null`)
  await click(await spotOf('#deep', 'Deep'))
  await editable('#deep')
  await press('.chip')
  const pathOf = () => evalPage(`[...${UI}.querySelectorAll('.panel .path button')].map((b) => b.textContent).join(' ')`)
  check((await waitFor(pathOf, 'path')) === '… div.w2 div.w3 div.w4 p#deep', `a deep path starts with what is left out (${await pathOf()})`)
  await press('.panel .path button:nth-of-type(1)')
  check((await waitFor(async () => (await pathOf()).startsWith('div.w1') && pathOf(), 'whole path', 3000).catch(() => '')) === 'div.w1 div.w2 div.w3 div.w4 p#deep', 'and shows all of it when asked')
  // a field left by choosing another element belongs to the one it was typed for
  await press('.panel summary')
  await press('.panel [data-name="title"]')
  await type('deep title')
  await press('.panel .path button:nth-of-type(4)')
  await step('<p id="deep">', '<p id="deep" title="deep title">', 'a field left through the path is written to its own element')
  await waitFor(() => evalPage(`${UI}.querySelector('.panel .path [aria-current]').textContent === 'div.w4'`), 'w4 in the panel')
  // keyboard: the focus stays on the control that was used
  await evalPage(`${UI}.querySelector('.panel [data-key$=":center"]').focus()`)
  await key('Enter')
  await step('<div class="w4">', '<div class="w4" style="text-align: center">', 'a control works from the keyboard')
  await sleep(100)
  check(/:center$/.test(await focusIn()), `and keeps the focus (${await focusIn()})`)
  await undo(2)
  now = now.replace(' style="text-align: center"', '').replace(' title="deep title"', '')
  await saved(now, 'both undone')
  await key('Escape')

  // duplicate, move and delete a card from its panel
  const CARD1 = '  <div class="card" id="c1"><h3 id="t1">Card one</h3><p>First card</p></div>\n'
  const CARD2 = '  <div class="card" id="c2"><h3 id="t2">Card two</h3><p>Second card</p></div>\n'
  await click(await spotOf('#t1', 'Card'))
  await editable('#t1')
  await press('.chip')
  await press('.panel .path button:nth-of-type(2)')
  await waitFor(() => evalPage(`${UI}.querySelector('.panel .path [aria-current]').textContent === 'div#c1.card'`), 'card in the panel')
  await press('.panel [data-key="act:copy"]')
  const COPY1 = CARD1.replace(' id="c1"', '').replace(' id="t1"', '')
  await step(CARD1, CARD1 + COPY1, 'Duplicate writes a copy after it, without the ids')
  check(await evalPage(`document.querySelectorAll('.card').length === 3 && !document.querySelectorAll('.card')[1].id && ${UI}.querySelector('.panel .path [aria-current]').textContent === 'div.card'`), 'the page follows, with the copy selected')
  await press('.panel [data-key="act:down"]')
  await step(COPY1 + CARD2, CARD2 + COPY1, 'Move down swaps it with the next')
  check(await evalPage(`document.querySelectorAll('.card')[1].id === 'c2'`), 'in the page too')
  check(await evalPage(`${UI}.querySelector('.panel [data-key="act:down"]').disabled && !${UI}.querySelector('.panel [data-key="act:up"]').disabled`), 'the last one cannot go further down')
  await shot('element-actions')
  await press('.panel [data-key="act:remove"]')
  await step(COPY1, '', 'Delete takes the element and its line')
  check(await evalPage(`document.querySelectorAll('.card').length === 2 && ${UI}.querySelector('.panel') === null`), 'and closes its panel')
  const said = await evalTop(`document.querySelector('${TOP.undo.replace(' button', '')}')?.textContent ?? ''`)
  check(/Card one/.test(said), `the message names what was deleted (${said})`)
  await undo(3)
  check(await waitFor(async () => (await disk()) === now, 'cards as before', 4000).catch(() => false), 'three steps back')
  check(await evalPage(`document.querySelectorAll('.card').length === 2 && document.querySelectorAll('.card')[1].id === 'c2' && document.querySelectorAll('.card')[0].id === 'c1'`), 'and the page is as it was')
  await key('z', MOD | SHIFT)
  check(await waitFor(async () => (await disk()).includes(CARD1 + COPY1 + CARD2), 'redo', 4000).catch(() => false), '⇧⌘Z does it again')
  await key('z', MOD)
  await saved(now, 'and ⌘Z takes it back')
  // what is written after all that lands on the right bytes
  await click(await spotOf('#p7', 'Before'))
  await editable('#p7')
  await type('Just ')
  await key('Enter')
  await step('>Before the end<', '>Just Before the end<', 'a later edit lands on the right bytes')

  // by key: only an element chosen as one, never right after typing
  await key('Backspace')
  await sleep(500)
  check((await disk()) === now && !!(await evalPage(`!!document.querySelector('#p7')`)), 'Backspace right after Enter deletes nothing')
  await click(await spotOf('#p8', 'end', true))
  await editable('#p8')
  await type(' of it')
  await sleep(100)
  await key('Escape')
  await editable('#p8', false)
  await key('Backspace')
  await sleep(500)
  check((await disk()) === now && (await html('#p8')) === 'The end', 'Esc drops the typing, and Backspace after it deletes nothing')
  await evalTop(`document.querySelector('${TOP.undo}').click()`)
  await editable('#p8')
  check((await html('#p8')) === 'The end of it' && (await disk()) === now, 'Restore opens the edit again with the text, nothing written yet')
  await key('Enter')
  await step('>The end<', '>The end of it<', 'and it is written when finished')
  await click(await spotOf('#p8', 'The'))
  await editable('#p8')
  await key('Escape')
  await editable('#p8', false)
  await key('Backspace')
  await step('<p id="p8">The end of it</p>\n', '', 'Esc from an untouched edit, then Backspace, deletes the paragraph')
  await key('z', MOD)
  now = now.replace('Before the end</p>\n', 'Before the end</p>\n<p id="p8">The end of it</p>\n')
  await saved(now, 'and ⌘Z brings it back')
  check(await evalPage(`document.querySelector('#p8')?.previousElementSibling?.id === 'p7'`), 'in its place')
  await key('ArrowUp', ALT)
  await step('<p id="p7">Just Before the end</p>\n<p id="p8">The end of it</p>', '<p id="p8">The end of it</p>\n<p id="p7">Just Before the end</p>', '⌥↑ moves the selected paragraph up')
  await key('d', MOD)
  await step('<p id="p8">The end of it</p>\n', '<p id="p8">The end of it</p>\n<p>The end of it</p>\n', '⌘D duplicates it')
  await undo(2)
  now = now.replace('<p id="p8">The end of it</p>\n<p>The end of it</p>\n<p id="p7">Just Before the end</p>', '<p id="p7">Just Before the end</p>\n<p id="p8">The end of it</p>')
  await saved(now, 'undone')
  await click(await pointOf('#c1'), 1)
  await click(await spotOf('#t1', 'Card'))
  await editable('#t1')
  await press('.chip')
  await press('.panel .path button:nth-of-type(1)')
  await waitFor(() => evalPage(`${UI}.querySelector('.panel .path [aria-current]').textContent === 'div.cards'`), 'cards in the panel')
  await key('Escape')
  await key('Backspace')
  await sleep(600)
  check((await disk()) === now, 'a key does not delete a container of several blocks')
  // the first child of a box goes back to the front of that box
  await click(await spotOf('#t1', 'Card'))
  await editable('#t1')
  await key('Escape')
  await editable('#t1', false)
  await key('Backspace')
  await step('<h3 id="t1">Card one</h3>', '', 'Backspace deletes the first child of a card')
  await key('z', MOD)
  now = now.replace('<div class="card" id="c1">', '<div class="card" id="c1"><h3 id="t1">Card one</h3>')
  await saved(now, 'and ⌘Z brings it back')
  check(await evalPage(`document.querySelector('#c1').firstElementChild.id === 't1' && document.querySelector('#c1').children.length === 2`), 'as the first child in the page too')
  // a page loaded again after an outside change keeps the focus, and so the keys
  await fs.writeFile(file, (now = now.replace('>two</li>', '>two, by the AI</li>')))
  await waitFor(() => evalPage(`document.querySelector('#l2').textContent === 'two, by the AI'`), 'the outside change in the page')
  check(await evalTop(`document.activeElement === document.querySelector('${TOP.frame}')`), 'keys still reach the page after an outside change')
  // the panel glides to what changed: click only once that is over
  let top = null
  await waitFor(async () => {
    const last = top
    await sleep(200)
    return (top = await evalPage('scrollY')) === last
  }, 'the page at rest')

  // ---------- the disk changes while something is typed ----------
  await click(await spotOf('#p5', 'Last'))
  await editable('#p5')
  await press('.chip')
  await press('.panel summary')
  await press('.panel [data-name="title"]')
  await type('half a title')
  await fs.writeFile(file, now.replace('Deep text', 'Deep text, by the AI'))
  await sleep(900)
  check(await evalPage(`${UI}.querySelector('.panel [data-name="title"]')?.value === 'half a title'`), 'a field being typed in outlives an outside change')
  await key('Enter')
  now = now.replace('Deep text', 'Deep text, by the AI').replace('<p id="p5">', '<p id="p5" title="half a title">')
  await saved(now, 'and both are written')
  await waitFor(() => evalPage(`document.querySelector('#deep').textContent === 'Deep text, by the AI' && document.querySelector('#p5').title === 'half a title'`), 'page with both')
  await sleep(300)
  await click(await spotOf('#p3', '…', true))
  await editable('#p3')
  await type(' mine')
  await fs.writeFile(file, now.replace('Second half', '2nd half'))
  await sleep(700)
  await key('Enter')
  const reviewing = T3 ? '.rht-review' : 'dialog .review'
  await waitFor(() => evalTop(`!!document.querySelector('${TOP.banner}:not([hidden]) button')`), 'conflict bar', 5000)
  await evalTop(`document.querySelector('${TOP.banner} button').click()`)
  await waitFor(() => evalTop(`document.querySelector('${reviewing}')?.textContent.includes('2nd half')`), 'the two versions')
  await shot('conflict')
  await evalTop(`document.querySelectorAll('${reviewing} button')[1].click()`)
  await waitFor(() => evalPage(`document.querySelector('#p3').textContent.includes('2nd half')`), 'the disk version')
  check((await disk()) === now.replace('Second half', '2nd half'), 'the disk version is taken as it is')
  await evalTop(`document.querySelector('${TOP.undo}').click()`)
  const mineAgain = await waitFor(async () => (await disk()).includes(' mine</p>'), 'undo of the choice', 4000).catch(() => false)
  check(mineAgain, 'and that choice can be undone')
  now = await disk()
  await waitFor(() => evalPage(`document.querySelector('#p3').textContent.includes('mine')`), 'my version in the page')

  if (T3) {
    // ---------- the panel is closed in the middle of an edit ----------
    const close = `(() => { const p = window.__panel; p.el.remove(); p.clearWatch() })()`
    const reopen = async () => {
      await evalTop(`(() => { document.body.append(window.__panel.el); const q = new URLSearchParams(location.search); return window.__panel.openFile(q.get('root'), q.get('file')) })()`)
      await waitFor(() => evalPage(`document.readyState === 'complete' && !!document.querySelector('#p5')`), 'reopened')
      await sleep(300)
    }
    await sleep(500)
    await click(await spotOf('#p7', 'end', true))
    await editable('#p7')
    await type(', unfinished')
    await sleep(400)
    await evalTop(close)
    await step('>Just Before the end<', '>Just Before the end, unfinished<', 'closing the panel in the middle of an edit writes what was typed')
    await reopen()
    // ... and what cannot be written is there again
    await click(await spotOf('#p7', 'unfinished', true))
    await editable('#p7')
    await type(' business')
    await sleep(400)
    await fs.writeFile(file, now.replace('Just Before', 'Right before'))
    await sleep(700)
    await evalTop(close)
    await sleep(500)
    check((await disk()) === now.replace('Just Before', 'Right before'), 'closing with a conflict overwrites nothing')
    await reopen()
    await waitFor(() => evalTop(`!!document.querySelector('.rht-banner:not([hidden]) button')`), 'conflict again', 5000).catch(() => null)
    await evalTop(`document.querySelector('.rht-banner button')?.click()`)
    check(await waitFor(() => evalTop(`/unfinished business/.test(document.querySelector('.rht-review')?.textContent)`), 'kept text', 3000).catch(() => false), 'and the text is there when the file is opened again')
    await evalTop(`document.querySelectorAll('.rht-review .rht-choice')[1].click()`)
    now = now.replace('unfinished<', 'unfinished business<')
    await saved(now, 'to be written after all')
    await waitFor(() => evalPage(`document.querySelector('#p7').textContent.includes('business')`), 'page after the choice')
    await sleep(300)
  }

  // ---------- links around the text, words that cannot be edited, code ----------
  const more = path.join(ROOT, 'more.html')
  let then = MORE
  const wrote = async (from, to, what) => {
    then = then.replace(from, to)
    const ok = await waitFor(async () => (await fs.readFile(more, 'utf8')) === then, what, 5000).catch(() => false)
    check(ok, what)
    if (!ok) console.log(await fs.readFile(more, 'utf8'))
  }
  await fs.writeFile(more, MORE)
  await s.show(more)
  await click(await spotOf('#cd', 'Card'))
  await editable('#cd')
  await click(await spotOf('#cd', 'text'), 2)
  await key('k', MOD)
  check(await waitFor(() => evalPage(`(() => { const f = ${UI}.activeElement; return f?.dataset.name === 'href' && f.value === '/one.html' })()`), 'link in the panel', 3000).catch(() => false), '⌘K inside a card that is a link shows that link’s address')
  await type('/two.html')
  await key('Enter')
  await wrote('/one.html', '/two.html', 'and changes it, with no link put inside a link')
  await key('Escape')
  await key('Escape')
  await click(await spotOf('#pic', 'Words'))
  const told = await waitFor(() => evalTop(`/complex structure|复杂结构/.test(document.querySelector('${T3 ? '.rht-toasts' : '#toasts'}').textContent)`), 'message', 3000).catch(() => false)
  check(told, 'a click on words that cannot be edited in place says so')
  await key('Backspace')
  await sleep(500)
  check((await fs.readFile(more, 'utf8')) === then, 'and Backspace after it deletes nothing')
  await click(await spotOf('#code', 'second', true))
  await editable('#code')
  await type('!')
  await key('Enter')
  await wrote('  second</pre>', '  second!</pre>', 'typing in code keeps its first line break and its spellings')
  check(await evalPage(`document.querySelector('#code').textContent === '\\nfirst <b> \u00a9\\n  second!'`), 'in the page as well')
  await click(await spotOf('#code', 'first'))
  await editable('#code')
  await key('ArrowUp')
  await key('ArrowUp')
  await key('Home')
  await type('<div> & more')
  await key('Enter')
  await wrote('<pre id="code">\n\n', '<pre id="code">\n&lt;div> & more\n', 'a tag typed at the very start of code is text')
  await click(await spotOf('#btn', 'Press'))
  await key('Backspace')
  await sleep(400)
  check((await fs.readFile(more, 'utf8')) === then, 'Backspace after a click on a button’s words deletes nothing')
  await click(await spotOf('#end', 'words'))
  await editable('#end')
  await key('Escape')
  await editable('#end', false)
  await key('Enter')
  await editable('#end')
  await type('.')
  await key('Enter')
  await wrote('Last words<', 'Last words.<', 'opened by key, the caret is at the end of the text')
  // what cannot be written can be had back
  await click(await spotOf('#cd', 'text', true))
  await editable('#cd')
  await type(' and')
  await evalPage(`(() => { const a = document.createElement('a'); a.href = 'https://x.y/'; a.setAttribute('data-rh-mark', ''); a.textContent = ' more'; document.querySelector('#cd').append(a) })()`)
  await key('Enter')
  const back = `document.querySelector('${TOP.undo}')`
  check(await waitFor(() => evalTop(`/not written|没有写入/.test(${back}?.parentElement.textContent)`), 'refusal', 3000).catch(() => false), 'an edit that cannot be written says so')
  check((await fs.readFile(more, 'utf8')) === then && (await html('#cd')) === 'Card text here', 'the file and the page are as they were')
  await evalTop(`${back}.click()`)
  await editable('#cd')
  check(/^Card text and/.test(await html('#cd')), `and Restore brings back what was typed (${await html('#cd')})`)
  await key('Escape')
  await editable('#cd', false)
  // ... and where its place has changed meanwhile, it goes to the clipboard
  await click(await spotOf('#cd', 'text', true))
  await editable('#cd')
  await type(' in between')
  await key('Escape')
  await editable('#cd', false)
  await evalTop(`(() => { window.__copied = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x) => void (window.__copied = x) } }) })()`)
  await evalPage(`document.querySelector('#cd').append('.')`)
  await evalTop(`${back}.click()`)
  check((await waitFor(() => evalTop('window.__copied'), 'copy', 3000).catch(() => '')) === 'Card text in between here', 'text that has no place to go back to is copied')
  await evalPage(`document.querySelector('#cd').lastChild.remove()`)
  await sleep(200)
  // a read-only file is not written past its permissions
  await fs.chmod(more, 0o444)
  await click(await spotOf('#end', 'words.', true))
  await editable('#end')
  await type('!')
  await key('Enter')
  const failed = await waitFor(() => evalTop(`/Not saved|没有保存/.test(document.querySelector('${TOP.banner}:not([hidden])')?.textContent)`), 'failure', 4000).catch(() => false)
  check(failed && (await fs.readFile(more, 'utf8')) === then, 'a read-only file is left alone, and the editor says it could not save')
  await fs.chmod(more, 0o644)
  await evalTop(`document.querySelector('${TOP.banner} button').click()`)
  await wrote('Last words.<', 'Last words.!<', 'Retry saves it once the file can be written')
  if (T3) {
    const gone = `(() => { const p = window.__panel; p.el.remove(); p.clearWatch() })()`
    const again = async () => {
      await evalTop(`document.body.append(window.__panel.el)`)
      await evalTop(`window.__panel.openFile(${JSON.stringify(ROOT)}, ${JSON.stringify(more)})`)
      await waitFor(() => evalPage(`document.readyState === 'complete' && !!document.querySelector('#end')`), 'opened again')
      await sleep(400)
    }
    await click(await spotOf('#end', 'words.!', true))
    await editable('#end')
    await type(' typed')
    await type(' to the last')
    await sleep(60) // the quickest a hand gets from the key to closing it
    await evalTop(gone)
    await wrote('Last words.!<', 'Last words.! typed to the last<', 'closing the panel right after a key keeps that key')
    await again()
    await click(await spotOf('#end', 'last', true))
    await editable('#end')
    await type(' moment')
    await evalTop(`(() => { const p = window.__panel; const { el } = p; el.remove(); document.body.append(el); p.onHostReattached() })()`)
    await wrote('to the last<', 'to the last moment<', 'moving the panel in the middle of an edit keeps what was typed')
    await waitFor(() => evalPage(`/moment$/.test(document.querySelector('#end')?.textContent)`), 'the page after the move', 5000)
    await sleep(400)
    await click(await spotOf('#end', 'words'))
    await editable('#end')
    await press('.chip')
    await press('.panel summary')
    await press('.panel [data-name="class"]')
    await key('End')
    await type(' new')
    await sleep(100)
    await evalTop(gone)
    await wrote('class="old"', 'class="old new"', 'closing the panel with a field half typed writes it')
    await again()
    await click(await spotOf('#end', 'typed'))
    await editable('#end')
    await press('.chip')
    await press('.panel summary')
    await press('.panel [data-name="title"]')
    await send('Input.imeSetComposition', { text: 'biaoti', selectionStart: 6, selectionEnd: 6 })
    await send('Input.insertText', { text: '标题' })
    await send('Input.imeSetComposition', { text: 'ming', selectionStart: 4, selectionEnd: 4 })
    await sleep(100)
    await evalTop(gone)
    await wrote('class="old new"', 'class="old new" title="标题"', 'closing it in the middle of a composition writes what was composed before')
    await again()
  }

  // ---------- a page with scripts asks first ----------
  const scripted = path.join(ROOT, 'scripted.html')
  await s.show(scripted)
  await drag('#s', 'words')
  await waitFor(barShown, 'bar on a locked page')
  const banner = () => evalTop(`!document.querySelector('${TOP.banner}').hidden && !!document.querySelector('${TOP.banner} [data-act=allow]')`)
  check(!(await banner()), 'selecting text on a page with scripts asks nothing')
  await mark('bold')
  check(await waitFor(banner, 'consent', 3000).catch(() => false), 'pressing a format asks')
  check((await fs.readFile(scripted, 'utf8')) === SCRIPTED, 'nothing is written before the answer')
  await evalTop(`document.querySelector('${TOP.banner} [data-act=allow]').click()`)
  await waitFor(() => evalPage(`!!document.querySelector('#s strong')`), 'bold after Allow', 3000).catch(() => null)
  await key('Enter')
  check(await waitFor(async () => (await fs.readFile(scripted, 'utf8')) === SCRIPTED.replace('words', '<strong>words</strong>'), 'scripted saved', 5000).catch(() => false), 'and then does what was pressed')
  await s.show(scripted)
  await click(await pointOf('#t'))
  await waitFor(banner, 'consent')
  await evalTop(`document.querySelector('${TOP.banner} [data-act=cancel]').click()`)
  await press('.chip')
  await press('.panel [data-value="center"]')
  await waitFor(banner, 'consent for a property', 3000).catch(() => null)
  await evalTop(`document.querySelector('${TOP.banner} [data-act=cancel]')?.click()`)
  await sleep(700)
  check(!(await fs.readFile(scripted, 'utf8')).includes('center'), 'a property on a locked page is not written when the answer is no')
  await click(await pointOf('#made'))
  await press('.chip')
  await waitFor(() => evalPage(`!!${UI}.querySelector('.panel .note')`), 'generated note')
  check(await evalPage(`!${UI}.querySelector('.panel [data-value]')`), 'what a script drew has no properties to change')
  await evalPage(`parent.postMessage({ rh: 1, type: 'block-edit', id: 1, loc: Number(document.querySelector('#s').getAttribute('data-rh-loc')), changes: { tag: 'h1' }, trusted: true, load: document.querySelector('script[data-rh-runtime]').getAttribute('data-rh-load') }, '*')`)
  await sleep(500)
  check(!(await fs.readFile(scripted, 'utf8')).includes('<h1'), 'a page script cannot change properties on its own')

  // ---------- 400px wide ----------
  await s.show(file)
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 700, deviceScaleFactor: 1, mobile: false })
  await waitFor(() => evalPage('innerWidth === 400'), 'narrow page')
  await sleep(300)
  await drag('#p1', 'Revenue')
  await waitFor(barShown, 'bar at 400px')
  const fits = (sel) => evalPage(`(() => { const r = ${UI}.querySelector('${sel}').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight })()`)
  check(await fits('.bar'), 'the bar fits a 400px panel')
  check(await evalPage(`(() => { const a = ${UI}.querySelector('.bar').getBoundingClientRect(); const c = ${UI}.querySelector('.chip'); if (c.hidden) return true; const b = c.getBoundingClientRect(); return !(a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) })()`), 'the bar and the label do not overlap')
  await shot('narrow-bar')
  await press('.chip')
  await control('.panel [data-value="h2"]')
  await shot('narrow-panel')
  check(await fits('.panel'), 'the panel fits too')
  check(await evalPage(`document.documentElement.scrollWidth <= innerWidth`), 'and nothing scrolls sideways')

  const real = s.errors.filter((e) => !/Failed to load resource|ERR_|net::/i.test(e))
  check(real.length === 0, `no script errors${real.length ? `: ${real.join(' | ')}` : ''}`)
} catch (e) {
  await shot('failed').catch(() => {})
  console.error(e)
  check(false, `ran to the end (${e.message})`)
} finally {
  await s.cleanup()
}
report()
