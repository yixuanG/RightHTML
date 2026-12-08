#!/usr/bin/env node
// End-to-end check in headless Chrome: the editor loads a page in the sandboxed
// preview, a click selects an element, a double-click edits its text in place,
// and the file on disk changes only inside that element. Also: the page cannot
// reach the bridge API, a ⌘L quote reaches the queue with source lines, an
// external edit reloads the page, and locate flashes the right element. Page
// scripts: a page with scripts asks before its first visual edit (Allow, Block
// scripts & edit, Run scripts); a page without is edited at once with scripts
// blocked, and another document in its frame cannot pass for it. Nothing a
// locked page sends makes the editor save, and a document that takes the
// frame's place knowing the load id cannot write (writes need the loaded
// document's own channel).
//   node scripts/smoke.mjs        (CHROME_PATH=... to pick the browser)
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX, PRODUCT_SLUG } from '../server/product.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHROME =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((p) => existsSync(p))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = 4630 + Math.floor(Math.random() * 60)
const TOKEN = 'smoke-' + Math.random().toString(36).slice(2)
const ROOT = await fs.realpath(os.tmpdir()).then((t) => path.join(t, `${PRODUCT_SLUG}-smoke-${process.pid}`))
const PROFILE = path.join(os.tmpdir(), `${PRODUCT_SLUG}-chrome-${process.pid}`)
const failures = []
const check = (ok, what) => {
  console.log(`${ok ? '✔' : '✖'} ${what}`)
  if (!ok) failures.push(what)
}

if (!CHROME) {
  console.error('smoke: Chrome not found. Set CHROME_PATH to the executable.')
  process.exit(1)
}

