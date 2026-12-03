#!/usr/bin/env node
// End-to-end smoke test: starts a throwaway bridge, opens the real editor in
// headless Chrome over the DevTools protocol, and checks the UI wiring that
// unit tests cannot see. Not part of CI — it needs a Chrome install.
//
//   npm run smoke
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
const PORT = 4530 + Math.floor(Math.random() * 60)
const Token = 'smoke-' + Math.random().toString(36).slice(2)
const ROOT = path.join(os.tmpdir(), `${PRODUCT_SLUG}-smoke-${process.pid}`)
const PROFILE = path.join(os.tmpdir(), `${PRODUCT_SLUG}-chrome-${process.pid}`)

function die(message) {
  console.error(`smoke: ${message}`)
  process.exit(1)
}

if (!CHROME) die('Chrome not found. Set CHROME_PATH to the executable.')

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
  await fs.writeFile(`${ROOT}/notes.md`, '# Notes\n\nFirst paragraph.\n\n## Section\n\nSecond paragraph here.\n')
  await fs.writeFile(`${ROOT}/other.md`, '# Other\n\nAnother file.\n')
  await fs.writeFile(`${ROOT}/legacy.md`, Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])) // Latin-1, not UTF-8

  await fs.writeFile(`${ROOT}/code.md`, [
    '# H', '', '```js', 'l1', 'l2', 'l3', 'l4', '```', '',
    '| Color | Fruit |', '| ----- | ----- |', '| Red | Apple |', '', '```', 'p1', 'p2', '```', '',
  ].join('\n'))
  const nested = [
    '# H', '', '- item', '', '  ```js', '  n1', '  n2', '  n3', '  ```', '',
    '> ```js', '> q1', '> q2', '> q3', '> ```', '', '  ```js', '  i1', '  i2', '  i3', '  ```', '',
    '| Name | State |', '| ---- | ----- |', '| Al | Active |', '| Bo | Pending |', '| Cy | Active |', '',
  ]
  await fs.writeFile(`${ROOT}/nested.md`, nested.join('\n'))
  await fs.writeFile(`${ROOT}/crlf.md`, ['---', 'a: 1', '---', '# H', '', '```python', 'c1 = "a"', 'c2 = "b"', 'c3 = "c"', '```', ''].join('\r\n'))
  await fs.writeFile(`${ROOT}/fence.md`, ['# Heading', '', 'Intro', '', '```js', 'A-->B', '```', ''].join('\n'))

  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    cwd: REPO,
    env: {
      ...process.env,
      HOME: ROOT,
      [BRIDGE_ENV.port]: String(PORT),
      [BRIDGE_ENV.root]: ROOT,
      [BRIDGE_ENV.token]: Token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT + 1}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain', // Keep test cookies out of the system keychain on macOS.
      '--disable-gpu',
      'about:blank',
    ],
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
      const targets = await fetch(`http://127.0.0.1:${PORT + 1}/json`)
        .then((r) => r.json())
        .catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) ws = await connect(page.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('no DevTools target')

    let id = 0
    const pending = new Map()
    const consoleErrors = []
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
      }
    }
    const send = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const n = ++id
        pending.set(n, { resolve, reject })
        ws.send(JSON.stringify({ id: n, method, params }))
      })
    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed')
      return r.result.value
    }

    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.navigate', { url: `http://localhost:${PORT}/?t=${Token}&file=${ROOT}/notes.md` })
    await sleep(2500)

    const checks = {
      shell: await evaluate(`!!document.querySelector('#shell')`),
      boot: await evaluate(`!!(window.__mir && window.__mir.save && window.__mir.locate)`),
      editor: await evaluate(`document.querySelector('.milkdown')?.innerText.includes('First paragraph') ?? false`),
      source: await evaluate(
        `(() => { const s = document.querySelector('#source'); document.querySelector('#btn-source').click(); const ok = s.textContent.includes('# Notes'); document.querySelector('#btn-source').click(); return ok })()`,
      ),
      outline: await evaluate(
        `(() => { document.querySelector('#btn-outline').click(); const n = document.querySelectorAll('.ol-item').length; document.querySelector('#btn-outline').click(); return n })()`,
      ),
      switchFile: await evaluate(
        `window.__mir.openFile(${JSON.stringify(`${ROOT}/other.md`)}).then(() => document.querySelector('#fname').textContent)`,
      ),
      tabs: await evaluate(`!document.querySelector('#tabs').hidden && document.querySelectorAll('.tab').length`),
      picker: await evaluate(
        `(() => { document.querySelector('#btn-files').click(); const ok = !!document.querySelector('#file-search'); document.querySelector('dialog.modal-wrap')?.close(); return ok })()`,
      ),
      locate: await evaluate(
        `(async () => { await window.__mir.openFile(${JSON.stringify(`${ROOT}/notes.md`)}); window.__mir.locate('Second paragraph here.', ''); await new Promise(r => setTimeout(r, 80)); return !!document.querySelector('.mir-flash') })()`,
      ),
    }

    // Text size and page width: pick Large and Full in the settings menu, then measure.
    await send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false })
    const pick = (row, index) =>
      evaluate(
        `(() => { if (!document.querySelector('.settings-pop')) document.querySelector('#btn-settings').click(); document.querySelectorAll('[aria-labelledby="set-${row}"] button')[${index}].click(); return true })()`,
      )
    const measure = () =>
      evaluate(
        `(() => { const pm = document.querySelector('.milkdown .ProseMirror'); const p = pm.querySelector('p'); return { font: getComputedStyle(p).fontSize, h1: getComputedStyle(pm.querySelector('h1')).fontSize, column: Math.round(document.querySelector('#editor').getBoundingClientRect().width), room: document.querySelector('#scroller').clientWidth, overflow: document.documentElement.scrollWidth > innerWidth } })()`,
      )
    const standard = await measure()
    await pick('size', 2)
    await pick('width', 2)
    await sleep(150)
    const full = await measure()
    const handles = []
    for (const [width, setting] of [[1500, 2], [400, 0], [400, 2], [320, 0], [320, 2]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false })
      await pick('width', setting)
      await evaluate(`document.querySelector('#btn-settings').click()`)
      const heading = await evaluate(`(() => {
        const r = document.querySelector('.milkdown .ProseMirror h1').getBoundingClientRect()
        return { x: r.left + 20, y: r.top + r.height / 2 }
      })()`)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...heading })
      await sleep(100)
      const para = await evaluate(`(() => {
        const r = document.querySelector('.milkdown .ProseMirror p').getBoundingClientRect()
        return { x: r.left + 20, y: r.top + r.height / 2 }
      })()`)
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...para })
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: para.x + 4, y: para.y + 1 })
      await sleep(500)
      const bounds = await evaluate(`(() => {
        const handle = document.querySelector('.milkdown-block-handle')
        const hits = [...handle.querySelectorAll('.operation-item')].map(button => {
          const r = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2))
        })
        const { left, right, bottom } = handle.getBoundingClientRect()
        const editor = document.querySelector('.milkdown .ProseMirror')
        const textLeft = editor.getBoundingClientRect().left + parseFloat(getComputedStyle(editor).paddingLeft)
        return { left, right, bottom, textLeft, viewportHeight: innerHeight, hits, visible: handle.dataset.show !== 'false' }
      })()`)
      handles.push({ width, setting, ...bounds })
    }
    await send('Emulation.clearDeviceMetricsOverride')
    await pick('size', 1)
    await pick('width', 0)
    await evaluate(`document.querySelector('#btn-settings').click()`)
    checks.readingDefault = standard.font === '15px' && standard.column === 860
    checks.readingLarge = full.font === '17px' && Math.abs(parseFloat(full.h1) - (17 * 26) / 15) < 0.1
    checks.readingFull = full.column === full.room && !full.overflow
    checks.readingHandle = handles.every(h =>
      h.visible && h.left >= 0 && h.right <= h.textLeft && h.bottom <= h.viewportHeight &&
      h.hits.length === 2 && h.hits.every(Boolean)
    )
    if (!checks.readingDefault || !checks.readingLarge || !checks.readingFull || !checks.readingHandle)
      console.log('reading:', JSON.stringify({ standard, full, handles }))

    // A file in another encoding opens read-only with a banner; a UTF-8 one is editable again.
    checks.notUtf8ReadOnly = await evaluate(
      `(async () => { await window.__mir.openFile(${JSON.stringify(`${ROOT}/legacy.md`)}); const pm = document.querySelector('.milkdown .ProseMirror'); const locked = pm.getAttribute('contenteditable') === 'false' && !document.querySelector('#banner').hidden; await window.__mir.openFile(${JSON.stringify(`${ROOT}/notes.md`)}); return locked && document.querySelector('.milkdown .ProseMirror').getAttribute('contenteditable') === 'true' && document.querySelector('#banner').hidden })()`,
    )

    checks.partialFenceQuote = await evaluate(`
      (async () => {
        await __mir.openFile(${JSON.stringify(`${ROOT}/fence.md`)})
        const view = __mir.app.crepe.editor.action(ctx => ctx.get('editorView'))
        let from, to
        view.state.doc.forEach((node, offset) => {
          if (node.textContent === 'Intro') from = offset + 1
          if (node.type.name === 'code_block') to = offset + 1 + 'A-'.length
        })
        view.focus()
        view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, from, to)))
        dispatchEvent(new KeyboardEvent('keydown', { key: 'l', metaKey: true, ctrlKey: true }))
        return document.querySelector('.qp-location')?.textContent === 'fence.md:3-6'
      })()`)

    // Selections inside a code block or a table report their own source lines.
    const quoteCases = (file, cases) => evaluate(`
      (async () => {
        await __mir.openFile(${JSON.stringify(`${ROOT}/${file}`)})
        const view = __mir.app.crepe.editor.action(ctx => ctx.get('editorView'))
        const at = {}
        view.state.doc.descendants((node, pos) => {
          if (node.type.name === 'code_block') at[node.textContent.slice(0, 2)] = pos + 1
          if (node.isText && !node.text.includes('\\n')) at[node.text] ??= pos
          if (node.isText && node.text === 'Active') at.lastActive = pos
        })
        const wrong = []
        for (const [block, from, to, want, text] of ${JSON.stringify(cases)}) {
          view.focus()
          view.dispatch(view.state.tr.setSelection(view.state.selection.constructor.create(view.state.doc, at[block] + from, at[block] + to)))
          dispatchEvent(new KeyboardEvent('keydown', { key: 'l', metaKey: true, ctrlKey: true }))
          const got = document.querySelector('.qp-location')?.textContent
          if (got !== ${JSON.stringify(file)} + ':' + want) wrong.push(block + ' ' + from + '-' + to + ' gave ' + got + ', want ' + want)
          const quoted = document.querySelector('.qp-text')?.textContent
          if (text && !quoted?.includes(text)) wrong.push(block + ' gave text ' + JSON.stringify(quoted))
          document.querySelector('.qp-location').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        }
        return wrong.length ? wrong.join('; ') : true
      })()`)
    checks.blockQuoteLines = await quoteCases('code.md', [
      ['l1', 0, 5, '4-5'], ['l1', 3, 8, '5-6'], ['l1', 9, 11, '7'], ['l1', 9, 10, '7'],
      ['l1', 0, 8, '4-6'], ['l1', 0, 11, '3-8'], ['p1', 0, 5, '14-17'], ['p1', 3, 5, '16'],
      ['Apple', 0, 5, '12'],
    ])
    checks.nestedQuoteLines = await quoteCases('nested.md', [
      ['n1', 3, 5, '7'], ['n1', 6, 8, '8'], ['n1', 0, 8, '5-9'],
      ['q1', 3, 5, '13'], ['q1', 6, 8, '14'], ['i1', 3, 5, '19'], ['i1', 6, 8, '20'],
      ['Active', 0, 6, '25'], ['Pending', 0, 7, '26'], ['lastActive', 0, 6, '27'], ['Name', 0, 4, '23'],
    ])
    checks.crlfQuoteLines = await quoteCases('crlf.md', [
      ['c1', 18, 26, '9', 'c3 = "c"'], ['c1', 9, 17, '8', 'c2 = "b"'], ['c1', 0, 26, '6-10'],
    ])

    // Opening a CRLF file leaves its text as it is on disk.
    checks.crlfUntouched = await evaluate(`
      (() => {
        const { app } = __mir
        const view = app.crepe.editor.action(ctx => ctx.get('editorView'))
        return app.savedText.includes('\\r\\n') && app.preserver.output(view.state.doc).text === app.savedText
      })()`)

    // The address carries a ticket that lets another browser in ("Open in Chrome").
    checks.openLink = await evaluate(`
      (async () => {
        for (let i = 0; i < 40 && !new URL(location.href).searchParams.get('t'); i++) await new Promise(r => setTimeout(r, 50))
        return location.href
      })()`).then(async (href) => {
      if (!new URL(href).searchParams.get('t')) return false
      const res = await fetch(href, { redirect: 'manual' })
      const cookie = res.headers.getSetCookie()[0]?.split(';')[0]
      if (res.status !== 302 || !cookie) return false
      return (await fetch(`http://localhost:${PORT}/api/state`, { headers: { cookie } })).status === 200
    })

    const bad = Object.entries(checks).filter(([, v]) => v !== true && !v || typeof v === 'string' && /gave/.test(v))
    for (const [name, value] of Object.entries(checks)) console.log(`${value && !/ gave /.test(value) ? 'ok  ' : 'FAIL'} ${name} ${value === true ? '' : `(${value})`}`)
    if (consoleErrors.length) {
      console.log('\nconsole errors:')
      for (const e of consoleErrors) console.log(`  ${e}`)
    }
    if (bad.length || consoleErrors.length) throw new Error('smoke failed')
    console.log('\nsmoke ok')
  } finally {
    await cleanup()
  }
}

main().catch((e) => {
  console.error(e.message || e)
  process.exit(1)
})