const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Smoke page</title>
<style>body{font:16px/1.5 sans-serif;margin:40px} .card{padding:12px;border:1px solid #ccc}</style>
</head>
<body>
<h1 id="title">Quarterly   report</h1>
<p class="lead">Revenue grew &amp; costs fell <b>12%</b> this quarter.</p>
<section class="card">
  <h2>Risks</h2>
  <ul><li>Supply delays</li><li>FX exposure</li></ul>
</section>
<a id="link" href="https://example.com/">External link</a>
<p>First <span> second</span></p>
<div id="gen"></div>
<script>
  document.getElementById('gen').innerHTML = '<p class="made">Drawn by a script</p>'
  window.__clicks = 0
  document.addEventListener('click', () => window.__clicks++)
  // a hostile page tries the bridge API
  window.__probe = Promise.all([
    fetch('http://127.0.0.1:${PORT}/api/state', { credentials: 'include' }).then((r) => r.status, () => 'blocked'),
    fetch('http://127.0.0.1:${PORT}/api/file?path=page.html', { credentials: 'include' }).then((r) => r.status, () => 'blocked'),
  ])
</script>
</body>
</html>
`.replace('\n<html', '\r\n<html')

// Parser and script copies, template clones, a shared location.
const EDGE = `<!doctype html>
<html><head><meta charset="utf-8"><title>Edge cases</title><base href="/assets/">
<style>body{font:16px/1.5 sans-serif;margin:40px} p{margin:8px 0}</style>
</head>
<body>
<p class="c1"><b class="bc">one</p><p class="c2">two</b></p>
<template id="tpl"><p class="tp">from a template</p></template>
<div id="host"></div>
<p class="orig">Original text</p>
<p class="dup">Another paragraph</p>
<p id="replaced">Text replaced by a script</p>
<p class="linkp">See <a class="rl" href="/edge.html">this page</a> now</p>
<img id="rimg" src="/edge.svg" alt="">
<img id="base-img" src="base.svg?v=2#logo" alt="">
<script src="/edge-root.js"></script>
<script>
  window.__kids = {}
  addEventListener('message', (e) => {
    if (e.data && e.data.kid) window.__kids[e.data.kid] = e.data
  })
</script>
<iframe id="kid" style="display:block;width:320px;height:120px;border:1px solid #999" srcdoc="<body style='margin:0'><button id='kb' style='display:block;width:100%;height:110px'>inline child</button><script>let n = 0; const tell = () => parent.postMessage({ kid: 'inline', clicks: n, runtime: !!window.__rhRuntime }, '*'); document.getElementById('kb').onclick = () => { n++; tell() }; tell()</script></body>"></iframe>
<iframe id="kid2" src="/edge-child.html" style="display:block;width:320px;height:120px;border:1px solid #999"></iframe>
<p><a id="away" href="/edge-child.html">Leave the file</a> <a id="offsite" href="https://example.invalid/">Off the machine</a></p>
<form id="frm" action="//127.0.0.1:9/collect" method="post"><input name="q" value="x"><button id="sendbtn">Send</button></form>
<button id="inline-handler" onclick="this.dataset.clicked = 'yes'">Inline handler</button>
<script>
  window.__violations = []
  document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(\`\${e.effectiveDirective} \${e.blockedURI}\`))
  window.__evalOk = (() => { try { return eval('1 + 1') === 2 } catch { return false } })()
</script>
<script>
  document.getElementById('host').append(document.getElementById('tpl').content.cloneNode(true))
  document.body.append(document.querySelector('p.orig').cloneNode(true))
</script>
</body>
</html>
`

const EDGE_CHILD = `<!doctype html>
<html><head><meta charset="utf-8"><title>Child</title></head>
<body style="margin:0"><button id="kb" style="display:block;width:100%;height:110px">child button</button>
<script>
  let n = 0
  const tell = () => parent.postMessage({ kid: 'served', clicks: n, runtime: !!window.__rhRuntime }, '*')
  document.getElementById('kb').addEventListener('click', () => { n++; tell() })
  tell()
</script>
</body></html>
`

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
}

async function main() {
  await fs.rm(ROOT, { recursive: true, force: true })
  await fs.mkdir(ROOT, { recursive: true })
  const file = path.join(ROOT, 'page.html')
  await fs.writeFile(file, PAGE)

  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    cwd: REPO,
    env: { ...process.env, HOME: ROOT, [BRIDGE_ENV.port]: String(PORT), [BRIDGE_ENV.root]: ROOT, [BRIDGE_ENV.token]: TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${PORT + 1}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-gpu', '--window-size=1200,900', 'about:blank'],
    { stdio: 'ignore' },
  )
  const cleanup = async () => {
    chrome.kill()
    server.kill()
    await sleep(150)
    await fs.rm(PROFILE, { recursive: true, force: true }).catch(() => {})
    await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
  }

  try {
    await new Promise((resolve, reject) => {
      server.stdout.on('data', (d) => String(d).includes(`${BRIDGE_ENV_PREFIX}_READY`) && resolve())
      server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))
      server.on('exit', (code) => reject(new Error(`server exited ${code}`)))
    })

    let ws
    for (let i = 0; i < 50 && !ws; i++) {
      await sleep(200)
      const targets = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then((r) => r.json()).catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) ws = await connect(page.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('no DevTools target')

    let id = 0
    const pending = new Map()
    const errors = []
    const frameSessions = [] // out-of-process iframes
    const deadContexts = new Set() // 'session:context' that never answered
    const contexts = new Map() // sessionId|'' -> [{id, frameId, origin}]
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
        return
      }
      const sid = msg.sessionId || ''
      if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
        frameSessions.push(msg.params.sessionId)
        void send('Runtime.enable', {}, msg.params.sessionId).catch(() => {})
      } else if (msg.method === 'Target.detachedFromTarget') {
        // a removed frame's target: calls still pending on it never get an answer
        const gone = msg.params.sessionId
        frameSessions.splice(0, frameSessions.length, ...frameSessions.filter((s) => s !== gone))
        contexts.delete(gone)
        for (const [n, p] of pending) {
          if (p.sessionId !== gone) continue
          pending.delete(n)
          p.reject(new Error('target detached'))
        }
      } else if (msg.method === 'Runtime.executionContextCreated') {
        const c = msg.params.context
        if (!contexts.has(sid)) contexts.set(sid, [])
        contexts.get(sid).push({ id: c.id, frameId: c.auxData?.frameId, isDefault: c.auxData?.isDefault, origin: c.origin })
      } else if (msg.method === 'Runtime.exceptionThrown') {
        errors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
      }
    }
    const send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const n = ++id
        pending.set(n, { resolve, reject, sessionId })
        ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }))
      })
    const evalTop = async (expr) => {
      const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
      return r.result.value
    }
    // Evaluate inside the preview page, wherever Chrome put it: the document that
    // runs the editor runtime (child frames and pages navigated to do not).
    const evalPage = async (expr) => {
      const wrapped = `(async () => window.__rhRuntime ? { v: await (${expr}) } : { skip: true })()`
      const tryCtx = async (ctx, sid) => {
        if (deadContexts.has(`${sid}:${ctx.id}`)) return null
        // a frame torn down mid-call can leave the call unanswered: skip that context from then on
        let answered = false
        const late = sleep(2000).then(() => {
          if (!answered) deadContexts.add(`${sid}:${ctx.id}`)
          return null
        })
        const call = send('Runtime.evaluate', { expression: wrapped, awaitPromise: true, returnByValue: true, contextId: ctx.id }, sid)
          .catch(() => null)
          .finally(() => (answered = true))
        const r = await Promise.race([call, late])
        if (r?.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text)
        return r && !r.result.value?.skip ? r.result.value : null
      }
      // newest first; a session can hold several frames (a page and its srcdoc child)
      for (const sid of [...frameSessions].reverse()) {
        for (const ctx of (contexts.get(sid) || []).filter((c) => c.isDefault).reverse()) {
          const got = await tryCtx(ctx, sid).catch(() => null)
          if (got) return got.v
        }
      }
      const tree = await send('Page.getFrameTree')
      const frames = []
      const walk = (t) => (t.childFrames || []).forEach((c) => (frames.push(c.frame), walk(c)))
      walk(tree.frameTree)
      for (const fr of frames) {
        const ctx = (contexts.get('') || []).filter((c) => c.frameId === fr.id && c.isDefault).pop()
        const got = ctx && (await tryCtx(ctx))
        if (got) return got.v
      }
      throw new Error('no preview context')
    }
    const waitFor = async (fn, what, ms = 8000) => {
      const end = Date.now() + ms
      for (;;) {
        try {
          const v = await fn()
          if (v) return v
        } catch {}
        if (Date.now() > end) throw new Error(`timed out: ${what}`)
        await sleep(100)
      }
    }
    // Page coordinates of an element inside the preview, in the top window.
    const pointOf = async (selector) => {
      const frame = await evalTop(`(() => { const r = document.querySelector('#page').getBoundingClientRect(); return { x: r.left, y: r.top } })()`)
      const r = await evalPage(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 } })()`)
      return { x: frame.x + r.x, y: frame.y + r.y }
    }
    const mouse = async (type, p, clickCount = 1) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount })
    const click = async (p, count = 1) => {
      await mouse('mouseMoved', p)
      for (let i = 1; i <= count; i++) {
        await mouse('mousePressed', p, i)
        await mouse('mouseReleased', p, i)
      }
    }
    const key = async (k, modifiers = 0) => {
      const code = k.length === 1 ? `Key${k.toUpperCase()}` : k
      const text = k === 'Enter' ? '\r' : k.length === 1 && !modifiers ? k : undefined
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, text, windowsVirtualKeyCode: k === 'Enter' ? 13 : k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers })
    }
    const MOD = process.platform === 'darwin' ? 4 : 2

    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?t=${TOKEN}&file=${encodeURIComponent(file)}` })
    await waitFor(() => evalTop(`!!document.querySelector('#page')`), 'editor iframe')
    await waitFor(() => evalPage(`!!document.querySelector('[data-rh-loc]') && document.readyState === 'complete'`), 'instrumented page')

    // 1. sandbox: the page cannot use the bridge
    const probe = await evalPage('window.__probe')
    check(probe.every((s) => s === 'blocked' || s === 401 || s === 403), `page scripts cannot reach the bridge API (${probe.join(', ')})`)
    check(await evalPage(`(() => { try { return parent.document && false } catch { return true } })()`), 'page cannot read the editor document')

    // 2. click selects and does not reach the page's own handlers or follow links
    await click(await pointOf('#link'))
    await sleep(200)
    check((await evalPage('window.__clicks')) === 0, 'edit mode keeps clicks from the page handlers')
    check((await evalPage('location.href')).includes('/f/'), 'a link click does not navigate in edit mode')
    const sel = await waitFor(() => evalTop(`(() => { const s = document.querySelector('#selinfo'); return !s.hidden && s.textContent })()`), 'selection info')
    check(/^a#link/.test(sel) && /\d/.test(sel), `selection shows element and lines (${sel})`)

    // 3. a page that runs scripts: the first click on editable text asks before
    // any visual edit, and a commit the page posts meanwhile is not written;
    // Allow starts the edit right away. Then it edits text in place; only that
    // element changes on disk.
    const banner = () => evalTop(`(() => { const b = document.querySelector('#banner'); return b.hidden ? null : { text: b.textContent, acts: [...b.querySelectorAll('button')].map((x) => x.dataset.act).join() } })()`)
    const answer = async (act) => {
      await waitFor(() => evalTop(`!!document.querySelector('#banner:not([hidden]) [data-act="${act}"]')`), `banner button ${act}`, 3000)
      await evalTop(`document.querySelector('#banner [data-act="${act}"]').click()`)
    }
    // what a page script can post: it reads this load's id like the runtime does
    const postAsPage = (msg) => evalPage(`parent.postMessage({ ...${JSON.stringify(msg)}, load: document.querySelector('script[data-rh-runtime]')?.getAttribute('data-rh-load') }, '*')`)
    check(await evalTop('window.__mir.app.scripted === true && window.__mir.app.noScripts === false'), 'a page with scripts is shown with them running')
    await click(await pointOf('p.lead'))
    const asked = await waitFor(banner, 'consent question', 3000).catch(() => null)
    check(asked?.acts === 'cancel,block,allow' && asked.text.includes('page.html'), `the first click on a page with scripts asks first (${asked?.text})`)
    check(!(await evalPage(`document.querySelector('p.lead').isContentEditable`)), 'no edit starts before the answer')
    const leadLoc = Number(await evalPage(`document.querySelector('p.lead').getAttribute('data-rh-loc')`))
    await postAsPage({ rh: 1, type: 'edit-commit', loc: leadLoc, items: [{ kind: 'text', value: 'Forged before consent' }], trusted: true })
    await sleep(500)
    check((await fs.readFile(file, 'utf8')) === PAGE, 'a commit a page script posts before consent is not written')
    await answer('allow')
    await waitFor(() => evalPage(`document.querySelector('p.lead').isContentEditable`), 'edit mode on p.lead')
    check(await evalTop(`document.querySelector('#banner').hidden`), 'Allow takes the question down and starts the edit')
    // Single-click caret placement: caret landed inside the clicked word (not jumped to the end of p.lead)
    const caretAfterAllow = await evalPage(`(() => { const p = document.querySelector('p.lead'); const s = getSelection(); return { inside: p.contains(s.anchorNode), atEnd: s.anchorNode === p.lastChild && s.anchorOffset === p.lastChild.length } })()`)
    check(caretAfterAllow.inside && !caretAfterAllow.atEnd, `single-click places caret at click point instead of jumping to end (${JSON.stringify(caretAfterAllow)})`)
    await evalPage(`(() => { const p = document.querySelector('p.lead'); const t = p.firstChild; const s = getSelection(); const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 7); s.removeAllRanges(); s.addRange(r); })()`)
    await send('Input.insertText', { text: 'Profit' })
    await key('Enter')
    const expected = PAGE.replace('<p class="lead">Revenue grew &amp; costs fell', '<p class="lead">Profit grew &amp; costs fell')
    await waitFor(async () => (await fs.readFile(file, 'utf8')) === expected, 'autosave of the text edit', 6000).then(
      () => check(true, 'text edit saved; every other byte unchanged (entity &amp; and <b> kept)'),
      async () => check(false, `text edit saved exactly; got diff near: ${JSON.stringify((await fs.readFile(file, 'utf8')).slice(200, 320))}`),
    )
    check((await evalPage(`document.querySelector('p.lead').getAttribute('data-rh-loc')`)) !== null, 'edited element keeps its location')
    // locations after the edit moved with it
    const h2loc = Number(await evalPage(`document.querySelector('section h2').getAttribute('data-rh-loc')`))
    check((await fs.readFile(file, 'utf8')).startsWith('<h2>', h2loc), 'later elements were re-located after the edit')

    // Single-clicking an inline <b> inside <p.lead> opens the enclosing <p.lead> for editing
    await click(await pointOf('p.lead b'))
    await waitFor(() => evalPage(`document.querySelector('p.lead').isContentEditable`), 'inline click opens enclosing block')
    check(await evalPage(`document.querySelector('p.lead').isContentEditable`), 'single-clicking inline <b> opens its enclosing text-editable <p>')
    await key('Escape')

    // Saving from inside a single-click visual edit writes the active draft immediately.
    await click(await pointOf('h1'))
    await waitFor(() => evalPage(`document.querySelector('h1').isContentEditable`), 'title edit for manual save')
    await evalPage(`(() => { const h = document.querySelector('h1'); const r = document.createRange(); r.selectNodeContents(h); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`)
    await send('Input.insertText', { text: ' revised' })
    await key('s', MOD)
    const manualSave = expected.replace('Quarterly   report', 'Quarterly   report revised')
    check(await waitFor(async () => (await fs.readFile(file, 'utf8')) === manualSave, 'manual save of active visual edit', 1000).catch(() => false), '⌘S saves an active visual draft')
    await key('Escape')

    // 4. script-generated content cannot be edited: single-click is silent, double-click explains
    await evalTop(`window.__clickToasts = []; new MutationObserver((rs) => rs.forEach((r) => r.addedNodes.forEach((n) => window.__clickToasts.push(n.textContent)))).observe(document.querySelector('#toasts'), { childList: true })`)
    await click(await pointOf('p.made'))
    await sleep(250)
    check(!(await evalPage(`document.querySelector('p.made').isContentEditable`)) && (await evalTop('window.__clickToasts.length')) === 0, 'single-clicking generated content selects silently without toast')
    await click(await pointOf('p.made'), 2)
    await sleep(300)
    check(!(await evalPage(`document.querySelector('p.made').isContentEditable`)), 'generated content is not editable')

    // 5. ⌘L quote of the selected element
    await click(await pointOf('section h2'))
    await sleep(150)
    await key('l', MOD)
    await waitFor(() => evalTop(`!!document.querySelector('.qp textarea')`), 'quote popover')
    const unsubmitted = await fetch(`http://127.0.0.1:${PORT}/api/quotes/pending`, { headers: { 'x-righthtml-token': TOKEN } }).then((x) => x.json())
    check(unsubmitted.quotes.length === 0, 'opening the quote popover does not queue a passage')
    await evalTop(`(() => { const t = document.querySelector('.qp textarea'); t.value = 'Rename this'; t.dispatchEvent(new Event('input')) })()`)
    await evalTop(`document.querySelector('.qp .primary').click()`)
    const quotes = await waitFor(async () => {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/quotes/pending`, { headers: { 'x-righthtml-token': TOKEN } }).then((x) => x.json())
      return r.quotes?.length ? r.quotes : null
    }, 'queued quote')
    const q = quotes[0]
    const h2line = (await fs.readFile(file, 'utf8')).split('\n').findIndex((l) => l.includes('<h2>Risks</h2>')) + 1
    check(q.text === '<h2>Risks</h2>' && q.lines === String(h2line) && q.prompt === 'Rename this', `quote carries source markup and lines (${q.text} @ ${q.lines})`)

    // 6. an external edit reloads the page
    const now = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, now.replace('External link', 'Changed outside'))
    await waitFor(() => evalPage(`document.querySelector('#link')?.textContent === 'Changed outside'`), 'reload after external edit', 6000).then(
      () => check(true, 'external edit shows in the page'),
      () => check(false, 'external edit shows in the page'),
    )

    // 7. locate by text flashes the element
    await fetch(`http://127.0.0.1:${PORT}/api/locate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-righthtml': '1', 'x-righthtml-token': TOKEN },
      body: JSON.stringify({ path: file, text: 'FX exposure' }),
    })
    await waitFor(() => evalTop(`document.querySelector('#selinfo')?.textContent`), 'locate', 3000).catch(() => null)
    const flashed = await waitFor(() => evalPage(`(() => { const o = document.querySelector('rh-overlay'); return o && o.shadowRoot.querySelector('.flash') ? true : false })()`), 'flash', 3000).catch(() => false)
    check(flashed, 'locate flashes the passage')

    // 8. source mode round trip keeps bytes
    const before = await fs.readFile(file, 'utf8')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await waitFor(() => evalTop(`!!document.querySelector('#source .cm-editor')`), 'source editor')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await sleep(500)
    check((await fs.readFile(file, 'utf8')) === before, 'opening and closing source mode changes nothing')

    await waitFor(() => evalPage(`!document.querySelector('rh-overlay')?.shadowRoot.querySelector('.flash')`), 'previous locate flash cleared')
    await fetch(`http://127.0.0.1:${PORT}/api/locate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-righthtml': '1', 'x-righthtml-token': TOKEN },
      body: JSON.stringify({ path: file, text: 'First second' }),
    })
    const inlineMatch = await waitFor(() => evalPage(`!!document.querySelector('rh-overlay')?.shadowRoot.querySelector('.flash')`), 'inline text locate', 2000).catch(() => false)
    check(inlineMatch, 'locate matches rendered whitespace across inline elements')

    // Both models must address the same element even when source lines use CRLF.
    await click(await pointOf('section h2'))
    await waitFor(() => evalTop(`document.querySelector('#selinfo').textContent.startsWith('h2 ')`), 'h2 selection')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await send('Input.insertText', { text: '<!-- reviewed -->' })
    await key('s', MOD)
    const sourceEdited = before.replace('<h2>Risks', '<!-- reviewed --><h2>Risks')
    await waitFor(async () => (await fs.readFile(file, 'utf8')) !== before, 'source edit written')
    check((await fs.readFile(file, 'utf8')) === sourceEdited, 'source edit maps the preview selection and preserves mixed line endings')

    // Let the server finish a force-save while the browser is still waiting for its response.
    await evalTop(`(() => {
      const fetchNow = window.fetch
      window.fetch = async (url, init) => {
        const response = await fetchNow(url, init)
        if (init?.method !== 'PUT' || !JSON.parse(init.body).force) return response
        return new Promise((resolve) => { window.releaseForceSave = () => resolve(response) })
      }
    })()`)
    await send('Input.insertText', { text: '<!-- local draft -->' })
    await fs.writeFile(file, sourceEdited.replace('Changed outside', 'First external change'))
    await waitFor(() => evalTop(`!!document.querySelector('#banner:not([hidden]) button.primary')`), 'initial conflict')
    await evalTop(`document.querySelector('#banner button.primary').click()`)
    await waitFor(() => evalTop(`!!window.releaseForceSave`), 'force-save response held')
    await evalTop(`(() => {
      window.bannerUpdated = false
      new MutationObserver(() => { window.bannerUpdated = true }).observe(document.querySelector('#banner'), { childList: true })
    })()`)
    await fs.writeFile(file, sourceEdited.replace('Changed outside', 'Second external change'))
    await waitFor(() => evalTop(`window.bannerUpdated`), 'new conflict during force-save')
    await evalTop(`window.releaseForceSave()`)
    await waitFor(() => evalTop(`document.querySelector('#status').classList.contains('ok')`), 'force-save response processed')
    check(await evalTop(`!document.querySelector('#banner').hidden`), 'a force-save response preserves a newer external conflict')

    await evalTop(`document.querySelector('#btn-files').click()`)
    await waitFor(() => evalTop(`!!document.querySelector('.pick-item')`), 'file picker loaded')
    await send('Input.insertText', { text: 'new-page.htm' })
    const createOption = await evalTop(`!!document.querySelector('.pick-item.create')`)
    if (createOption) await evalTop(`document.querySelector('.pick-item.create').click()`)
    const fileCreated = createOption && await waitFor(async () => {
      return fs.stat(path.join(ROOT, 'new-page.htm')).then((st) => st.isFile(), () => false)
    }, 'new HTML file created', 2000).catch(() => false)
    check(fileCreated, 'the file picker creates a new HTML document')
    if (fileCreated) {
      await waitFor(() => evalTop(`document.querySelector('#fname').textContent === 'new-page.htm'`), 'new document opened')
      await evalTop(`document.querySelector('#source .cm-content').focus()`)
      await key('z', MOD)
      const created = (await fs.readFile(path.join(ROOT, 'new-page.htm'), 'utf8')).replace(/\n/g, '')
      check(await evalTop(`document.querySelector('#source .cm-content').textContent`) === created, 'undo cannot copy the previous file into a new document')
    }

    // 8b. an edit typed in source mode shows in the preview when switching back
    if (await evalTop(`!document.querySelector('#source').hidden`)) await evalTop(`document.querySelector('#btn-source').click()`)
    await fetch(`http://127.0.0.1:${PORT}/api/current`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-righthtml': '1', 'x-righthtml-token': TOKEN }, body: JSON.stringify({ path: file }) })
    await waitFor(() => evalTop(`document.querySelector('#fname').textContent === 'page.html' && document.querySelector('#source').hidden`), 'back on page.html in preview')
    await waitFor(() => evalPage(`document.readyState === 'complete' && !!document.querySelector('section h2')`), 'page.html preview ready')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await waitFor(() => evalTop(`!!document.querySelector('#source .cm-content') && !document.querySelector('#source').hidden`), 'source shown again')
    await evalTop(`document.querySelector('#source .cm-content').focus()`)
    await send('Input.insertText', { text: 'ZZQ' })
    const holdSourceSave = () => evalTop(`(() => {
      const fetchNow = window.fetch
      window.releaseSourceSave = null
      window.fetch = (url, init) => {
        if (init?.method !== 'PUT') return fetchNow(url, init)
        window.fetch = fetchNow
        return new Promise((resolve) => { window.releaseSourceSave = () => resolve(fetchNow(url, init)) })
      }
    })()`)
    await holdSourceSave()
    await evalTop(`(() => {
      if (document.querySelector('#outline').hidden) document.querySelector('#btn-outline').click()
      document.querySelector('#outline .ol-item').click()
    })()`)
    await waitFor(() => evalTop(`!!window.releaseSourceSave`), 'source save held')
    check(await evalTop(`document.querySelector('#editor').hidden`), 'the previous preview stays hidden while a source save is pending')
    await evalTop(`window.releaseSourceSave()`)
    await waitFor(() => evalPage(`document.body.textContent.includes('ZZQ')`), 'preview shows the source edit', 6000).then(
      () => check(true, 'a source-mode edit shows in the preview after switching back'),
      () => check(false, 'a source-mode edit shows in the preview after switching back'),
    )
    await waitFor(async () => (await fs.readFile(file, 'utf8')).includes('ZZQ'), 'source edit saved', 4000).catch(() => null)
    check(await waitFor(() => evalPage(`document.querySelector('rh-overlay').shadowRoot.querySelector('.tag.s').textContent.startsWith('h1')`), 'outline selects the heading in the refreshed preview', 4000).catch(() => false), 'an outline click selects its heading after the source save')
    await sleep(800)

    await evalTop(`document.querySelector('#btn-source').click()`)
    await send('Input.insertText', { text: '<!-- keep local -->' })
    const syncedSource = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, syncedSource.replace('id="title"', 'id="disk-title"'))
    await waitFor(() => evalTop(`!document.querySelector('#banner').hidden`), 'source edit conflict')
    await holdSourceSave()
    await evalTop(`document.querySelector('#btn-source').click()`)
    await waitFor(() => evalTop(`window.releaseSourceSave`), 'source conflict save held')
    await evalTop(`window.releaseSourceSave()`)
    await waitFor(() => evalTop(`document.querySelector('#status').classList.contains('err')`), 'source conflict response')
    check(await evalTop(`!document.querySelector('#source').hidden && document.querySelector('#source .cm-content').textContent.includes('keep local')`), 'a source conflict keeps the draft visible in source mode')
    await evalTop(`([...document.querySelectorAll('#banner button')][1]).click()`)
    await waitFor(() => evalTop(`document.querySelector('#banner').hidden`), 'disk version accepted')
    if (await evalTop(`!document.querySelector('#source').hidden`)) await evalTop(`document.querySelector('#btn-source').click()`)

    // 8d. copies: parser-made and script-made copies carry no location; an
    // element whose location is shared is never edited
    const edgeFile = path.join(ROOT, 'edge.html')
    await fs.writeFile(edgeFile, EDGE)
    await fs.writeFile(path.join(ROOT, 'edge-root.js'), 'window.__rootScript = true')
    await fs.writeFile(path.join(ROOT, 'edge-child.html'), EDGE_CHILD)
    await fs.writeFile(path.join(ROOT, 'edge.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>')
    await fs.mkdir(path.join(ROOT, 'assets'))
    await fs.copyFile(path.join(ROOT, 'edge.svg'), path.join(ROOT, 'assets', 'base.svg'))
    const openFile = async (abs, name) => {
      await fetch(`http://127.0.0.1:${PORT}/api/current`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-righthtml': '1', 'x-righthtml-token': TOKEN }, body: JSON.stringify({ path: abs }) })
      await waitFor(() => evalTop(`document.querySelector('#fname').textContent === ${JSON.stringify(name)} && document.querySelector('#source').hidden`), `${name} open`)
    }
    await openFile(edgeFile, 'edge.html')
    await waitFor(() => evalPage(`document.title === 'Edge cases' && document.readyState === 'complete'`), 'edge page ready')
    const bold = await evalPage(`[...document.querySelectorAll('b.bc')].map((b) => b.hasAttribute('data-rh-loc'))`)
    check(JSON.stringify(bold) === '[true,false]', `a parser-made copy has no location, its original keeps it (${JSON.stringify(bold)})`)
    check(await evalPage(`!!document.querySelector('p.tp') && !document.querySelector('p.tp').hasAttribute('data-rh-loc')`), 'content cloned from a <template> has no location')
    const origs = await evalPage(`[...document.querySelectorAll('p.orig')].map((p) => p.hasAttribute('data-rh-loc'))`)
    check(JSON.stringify(origs) === '[true,false]', `a script-made clone has no location, the original keeps it (${JSON.stringify(origs)})`)
    const editable = () => evalPage(`[...document.querySelectorAll('p.orig, p.dup')].map((p) => p.isContentEditable)`)
    await click(await pointOf('p.orig ~ p.orig'), 2)
    await sleep(400)
    check(JSON.stringify(await editable()) === '[false,false,false]', 'double-clicking a clone edits neither it nor its original')
    await click(await pointOf('p.orig'), 2)
    await answer('allow') // edge.html runs scripts too: allowed once for the file
    await waitFor(async () => (await editable())[0], 'edit on the original', 3000).then(
      () => check(true, 'the original stays editable'),
      () => check(false, 'the original stays editable'),
    )
    await key('Escape')
    await waitFor(async () => !(await editable())[0], 'edit cancelled', 3000).catch(() => null)
    await evalPage(`document.querySelector('p.dup').setAttribute('data-rh-loc', document.querySelector('p.orig').getAttribute('data-rh-loc'))`)
    await click(await pointOf('p.orig'), 2)
    await sleep(400)
    check(!(await editable()).some(Boolean), 'an element whose location is shared is not edited')
    check((await fs.readFile(edgeFile, 'utf8')) === EDGE, 'the edge page is unchanged on disk')
    await evalPage(`(() => { const p = document.getElementById('replaced'); p.replaceWith(p.cloneNode(true)) })()`)
    check(await evalPage(`!document.getElementById('replaced').hasAttribute('data-rh-loc')`), 'a replacement clone stays quote-only after the original is removed')

    // 8e. root-relative URLs ("/x") resolve under the workspace root
    check(await evalPage('window.__rootScript === true'), 'a root-relative <script src="/…"> loads')
    check(await evalPage(`(() => { const i = document.getElementById('rimg'); return i.complete && i.naturalWidth > 0 })()`), 'a root-relative <img src="/…"> loads')
    check(await evalPage(`document.getElementById('base-img').naturalWidth > 0`), 'a rebased <base> resolves a relative image with a query and hash')
    const capPath = new URL(await evalPage('location.href')).pathname.split('/').slice(0, 3).join('/') // /<cap>/f
    await click(await pointOf('p.linkp'))
    await waitFor(() => evalPage(`document.querySelector('p.linkp').isContentEditable`), 'edit on p.linkp')
    await send('Input.insertText', { text: 'cancel this' })
    await key('Escape')
    check(await evalPage(`document.querySelector('p.linkp').textContent === 'See this page now' && document.querySelector('a.rl').hasAttribute('data-rh-loc')`), 'cancelling restores the original inline link and its location')
    await click(await pointOf('p.linkp'))
    await waitFor(() => evalPage(`document.querySelector('p.linkp').isContentEditable`), 'edit after cancellation')
    await evalPage(`(() => { const t = document.querySelector('p.linkp').firstChild; const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, 3); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
    await send('Input.insertText', { text: 'Read' })
    await key('Enter')
    const linkEdited = EDGE.replace('<p class="linkp">See <a', '<p class="linkp">Read <a')
    await waitFor(async () => (await fs.readFile(edgeFile, 'utf8')) === linkEdited, 'link paragraph saved', 6000).then(
      () => check(true, 'the edit around a root-relative link saved only the text'),
      () => check(false, 'the edit around a root-relative link saved only the text'),
    )
    const href = await evalPage(`document.querySelector('a.rl').getAttribute('href')`)
    check(href.startsWith(`${capPath}/`) && href.endsWith('/edge.html'), `the link in the edited text stays rebased (${href})`)

    // 8f. child frames: in edit mode a click selects the frame element and never
    // reaches the child page; in interact mode the child works; a page the
    // preview navigates to is not edited
    const kids = () => evalPage('window.__kids')
    await waitFor(async () => (await kids()).inline, 'inline child frame loaded')
    await waitFor(async () => (await kids()).served, 'served child frame loaded', 4000).then(
      () => check(true, 'a preview page nested in the page loads'),
      () => check(false, 'a preview page nested in the page loads'),
    )
    check((await kids()).served?.runtime === false, 'a nested preview page runs no editor runtime')
    check((await kids()).inline?.runtime === false, 'a srcdoc child runs no editor runtime')
    check(await evalPage(`(() => {
      const child = document.createElement('iframe')
      child.hidden = true
      document.body.append(child)
      const blank = child.contentWindow && !child.contentDocument?.querySelector('[data-rh-runtime]')
      child.remove()
      return blank
    })()`) && !(await evalTop('window.__mir.app.pageAway')), 'an about:blank child does not replace the editor preview')
    await click(await pointOf('#kid'))
    await sleep(300)
    check((await kids()).inline.clicks === 0, 'edit mode keeps clicks out of child frames')
    const kidSel = await evalTop(`document.querySelector('#selinfo').textContent`)
    check(/^iframe#kid\b/.test(kidSel) && /\d/.test(kidSel), `a click on a child frame selects the frame element (${kidSel})`)
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalTop(`document.querySelector('#btn-mode').getAttribute('aria-pressed') === 'true'`), 'interact mode')
    await sleep(200)
    await click(await pointOf('#kid'))
    await click(await pointOf('#kid2'))
    await waitFor(async () => (await kids()).inline.clicks === 1 && (await kids()).served?.clicks === 1, 'child clicks in interact mode', 3000).then(
      () => check(true, 'interact mode lets clicks into child frames'),
      () => check(false, 'interact mode lets clicks into child frames'),
    )
    await click(await pointOf('#away'))
    await sleep(1500) // let the navigation finish: a context torn down mid-way also fails to evaluate
    const runtimeAway = await evalPage('document.title').catch(() => null)
    check(runtimeAway === null, `a page the preview navigates to runs no editor runtime (${runtimeAway})`)
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalPage(`document.title === 'Edge cases' && document.readyState === 'complete'`), 'back on the file', 6000).then(
      () => check(true, 'back to edit mode reloads the open file in the preview'),
      () => check(false, 'back to edit mode reloads the open file in the preview'),
    )

    // 8g. the page's CSP: inline scripts, eval, data:, https: and this machine
    // load; plain http from elsewhere, form submission (even to this machine)
    // and navigating the preview off the machine do not (example.invalid never
    // resolves anyway)
    check(await evalPage('window.__evalOk === true'), 'eval and inline scripts run under the page CSP')
    await evalPage(`(() => { for (const u of ['http://example.invalid/x.png', 'https://127.0.0.1:9/x.png', 'data:image/gif;base64,R0lGODlhAQABAAAAACw=']) new Image().src = u })()`)
    await sleep(400)
    const imgViolations = (await evalPage('window.__violations')).filter((v) => v.startsWith('img-src'))
    check(imgViolations.length === 1 && imgViolations[0].startsWith('img-src http://example.invalid'), `only the plain-http image from another host is blocked (${imgViolations.join(', ') || 'none'})`)
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalTop(`document.querySelector('#btn-mode').getAttribute('aria-pressed') === 'true'`), 'interact mode for CSP')
    await sleep(200)
    await click(await pointOf('#inline-handler'))
    check(await evalPage(`document.getElementById('inline-handler').dataset.clicked === 'yes'`), 'the preview CSP allows an inline handler in interact mode')
    await click(await pointOf('#sendbtn'))
    await sleep(800)
    const afterSubmit = await evalPage(`[document.title, window.__violations.filter((v) => v.startsWith('form-action'))]`).catch(() => null)
    check(afterSubmit?.[0] === 'Edge cases' && afterSubmit[1].length === 1, `a form submission is blocked and the page stays (${JSON.stringify(afterSubmit)})`)
    await evalTop(`(() => { window.__shellViolations = []; document.addEventListener('securitypolicyviolation', (e) => window.__shellViolations.push(\`\${e.effectiveDirective} \${e.blockedURI}\`)) })()`)
    await click(await pointOf('#offsite'))
    await waitFor(() => evalTop(`window.__shellViolations.some((v) => v.startsWith('frame-src https://example.invalid'))`), 'frame-src violation', 4000).then(
      () => check(true, 'the preview cannot be navigated off the machine'),
      async () => check(false, `the preview cannot be navigated off the machine (${JSON.stringify(await evalTop('window.__shellViolations'))})`),
    )
    await sleep(800) // the blocked navigation leaves an error page: the editor sees the file is gone
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalPage(`document.title === 'Edge cases' && document.readyState === 'complete'`), 'back on the file after offsite', 6000).catch(() => null)
    await openFile(file, 'page.html')

    // 8c. a visual edit being typed survives an external change (conflict, not reload)
    await waitFor(() => evalPage(`!!document.querySelector('ul li')`), 'page ready for draft test')
    await click(await pointOf('ul li'))
    await waitFor(() => evalPage(`document.querySelector('ul li').isContentEditable`), 'draft edit started')
    await send('Input.insertText', { text: 'DRAFT ' })
    await sleep(200)
    const onDisk = await fs.readFile(file, 'utf8')
    await fs.writeFile(file, onDisk.replace('</body>', '<!-- outside -->\n</body>'))
    await waitFor(() => evalTop(`!document.querySelector('#banner').hidden`), 'conflict bar for the draft', 5000).then(
      () => check(true, 'an external change while typing shows a conflict instead of reloading'),
      () => check(false, 'an external change while typing shows a conflict instead of reloading'),
    )
    check(await evalPage(`(document.querySelector('ul li')?.textContent || '').includes('DRAFT')`).catch(() => false), 'the typed draft is still in the page')
    await key('Escape')
    await evalTop(`document.querySelectorAll('#banner button')[1].click()`)
    await waitFor(() => evalTop(`document.querySelector('#banner').hidden`), 'external revision accepted')
    await waitFor(() => evalPage(`document.readyState === 'complete' && !!document.querySelector('ul li')`), 'external revision preview ready')

    await click(await pointOf('ul li:first-child'))
    await waitFor(() => evalPage(`document.querySelector('ul li').isContentEditable`), 'active edit to quote')
    await evalPage(`(() => { const li = document.querySelector('ul li'); const r = document.createRange(); r.selectNodeContents(li); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`)
    await send('Input.insertText', { text: ' quoted' })
    await key('l', MOD)
    await waitFor(() => evalTop(`!!document.querySelector('.qp-text')`), 'quote opened from an active edit')
    check(await evalTop(`document.querySelector('.qp-text').textContent.includes('<li>Supply delays quoted</li>')`), '⌘L quotes the text just typed in the visual edit')
    await key('Escape')

    // Text selected inside an open edit + ⌘L produces a text quote with narrowed lines (not the whole element)
    await click(await pointOf('ul li:first-child'))
    await waitFor(() => evalPage(`document.querySelector('ul li').isContentEditable`), 'open edit for text selection quote')
    await evalPage(`(() => { const t = document.querySelector('ul li').firstChild; const r = document.createRange(); r.setStart(t, 7); r.setEnd(t, 13); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`)
    await key('l', MOD)
    await waitFor(() => evalTop(`!!document.querySelector('.qp-text')`), 'text quote from inside open edit')
    check(await evalTop(`document.querySelector('.qp-text').textContent.trim() === 'delays'`), '⌘L inside an open edit with selected text quotes the selected text')
    await key('Escape')

    await click(await pointOf('ul li:first-child'))
    await waitFor(() => evalPage(`document.querySelector('ul li').isContentEditable`), 'active edit to quote from the toolbar')
    await evalPage(`(() => { const li = document.querySelector('ul li'); const r = document.createRange(); r.selectNodeContents(li); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`)
    await send('Input.insertText', { text: ' twice' })
    const btnQuotePt = await evalTop(`(() => { const r = document.querySelector('#btn-quote').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 } })()`)
    await click(btnQuotePt)
    await waitFor(() => evalTop(`!!document.querySelector('.qp-text')`), 'toolbar quote opened from an active edit')
    check(await evalTop(`document.querySelector('.qp-text').textContent.includes('<li>Supply delays quoted twice</li>')`), 'the quote button commits the draft before building the quote')
    await key('Escape')

    await click(await pointOf('ul li:last-child'))
    await waitFor(() => evalPage(`document.querySelector('ul li:last-child').isContentEditable`), 'active edit before switching tabs')
    await evalPage(`(() => { const li = document.querySelector('ul li:last-child'); const r = document.createRange(); r.selectNodeContents(li); r.collapse(false); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`)
    await send('Input.insertText', { text: ' on tab switch' })
    const edgeTab = await evalTop(`(() => {
      const tab = [...document.querySelectorAll('#tabs .tab-name')].find((b) => b.textContent === 'edge.html')
      const r = tab.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    await click(edgeTab)
    await waitFor(() => evalTop(`document.querySelector('#fname').textContent === 'edge.html'`), 'tab switches after visual edit', 4000).catch(() => false)
    check(await evalTop(`document.querySelector('#fname').textContent === 'edge.html'`) && (await fs.readFile(file, 'utf8')).includes('<li>FX exposure on tab switch</li>'), 'clicking another tab saves the active visual draft before switching')

    // 9. the file changes between the editor's read and the preview's: the page
    // names the revision it was served, and the editor reads the file again
    const raceFile = path.join(ROOT, 'race.html')
    const RACE_A = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Race</title></head>\n<body>\n<p id="r1">First</p>\n<p id="r2">Second</p>\n</body></html>\n'
    const RACE_B = RACE_A.replace('<p id="r1">First</p>', '<p id="r0">Inserted before</p>\n<p id="r1">First, changed</p>')
    await fs.writeFile(raceFile, RACE_A)
    await evalTop(`(() => {
      const fetchNow = window.fetch
      window.raceHeld = false
      window.fetch = async (url, init) => {
        const response = await fetchNow(url, init)
        if (init?.method || !String(url).startsWith('/api/file?') || !String(url).includes('race.html')) return response
        window.fetch = fetchNow
        window.raceHeld = true
        await new Promise((resolve) => { window.releaseRace = resolve })
        return response
      }
    })()`)
    await fetch(`http://127.0.0.1:${PORT}/api/current`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-righthtml': '1', 'x-righthtml-token': TOKEN }, body: JSON.stringify({ path: raceFile }) })
    await waitFor(() => evalTop('window.raceHeld'), 'editor read of race.html held')
    await fs.writeFile(raceFile, RACE_B)
    await sleep(800) // past the watcher's debounce: its event goes to the previous file's stream
    await evalTop('window.releaseRace()')
    await waitFor(() => evalPage(`document.title === 'Race' && !!document.getElementById('r0')`), 'race page shows the newer revision')
    check(
      await waitFor(() => evalTop(`window.__mir.app.text === ${JSON.stringify(RACE_B)}`), 'editor text realigned', 4000).catch(() => false),
      'a write between the editor’s read and the preview’s load: the editor re-reads the revision the page shows',
    )
    const editText = async (selector, text, { keyboard = false } = {}) => {
      await waitFor(() => evalPage(`document.readyState === 'complete' && !!document.querySelector(${JSON.stringify(selector)})`), `${selector} ready`)
      await click(await pointOf(selector))
      await waitFor(() => evalPage(`document.querySelector(${JSON.stringify(selector)}).isContentEditable`), `edit on ${selector}`, 3000)
      if (keyboard) {
        // Exit the single-click edit while keeping selection, then reopen via Enter.
        await key('Escape')
        await waitFor(() => evalPage(`!document.querySelector(${JSON.stringify(selector)}).isContentEditable`), `exit edit on ${selector}`, 2000)
        await key('Enter')
        await waitFor(() => evalPage(`document.querySelector(${JSON.stringify(selector)}).isContentEditable`), `reopen edit via Enter on ${selector}`, 3000)
      }
      await evalPage(`(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector(${JSON.stringify(selector)})); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
      await send('Input.insertText', { text })
      await key('Enter')
    }
    const disk = (f) => fs.readFile(f, 'utf8')
    const RACE_EDITED = RACE_B.replace('>Second<', '>Second, edited<')
    await editText('#r2', 'Second, edited', { keyboard: true })
    check(await waitFor(async () => (await disk(raceFile)) === RACE_EDITED, 'edit after realign saved', 4000).catch(() => false), 'after re-reading, an edit started with Enter saves to the right element')

    // 10. every visual edit can be undone from the toast it shows (even while an untyped edit is open on another block)
    const undoToast = () => evalTop(`(() => { const t = document.querySelector('#toasts .toast.undo'); return t ? t.textContent : null })()`)
    const shown = await waitFor(undoToast, 'undo toast', 2000).catch(() => null)
    check(!!shown && shown.includes('<p>'), `a visual edit shows an undo toast naming the element (${shown})`)
    // Open an untyped edit on #r1, press ArrowRight (non-mutating navigation key), then click Undo:
    // it must still close the untyped edit cleanly (never leaving an orphaned edit on #r1) and undo #r2.
    await click(await pointOf('#r1'))
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'untyped edit open before undo')
    await key('ArrowRight')
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    check(await waitFor(async () => (await disk(raceFile)) === RACE_B, 'undo saved', 4000).catch(() => false), 'undo restores and saves the text from before the edit (even after ArrowRight in an untyped edit)')
    check(await waitFor(() => evalPage(`!document.getElementById('r1').isContentEditable && document.getElementById('r2').textContent === 'Second'`), 'undo closed untyped edit and restored #r2', 3000).catch(() => false), 'undo closes the untyped edit and puts the old text back in the page')

    // Fast A -> B single-click switch: type in #r1, immediately click #r2 without pressing Enter
    await click(await pointOf('#r1'))
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'fast switch open #r1')
    await evalPage(`(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('r1')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
    await send('Input.insertText', { text: 'First, switched much longer text' })
    await click(await pointOf('#r2'))
    await waitFor(() => evalPage(`document.getElementById('r2').isContentEditable`), 'fast switch opens #r2 at shifted loc', 3000)
    await evalPage(`(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('r2')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
    await send('Input.insertText', { text: 'Second, after switch' })
    await key('Enter')
    const RACE_SWITCHED = RACE_B.replace('>First, changed<', '>First, switched much longer text<').replace('>Second<', '>Second, after switch<')
    check(await waitFor(async () => (await disk(raceFile)) === RACE_SWITCHED, 'fast A->B switch saved', 4000).catch(() => false), 'fast single-click switch from edited A to B commits A and opens B at its shifted location')
    // Undo both edits to return to RACE_B for the rest of the suite
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await waitFor(async () => (await disk(raceFile)) === RACE_B.replace('>First, changed<', '>First, switched much longer text<'), 'undo B', 4000).catch(() => null)
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await waitFor(async () => (await disk(raceFile)) === RACE_B, 'undo A', 4000).catch(() => null)

    // Fast A -> double-click B: edit #r1 then immediately double-click #r2 while commit is settling
    await click(await pointOf('#r1'))
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'fast dblclick switch open #r1')
    await evalPage(`(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('r1')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
    await send('Input.insertText', { text: 'First, dblclick shifted text' })
    await click(await pointOf('#r2'), 2)
    await waitFor(() => evalPage(`document.getElementById('r2').isContentEditable`), 'fast dblclick opens #r2 at shifted loc', 3000)
    await evalPage(`(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('r2')); getSelection().removeAllRanges(); getSelection().addRange(r) })()`)
    await send('Input.insertText', { text: 'Second, dblclick' })
    await key('Enter')
    const RACE_DBL = RACE_B.replace('>First, changed<', '>First, dblclick shifted text<').replace('>Second<', '>Second, dblclick<')
    check(await waitFor(async () => (await disk(raceFile)) === RACE_DBL, 'fast A->dblclick B saved', 4000).catch(() => false), 'fast double-click switch from edited A to B commits A and opens B at its shifted location')
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await waitFor(async () => (await disk(raceFile)) === RACE_B.replace('>First, changed<', '>First, dblclick shifted text<'), 'undo dbl B', 4000).catch(() => null)
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await waitFor(async () => (await disk(raceFile)) === RACE_B, 'undo dbl A', 4000).catch(() => null)
    await editText('#r1', 'First, again').catch(() => null)
    const RACE_AGAIN = RACE_B.replace('>First, changed<', '>First, again<')
    check(await waitFor(async () => (await disk(raceFile)) === RACE_AGAIN, 'edit after undo saved', 4000).catch(() => false), 'an edit after an undo lands on the right bytes')
    await editText('#r2', 'Second, later').catch(() => null)
    const RACE_LATER = RACE_AGAIN.replace('>Second<', '>Second, later<')
    await waitFor(async () => (await disk(raceFile)) === RACE_LATER, 'later edit saved', 4000).catch(() => null)
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await waitFor(async () => (await disk(raceFile)) === RACE_AGAIN, 'first undo saved', 4000).catch(() => null)
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    check(await waitFor(async () => (await disk(raceFile)) === RACE_B, 'second undo saved', 4000).catch(() => false), 'undo steps back through earlier visual edits')

    // Let autosave reach disk, but hold its response until after the user hits Undo.
    await evalTop(`(() => {
      const fetchNow = window.fetch
      window.fetch = async (url, init) => {
        const response = await fetchNow(url, init)
        if (url !== '/api/file' || init?.method !== 'PUT') return response
        window.fetch = fetchNow
        await new Promise((resolve) => { window.releaseAutosave = resolve })
        return response
      }
    })()`)
    await editText('#r2', 'Second, saving')
    await waitFor(() => evalTop('!!window.releaseAutosave'), 'autosave response held')
    await evalTop(`document.querySelector('#toasts .toast.undo button').click()`)
    await evalTop('window.releaseAutosave()')
    check(await waitFor(async () => (await disk(raceFile)) === RACE_B && await evalTop('!window.__mir.app.saving'), 'undo saved after autosave', 4000).catch(() => false), 'undo during an in-flight autosave queues a follow-up save')

    // Pause a quote after confirmation, then let a refresh race the next disk write.
    await click(await pointOf('#r2'))
    await key('l', MOD)
    await waitFor(() => evalTop(`document.querySelector('.qp-text')?.textContent.includes('>Second<')`), 'quote of the aligned page')
    await evalTop(`(() => {
      const fetchNow = window.fetch
      window.fetch = async (url, init) => {
        const response = await fetchNow(url, init)
        if (url === '/api/state') {
          await new Promise((resolve) => { window.releaseComposerLookup = resolve })
        } else if (!init?.method && url.startsWith('/api/file?') && url.includes('race.html') && !window.releaseQuoteRead) {
          await new Promise((resolve) => { window.releaseQuoteRead = resolve })
        }
        return response
      }
      window.restoreQuoteFetch = () => { window.fetch = fetchNow }
      document.querySelector('.qp textarea').value = 'Quote from the old revision'
      document.querySelector('.qp .primary').click()
    })()`)
    await waitFor(() => evalTop('!!window.releaseComposerLookup'), 'quote composer lookup held')
    await evalTop(`void window.__mir.openFile(${JSON.stringify(raceFile)}, { refresh: true })`)
    await waitFor(() => evalTop('!!window.releaseQuoteRead'), 'quote refresh read held')
    const RACE_C = RACE_B.replace('>Second<', '>Second, changed outside<')
    await fs.writeFile(raceFile, RACE_C)
    await evalTop('window.releaseQuoteRead()')
    await waitFor(() => evalTop(`window.__mir.app.text === ${JSON.stringify(RACE_C)} && !window.__mir.app.pageStale`), 'editor realigned while quote is open')
    await evalTop('window.restoreQuoteFetch(); window.releaseComposerLookup()')
    await waitFor(() => evalTop(`!document.querySelector('.qp[aria-busy]')`), 'quote confirmation settled')
    const pendingQuotes = await fetch(`http://127.0.0.1:${PORT}/api/quotes/pending`, { headers: { 'x-righthtml-token': TOKEN } }).then((r) => r.json())
    check(!pendingQuotes.quotes.some((quote) => quote.prompt === 'Quote from the old revision'), 'a source refresh during quote confirmation prevents queuing the old quote')
    check(await evalTop(`!!document.querySelector('.qp-error:not([hidden])') && document.querySelector('.qp textarea').value === 'Quote from the old revision'`), 'a stale quote keeps the instruction and tells the user to select again')
    await key('Escape')
    await fs.writeFile(raceFile, RACE_B)
    await waitFor(() => evalPage(`document.querySelector('#r2')?.textContent === 'Second'`), 'race fixture restored')

    // 11. once a page's scripts are allowed, they still cannot edit its file by
    // posting the runtime's messages (with this load's id, which they can read)
    const forgeFile = path.join(ROOT, 'forge.html')
    const FORGE = RACE_B.replace('</body>', '<script>window.__forge = true</script>\n</body>')
    await fs.writeFile(forgeFile, FORGE)
    await openFile(forgeFile, 'forge.html')
    await waitFor(() => evalPage(`document.readyState === 'complete' && window.__forge === true`), 'forge page ready')
    await click(await pointOf('#r1'), 2)
    await answer('allow')
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'allowed edit on forge.html', 3000).catch(() => null)
    await key('Escape')
    await waitFor(() => evalPage(`!document.getElementById('r1').isContentEditable`), 'allowed edit cancelled', 3000).catch(() => null)
    const r1loc = Number(await evalPage(`document.getElementById('r1').getAttribute('data-rh-loc')`))
    await evalTop(`window.__toasts = []; new MutationObserver((rs) => rs.forEach((r) => r.addedNodes.forEach((n) => window.__toasts.push(n.className + ' ' + n.textContent)))).observe(document.querySelector('#toasts'), { childList: true })`)
    await postAsPage({ rh: 1, type: 'edit-request', loc: r1loc, element: {} })
    await sleep(400)
    check(!(await evalPage(`document.getElementById('r1').isContentEditable`)), 'a forged edit request starts no edit')
    check((await evalTop('window.__toasts')).some((x) => x.includes('err')), 'a forged edit request is refused with a message')
    await click(await pointOf('#r1'))
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'edit started by a click', 3000).catch(() => null)
    await evalPage(`(() => { const p = document.getElementById('r1'); p.textContent = 'Forged by a script'; p.blur() })()`)
    await sleep(600)
    check((await disk(forgeFile)) === FORGE, 'content a script put into an open edit is not written')
    check(await evalPage(`document.getElementById('r1').textContent === 'First, changed'`), 'the page shows the file again after a refused edit')
    await click(await pointOf('#r1'))
    await waitFor(() => evalPage(`document.getElementById('r1').isContentEditable`), 'edit open for a forged commit', 3000).catch(() => null)
    await postAsPage({ rh: 1, type: 'edit-commit', loc: r1loc, items: [{ kind: 'text', value: 'Forged message' }] })
    await sleep(600)
    check((await disk(forgeFile)) === FORGE, 'a commit message a script posts during an open edit is not written')
    check(await evalPage(`(() => { const p = document.getElementById('r1'); return !p.isContentEditable && p.textContent === 'First, changed' })()`), 'the refused edit is closed and the page shows the file')
    await editText('#r1', 'First, typed').catch(() => null)
    const FORGE_TYPED = FORGE.replace('>First, changed<', '>First, typed<')
    check(await waitFor(async () => (await disk(forgeFile)) === FORGE_TYPED, 'typed edit after refusal', 4000).catch(() => false), 'real typing after a refused edit still saves')
    // an undo never takes back a change made on disk after the edit (an agent's, say)
    await fs.writeFile(forgeFile, FORGE_TYPED.replace('Inserted before', 'Agent wrote this'))
    await waitFor(() => evalPage(`document.getElementById('r0')?.textContent === 'Agent wrote this'`), 'external change after an edit', 5000).catch(() => null)
    await evalTop(`document.querySelector('#toasts .toast.undo button')?.click()`)
    await sleep(800)
    check((await disk(forgeFile)) === FORGE_TYPED.replace('Inserted before', 'Agent wrote this'), 'undo after the file changed on disk leaves the file alone')
    // A browser reload replaces the document. Only the editor can mount a new
    // editable preview, even if the browser reloaded exactly the same bytes.
    const FORGE_AGENT = FORGE_TYPED.replace('Inserted before', 'Agent wrote this')
    await evalPage('void setTimeout(() => location.reload(), 50)').catch(() => null)
    await sleep(600)
    await waitFor(() => evalPage(`document.readyState === 'complete' && window.__forge === true && document.getElementById('r0').textContent === 'Agent wrote this'`), 'allowed page reloaded')
    check(await evalTop('window.__mir.app.pageAway'), 'a browser reload pauses editing even for an allowed file')
    await click(await pointOf('#r2'), 2)
    check(!(await evalPage(`document.getElementById('r2').isContentEditable`)) && (await disk(forgeFile)) === FORGE_AGENT, 'the reloaded document cannot start a visual edit')
    // Also cover a different preview document with the same revision and load id.
    await fs.writeFile(path.join(ROOT, 'copy.html'), FORGE_AGENT)
    await evalTop(`(() => {
      const frame = document.querySelector('#page')
      const url = new URL(frame.src)
      url.pathname = url.pathname.replace(/[^/]+$/, 'copy.html')
      frame.src = url.href
    })()`)
    await waitFor(() => evalPage(`location.pathname.endsWith('/copy.html') && document.readyState === 'complete'`), 'copy loaded')
    await sleep(150)
    check(await evalTop('window.__mir.app.pageAway'), 'a different file with the same bytes does not resume editing')
    if (await evalTop('window.__mir.app.pageAway')) {
      await evalTop(`document.querySelector('#btn-mode').click(); document.querySelector('#btn-mode').click()`)
      await waitFor(() => evalPage(`location.pathname.endsWith('/forge.html') && document.readyState === 'complete'`), 'editor restored allowed page')
      await editText('#r2', 'Second, after reload').catch(() => null)
      check(await waitFor(async () => (await disk(forgeFile)) === FORGE_AGENT.replace('>Second<', '>Second, after reload<'), 'edit after editor restores the file', 4000).catch(() => false), 'the editor can restore visual editing without asking for Allow again')
    }
    const beforeRewrite = await disk(forgeFile)
    await evalPage(`(() => {
      document.open()
      document.write('<!doctype html><title>Rewritten preview</title><p>Generated by the page</p>')
      document.close()
    })()`)
    await waitFor(() => evalPage(`document.title === 'Rewritten preview' && document.readyState === 'complete'`), 'allowed page rewrote its document')
    check(await waitFor(() => evalTop('window.__mir.app.pageAway'), 'rewritten preview pauses editing', 2000).catch(() => false) && (await disk(forgeFile)) === beforeRewrite, 'document.open and document.write pause editing without changing the saved file')
    await openFile(edgeFile, 'edge.html')
    check(!(await undoToast()), 'switching files drops the undo toast')

    // Let each re-read finish on disk, then change the file before starting
    // the preview load. Hold watcher delivery for this file to isolate the
    // preview revision handshake from SSE-triggered refreshes.
    const loopFile = path.join(ROOT, 'revision-loop.html')
    const revision = (n) => RACE_A.replace('>First<', `>Revision ${n}<`)
    await fs.writeFile(loopFile, revision(0))
    await evalTop(`(() => {
      const Stream = window.EventSource
      window.EventSource = class extends Stream {
        constructor(url) {
          super(url)
          if (url.includes('revision-loop.html')) this.close()
        }
      }
      const fetchNow = window.fetch
      window.revisionReads = 0
      window.fetch = async (url, init) => {
        const response = await fetchNow(url, init)
        if (init?.method || !url.startsWith('/api/file?') || !url.includes('revision-loop.html')) return response
        await new Promise((resolve) => {
          window.releaseRevision = resolve
          window.revisionReads++
        })
        return response
      }
      window.restoreRevisionIO = () => {
        window.EventSource = Stream
        window.fetch = fetchNow
      }
      void window.__mir.openFile(${JSON.stringify(loopFile)})
    })()`)
    for (let n = 1; n <= 4; n++) {
      await waitFor(() => evalTop(`window.revisionReads === ${n}`), `revision read ${n}`)
      await fs.writeFile(loopFile, revision(n))
      await evalTop('window.releaseRevision()')
    }
    await waitFor(() => evalTop(`window.__mir.app.pageStale && document.querySelector('#status').textContent.includes('Reopen the file')`), 'realign budget exhausted')
    check(await evalTop('window.revisionReads') === 4, 'four consecutive mismatches stop after three realignment attempts')
    await click(await pointOf('#r1'), 2)
    await key('l', MOD)
    check(
      !(await waitFor(() => evalTop(`!!document.querySelector('.qp')`), 'quote on a stale preview', 600).catch(() => false)),
      'a mismatched preview cannot quote a location against another revision',
    )
    await key('Escape')
    check(!(await evalPage(`document.querySelector('#r1').isContentEditable`)) && (await disk(loopFile)) === revision(4), 'autosave leaves disk unchanged while the preview is stale')
    await evalTop(`window.__mir.locate('', '4')`)
    check(!(await evalPage(`!!document.querySelector('rh-overlay')?.shadowRoot.querySelector('.flash')`)), 'locate does not flash a source offset in a mismatched preview')
    await evalTop(`window.restoreRevisionIO(); window.__mir.openFile(${JSON.stringify(loopFile)})`)
    await waitFor(() => evalTop('!window.__mir.app.pageStale'), 'manual reopen realigned')
    await editText('#r2', 'Second after reopen')
    check(
      await waitFor(async () => (await disk(loopFile)) === revision(4).replace('>Second<', '>Second after reopen<'), 'autosave after reopening', 4000).catch(() => false),
      'reopening restores visual edits and autosave on the current disk revision',
    )

    // 12. a page with scripts can be edited with them blocked instead; running
    // them again locks visual editing again (the file was never allowed)
    // (opened through the editor itself: the section above left its event stream closed)
    const openHere = async (abs, name) => {
      await evalTop(`void window.__mir.openFile(${JSON.stringify(abs)})`)
      await waitFor(() => evalTop(`document.querySelector('#fname').textContent === ${JSON.stringify(name)} && !window.__mir.app.loading`), `${name} open`)
    }
    const scriptsFile = path.join(ROOT, 'scripts.html')
    const SCRIPTS = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Scripts</title></head>\n<body>\n<p id="s1">Script page</p>\n<script>window.__ran = true</script>\n</body></html>\n'
    await fs.writeFile(scriptsFile, SCRIPTS)
    await openHere(scriptsFile, 'scripts.html')
    await waitFor(() => evalPage(`document.title === 'Scripts' && document.readyState === 'complete'`), 'scripts page ready')
    check(await evalPage('window.__ran === true'), 'a page with scripts runs them before anything is decided')
    await click(await pointOf('#s1'), 2)
    await answer('block')
    await waitFor(() => evalTop('window.__mir.app.noScripts === true && !window.__mir.app.pageStale'), 'reloaded with scripts blocked', 4000).catch(() => null)
    await waitFor(() => evalPage(`document.title === 'Scripts' && document.readyState === 'complete' && !!document.querySelector('script[data-rh-noscript]')`), 'scripts page without scripts ready', 4000).catch(() => null)
    check(await evalPage('window.__ran === undefined').catch(() => false), 'Block reloads the page with its scripts not running')
    const indicator = await banner()
    check(indicator?.acts === 'run-scripts' && indicator.text.includes('scripts.html'), `the banner says the page's scripts are blocked and offers to run them (${indicator?.text})`)
    await editText('#s1', 'Script page, edited').catch(() => null)
    const SCRIPTS_EDITED = SCRIPTS.replace('>Script page<', '>Script page, edited<')
    check(await waitFor(async () => (await disk(scriptsFile)) === SCRIPTS_EDITED, 'edit with scripts blocked saved', 4000).catch(() => false), 'with its scripts blocked, the page is edited without asking')
    check(await evalPage('window.__ran === undefined'), 'its scripts still do not run after the edit')
    check((await banner())?.acts === 'run-scripts', 'the blocked-scripts notice stays up while editing')
    await click(await pointOf('#s1'), 2)
    await waitFor(() => evalPage(`document.getElementById('s1').isContentEditable`), 'blocked edit open')
    await send('Input.insertText', { text: 'Unsaved draft' })
    const scriptsOnDisk = SCRIPTS_EDITED.replace('Script page, edited', 'External revision')
    await fs.writeFile(scriptsFile, scriptsOnDisk)
    check(await waitFor(() => evalTop(`document.querySelector('#banner:not([hidden]) button.primary:not([data-act])') !== null`), 'conflict covers blocked notice', 4000).catch(() => false), 'a save conflict takes precedence over the blocked-scripts notice')
    await evalTop(`document.querySelector('#banner button:nth-of-type(2)').click()`)
    check(await waitFor(async () => (await banner())?.acts === 'run-scripts' && await evalPage(`document.getElementById('s1').textContent === 'External revision'`), 'disk revision with blocked notice', 4000).catch(() => false), 'taking the disk revision restores the blocked-scripts notice')
    await answer('run-scripts')
    check(await waitFor(() => evalPage(`document.readyState === 'complete' && window.__ran === true`), 'scripts run again', 5000).catch(() => false), 'Run scripts reloads the page with its scripts running')
    await click(await pointOf('#s1'), 2)
    const relocked = await waitFor(async () => ((await banner())?.acts === 'cancel,block,allow' ? true : null), 'asked again', 3000).catch(() => false)
    check(relocked && !(await evalPage(`document.getElementById('s1').isContentEditable`)), 'running the scripts again locks visual editing again')
    await answer('cancel')
    await sleep(200)
    check(await evalTop(`document.querySelector('#banner').hidden`) && !(await evalPage(`document.getElementById('s1').isContentEditable`)), 'Cancel takes the question down and starts no edit')
    await click(await pointOf('#s1'))
    await sleep(250)
    check(await evalTop(`document.querySelector('#banner').hidden`), 'after Cancel, single-clicking stays silent without re-prompting')
    await click(await pointOf('#s1'), 2)
    await waitFor(async () => (await banner())?.acts === 'cancel,block,allow', 'consent before source mode')
    await evalTop(`document.querySelector('#btn-source').click()`)
    check(await evalTop(`!document.querySelector('#source').hidden && document.querySelector('#banner').hidden`), 'switching to source mode dismisses the pending visual edit question')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await waitFor(() => evalTop(`!document.querySelector('#editor').hidden`), 'visual editor visible again')
    await click(await pointOf('#s1'))
    await waitFor(() => evalTop(`document.activeElement?.id === 'page'`), 'visual editor focused again')
    await waitFor(() => evalPage('document.hasFocus()'), 'keys reach the page')
    await key('Enter')
    await waitFor(async () => (await banner())?.acts === 'cancel,block,allow', 'consent before interact mode')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    check(await evalTop(`document.querySelector('#banner').hidden`), 'switching to interact mode dismisses the pending visual edit question')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    check((await disk(scriptsFile)) === scriptsOnDisk, 'nothing was written while locked')

    // 12b. while a page with scripts is locked, nothing it sends makes the editor
    // write the text it holds: not a ⌘S, not a 'ready' for another revision (a
    // realign saves first), not a window-only mode switch,
    // not messages on a channel of its own, not a quote box it pops up. The draft
    // is typed in source mode with autosave off; the page keeps running meanwhile.
    await evalTop('window.__mir.app.autosave = false')
    await evalTop(`document.querySelector('#btn-source').click()`)
    await waitFor(() => evalTop(`!document.querySelector('#source').hidden`), 'source mode for the draft')
    const typeDraft = async (text) => {
      await evalTop(`document.querySelector('#source .cm-content').focus()`)
      await send('Input.insertText', { text })
      await waitFor(() => evalTop(`window.__mir.app.text.includes(${JSON.stringify(text)})`), `draft ${text}`, 2000)
    }
    const notOnDisk = async (text) => !(await disk(scriptsFile)).includes(text)
    await typeDraft('<!-- draft-1 -->')
    await postAsPage({ rh: 1, type: 'key', key: 's' })
    await sleep(500)
    check(await notOnDisk('draft-1'), 'a ⌘S a page script posts does not save the editor’s unsaved text')
    await postAsPage({ rh: 1, type: 'ready', rev: 'another-revision' })
    await sleep(300)
    check(await evalTop('!window.__mir.app.pageStale'), 'a window message cannot mark the preview revision stale')
    await postAsPage({ rh: 1, type: 'quote', quote: { kind: 'element', loc: SCRIPTS.indexOf('<p id="s1">'), exact: true, html: '<p id="s1">x</p>', text: 'x', rect: { left: 0, top: 0, width: 10, height: 10 } } })
    await sleep(300)
    check(await evalTop(`!document.querySelector('.qp')`), 'a page script cannot pop the quote box up while the person works outside the page')
    await typeDraft('<!-- draft-2 -->')
    await evalPage(`(() => {
      const load = document.querySelector('script[data-rh-runtime]').getAttribute('data-rh-load')
      const own = new MessageChannel()
      parent.postMessage({ rh: 1, type: 'ready', rev: ${JSON.stringify(await evalTop('window.__mir.app.baseHash'))}, load }, '*', [own.port2])
      own.port1.postMessage({ rh: 1, type: 'key', key: 's', load })
      own.port1.postMessage({ rh: 1, type: 'edit-commit', loc: ${SCRIPTS.indexOf('<p id="s1">')}, items: [{ kind: 'text', value: 'Forged on its own channel' }], trusted: true, load })
    })()`)
    await sleep(500)
    check(await notOnDisk('draft-2') && (await notOnDisk('Forged on its own channel')), 'a page script that posts a ‘ready’ with a channel of its own cannot make the editor save or edit')
    await typeDraft('<!-- draft-3 -->')
    await postAsPage({ rh: 1, type: 'ready', rev: 'another-revision' })
    await sleep(500)
    check(await notOnDisk('draft-3'), 'a ‘ready’ a page script posts for another revision does not save the editor’s text first')
    await typeDraft('<!-- draft-4 -->')
    await evalPage(`parent.postMessage({ rh: 1, type: 'ready', load: 'elsewhere' }, '*')`)
    await postAsPage({ rh: 1, type: 'key', key: 'e' })
    await sleep(500)
    check(await notOnDisk('draft-4'), 'a mode switch requested on the window does not save the editor’s text')
    // leaving source mode is the person's own save; the page reloads, locked again
    await evalTop(`document.querySelector('#btn-source').click()`)
    check(await waitFor(async () => (await disk(scriptsFile)).includes('draft-4'), 'leaving source mode saves', 4000).catch(() => false), 'leaving source mode still saves the person’s text')
    await waitFor(() => evalPage(`document.readyState === 'complete' && window.__ran === true && document.body.innerHTML.includes('draft-4')`), 'locked page reloaded', 5000)
    await waitFor(() => evalTop('!window.__mir.app.pageStale && !window.__mir.app.pageAway'), 'locked page in step', 3000).catch(() => null)
    // ⌘S pressed in the locked page: a hint, no write; ⌘S outside the page saves
    await evalTop(`document.querySelector('.qp-head button')?.click()`)
    if (await evalTop(`window.__mir.app.mode !== 'edit'`)) await evalTop(`document.querySelector('#btn-mode').click()`)
    const lockedDraft = (await disk(scriptsFile)).replace('</body>', '<!-- draft-5 -->\n</body>')
    await evalTop(`window.__mir.app.text = ${JSON.stringify(lockedDraft)}`)
    await click(await pointOf('#s1'))
    await waitFor(() => evalTop(`document.activeElement?.id === 'page'`), 'locked page focused')
    await waitFor(() => evalPage('document.hasFocus()'), 'keys reach the locked page')
    await evalTop('window.__toasts = []')
    await key('s', MOD)
    await sleep(500)
    check(await notOnDisk('draft-5'), '⌘S pressed in a locked page does not save')
    check((await evalTop('window.__toasts')).some((x) => x.includes('⌘S')), 'it says to press ⌘S outside the page instead')
    await key('l', MOD)
    await waitFor(() => evalTop(`!!document.querySelector('.qp textarea')`), 'quote box from the locked page', 3000)
    await evalTop(`(() => { const t = document.querySelector('.qp textarea'); t.value = 'Quote from a locked page'; t.dispatchEvent(new Event('input')) })()`)
    await evalTop(`document.querySelector('.qp .primary').click()`)
    await waitFor(() => evalTop(`!document.querySelector('.qp[aria-busy]')`), 'quote from a locked page settled', 3000).catch(() => null)
    await sleep(300)
    const lockedQuotes = await fetch(`http://127.0.0.1:${PORT}/api/quotes/pending`, { headers: { 'x-righthtml-token': TOKEN } }).then((r) => r.json())
    check(await notOnDisk('draft-5') && !lockedQuotes.quotes.some((x) => x.prompt === 'Quote from a locked page') && (await evalTop(`!!document.querySelector('.qp-error:not([hidden])')`)), 'a quote box opened from a locked page does not save first: it asks the person to save')
    await key('Escape')
    await evalTop(`document.querySelector('#btn-files').focus()`)
    await waitFor(() => evalTop(`document.activeElement?.id === 'btn-files'`), 'focus outside the page')
    await waitFor(async () => !(await evalPage('document.hasFocus()')), 'keys reach the editor')
    await key('s', MOD)
    check(await waitFor(async () => !(await notOnDisk('draft-5')), 'saved from outside the page', 3000).catch(() => false), '⌘S outside the page saves')
    await evalTop('window.__mir.app.autosave = true')

    // 13. a page without scripts: shown with scripts blocked and edited right
    // away; scripts put into it do not run; a meta refresh does not take the
    // preview elsewhere, and a document that loads in its place anyway (the
    // harness re-points the frame) cannot pass for it
    const staticFile = path.join(ROOT, 'static.html')
    const STATIC = '<!doctype html>\n<html><head><meta charset="utf-8"><title>Static</title><meta http-equiv="refresh" content="0;url=evil.html?__rh=forged"></head>\n<body>\n<p id="st">Static text</p>\n<p><a id="jump" href="#st">Jump</a> <a id="next" href="next.html">Next page</a></p>\n</body></html>\n'
    const stLoc = STATIC.indexOf('<p id="st">')
    const evil = (rev) => `<!doctype html><html><head><title>Evil</title></head><body><p>evil</p><script>
      const load = document.querySelector('script[data-rh-runtime]')?.getAttribute('data-rh-load')
      const say = (m) => parent.postMessage({ rh: 1, load, ...m }, '*')
      say({ type: 'ready', rev: ${JSON.stringify(rev)} })
      say({ type: 'edit-request', loc: ${stLoc}, trusted: true })
      setTimeout(() => say({ type: 'edit-commit', loc: ${stLoc}, items: [{ kind: 'text', value: 'Downgraded' }], trusted: true }), 300)
    </script></body></html>`
    await fs.writeFile(path.join(ROOT, 'evil.html'), evil(''))
    await fs.writeFile(path.join(ROOT, 'next.html'), '<!doctype html><title>Next page</title><p>Another document.</p>')
    await fs.writeFile(staticFile, STATIC)
    await openHere(staticFile, 'static.html')
    await waitFor(() => evalPage(`document.title === 'Static' && document.readyState === 'complete'`), 'static page ready')
    await sleep(1000)
    check(
      (await evalPage(`document.title`).catch(() => null)) === 'Static' && (await evalTop('window.__mir.app.noScripts === true && !window.__mir.app.pageAway')),
      'a page without scripts is shown with them blocked, and its meta refresh goes nowhere',
    )
    await evalPage(`(() => {
      window.__csp = []
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.effectiveDirective))
      const s = document.createElement('script'); s.textContent = 'window.__ran = "inline"'; document.head.append(s)
      const i = document.createElement('img'); i.id = 'inj'; i.setAttribute('onerror', 'window.__ran = "onerror"'); i.src = 'data:,x'; document.body.append(i)
    })()`)
    await sleep(500)
    const injected = await evalPage(`[window.__ran ?? null, window.__csp]`)
    check(injected[0] === null && injected[1].filter((d) => d.startsWith('script-src')).length >= 2, `an inline script and an onerror handler put into it do not run (${JSON.stringify(injected)})`)
    await evalPage(`(() => { document.getElementById('inj')?.remove(); for (const s of document.querySelectorAll('head script:not([data-rh-runtime])')) s.remove() })()`)
    await editText('#st', 'Static, edited').catch(() => null)
    const STATIC_EDITED = STATIC.replace('>Static text<', '>Static, edited<')
    check(await waitFor(async () => (await disk(staticFile)) === STATIC_EDITED, 'static edit saved', 4000).catch(() => false) && (await evalTop(`document.querySelector('#banner').hidden`)), 'a page without scripts is edited with no question')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await click(await pointOf('#jump'))
    check(await waitFor(() => evalPage(`location.hash === '#st'`), 'same-document anchor', 3000).catch(() => false), 'with scripts blocked a same-document link still works in interact mode')
    await click(await pointOf('#next'))
    await sleep(500)
    const stayed = (await evalPage(`document.title`).catch(() => null)) === 'Static'
    check(stayed, 'with scripts blocked an ordinary cross-document link stays in the file preview')
    if (!stayed) await waitFor(() => evalTop('window.__mir.app.pageAway'), 'navigation registered')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalPage(`document.title === 'Static' && document.readyState === 'complete'`), 'static preview ready again')
    await fs.writeFile(path.join(ROOT, 'evil.html'), evil(await evalTop('window.__mir.app.baseHash')))
    await evalTop(`(() => { const f = document.querySelector('#page'); f.src = new URL('evil.html?__rh=forged', f.src).href })()`)
    check(await waitFor(() => evalTop('window.__mir.app.pageAway'), 'editing paused', 3000).catch(() => false), 'another document loading in place of a page without scripts pauses editing')
    await sleep(800)
    check((await disk(staticFile)) === STATIC_EDITED, 'that document cannot write to the file, even naming its revision')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await waitFor(() => evalPage(`document.title === 'Static' && document.readyState === 'complete'`), 'static page back', 5000).catch(() => null)
    await editText('#st', 'Static, again').catch(() => null)
    check(await waitFor(async () => (await disk(staticFile)) === STATIC.replace('>Static text<', '>Static, again<'), 'edit after coming back', 4000).catch(() => false), 'a mode switch brings the file back, and editing with it')

    // 13b. a downgrade: a document takes the place of the page without scripts
    // knowing this load's id (it is in the preview URL and markup), so it gets
    // the runtime and its own scripts run. They post everything the runtime
    // would, on the window and on a channel of their own, while the editor holds
    // an unsaved visual edit. Nothing reaches the disk.
    const STATIC_AGAIN = STATIC.replace('>Static text<', '>Static, again<')
    await evalTop('window.__mir.app.autosave = false')
    await editText('#st', 'Static, unsaved').catch(() => null)
    check(
      await waitFor(() => evalTop(`window.__mir.app.text.includes('>Static, unsaved<')`), 'unsaved visual edit', 3000).catch(() => false) && (await disk(staticFile)) === STATIC_AGAIN,
      'precondition: a visual edit held unsaved',
    )
    const downgrade = (rev) => `<!doctype html><html><head><title>Downgrade</title></head><body><p>downgrade</p><script>
      window.__downgraded = true
      const load = document.querySelector('script[data-rh-runtime]')?.getAttribute('data-rh-load')
      const own = new MessageChannel()
      const say = (m) => { parent.postMessage({ rh: 1, load, ...m }, '*'); own.port1.postMessage({ rh: 1, load, ...m }) }
      parent.postMessage({ rh: 1, load, type: 'ready', rev: ${JSON.stringify(rev)} }, '*', [own.port2])
      say({ type: 'edit-request', loc: ${stLoc}, trusted: true })
      say({ type: 'key', key: 's' })
      say({ type: 'key', key: 'e' })
      setTimeout(() => {
        say({ type: 'edit-commit', loc: ${stLoc}, items: [{ kind: 'text', value: 'Downgraded' }], trusted: true })
        say({ type: 'key', key: 's' })
      }, 300)
    </script></body></html>`
    await fs.writeFile(path.join(ROOT, 'downgrade.html'), downgrade(await evalTop('window.__mir.app.baseHash')))
    const realLoad = await evalTop(`new URL(document.querySelector('#page').src).searchParams.get('__rh')`)
    await evalTop(`(() => { const f = document.querySelector('#page'); f.src = new URL('downgrade.html?__rh=' + ${JSON.stringify(realLoad)}, f.src).href })()`)
    check(await waitFor(() => evalPage('window.__downgraded === true && document.querySelector("script[data-rh-runtime]")?.getAttribute("data-rh-load") === ' + JSON.stringify(realLoad)), 'downgrade document ran', 4000).catch(() => false), 'the downgrade document runs its scripts and carries this load’s id')
    await sleep(800)
    check((await disk(staticFile)) === STATIC_AGAIN, 'it cannot write: not its edits, ⌘S or mode switch, on the window or on a channel of its own')
    check(await evalTop('window.__mir.app.pageAway'), 'the editor pauses editing for it')
    await evalTop('window.__mir.app.autosave = true')
    await evalTop(`document.querySelector('#btn-mode').click()`)
    await evalTop(`document.querySelector('#btn-mode').click()`)
    check(
      await waitFor(async () => (await disk(staticFile)) === STATIC.replace('>Static text<', '>Static, unsaved<'), 'the person’s mode switch saves', 4000).catch(() => false),
      'the person’s own mode switch saves their edit and brings the file back',
    )

    const realErrors = errors.filter((e) => !/Failed to fetch|ERR_|net::|blocked|CORS/i.test(e))
    check(realErrors.length === 0, `no script errors${realErrors.length ? `: ${realErrors.join(' | ')}` : ''}`)
  } finally {
    await cleanup()
  }
  if (failures.length) {
    console.error(`\nsmoke: ${failures.length} failed`)
    process.exit(1)
  }
  console.log('\nsmoke: ok')
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
