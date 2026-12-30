// A headless Chrome showing the editor (a bridge of its own on a free port), for the
// end-to-end checks: evaluate in the editor or in the previewed page, click and type.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import net from 'node:net'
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

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const MOD = process.platform === 'darwin' ? 4 : 2

// Free ports, held together so that no two are the same.
async function freePorts(count) {
  const servers = await Promise.all(
    Array.from({ length: count }, () => new Promise((resolve, reject) => {
      const server = net.createServer().on('error', reject)
      server.listen(0, '127.0.0.1', () => resolve(server))
    })),
  )
  const ports = servers.map((server) => server.address().port)
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  return ports
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl)
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
}

// The web editor, on a bridge of its own.
async function startBridge({ PORT, PREVIEW, ROOT, TOKEN }) {
  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    cwd: REPO,
    env: { ...process.env, HOME: ROOT, [BRIDGE_ENV.port]: String(PORT), [BRIDGE_ENV.previewPort]: String(PREVIEW), [BRIDGE_ENV.root]: ROOT, [BRIDGE_ENV.token]: TOKEN },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (d) => String(d).includes(`${BRIDGE_ENV_PREFIX}_READY`) && resolve())
    server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))
    server.on('exit', (code) => reject(new Error(`server exited ${code}`)))
  })
  return { url: (file) => `http://127.0.0.1:${PORT}/?t=${TOKEN}&file=${encodeURIComponent(file)}`, stop: () => server.kill() }
}

// `files`: (session facts) => { name: text }, written to a folder that is the root.
// `open`: the one the editor starts with. `start`: the editor, if not the web one;
// `frame`: its preview iframe.
export async function openSession({ files, open, width = 1200, height = 900, start = startBridge, frame = '#page' }) {
  if (!CHROME) throw new Error('Chrome not found. Set CHROME_PATH to the executable.')
  const [PORT, PREVIEW, DEBUG] = await freePorts(3)
  const TOKEN = 'smoke-' + Math.random().toString(36).slice(2)
  const ROOT = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), `${PRODUCT_SLUG}-smoke-`))
  const PROFILE = await fs.mkdtemp(path.join(os.tmpdir(), `${PRODUCT_SLUG}-chrome-`))
  for (const [name, text] of Object.entries(files({ PORT, ROOT }))) await fs.writeFile(path.join(ROOT, name), text)

  const editor = await start({ PORT, PREVIEW, ROOT, TOKEN })
  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${DEBUG}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--no-default-browser-check', '--use-mock-keychain', '--disable-gpu', `--window-size=${width},${height}`, 'about:blank'],
    { stdio: 'ignore' },
  )
  const cleanup = async () => {
    chrome.kill()
    editor.stop()
    await sleep(150)
    await fs.rm(PROFILE, { recursive: true, force: true }).catch(() => {})
    await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
  }

  try {
    let ws
    for (let i = 0; i < 100 && !ws; i++) {
      await sleep(200)
      const targets = await fetch(`http://127.0.0.1:${DEBUG}/json`).then((r) => r.json()).catch(() => [])
      const page = targets.find((t) => t.type === 'page')
      if (page) ws = await connect(page.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('no DevTools target')

    let id = 0
    const pending = new Map()
    const errors = []
    const dialogs = []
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
      // the browser's "leave this page?": taken note of, and answered yes
      if (msg.method === 'Page.javascriptDialogOpening') {
        dialogs.push(msg.params.type)
        void send('Page.handleJavaScriptDialog', { accept: true })
      }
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
      const f = await evalTop(`(() => { const r = document.querySelector('${frame}').getBoundingClientRect(); return { x: r.left, y: r.top } })()`)
      const r = await evalPage(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.scrollIntoView({block:'center'}); const r = e.getBoundingClientRect(); return { x: r.left + Math.min(20, r.width / 2), y: r.top + r.height / 2 } })()`)
      return { x: f.x + r.x, y: f.y + r.y }
    }
    const mouse = async (type, p, clickCount = 1) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount })
    const click = async (p, count = 1) => {
      await mouse('mouseMoved', p)
      for (let i = 1; i <= count; i++) {
        await mouse('mousePressed', p, i)
        await mouse('mouseReleased', p, i)
      }
    }
    // (a native <dialog> closes on Escape only when the key code says so)
    const CODES = { Enter: 13, Escape: 27, Tab: 9, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, F10: 121 }
    const key = async (k, modifiers = 0) => {
      const code = k.length === 1 ? `Key${k.toUpperCase()}` : k
      const text = k === 'Enter' ? '\r' : k.length === 1 && !modifiers ? k : undefined
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, modifiers, text, windowsVirtualKeyCode: CODES[k] ?? (k.length === 1 ? k.toUpperCase().charCodeAt(0) : 0) })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers })
    }
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await send('Runtime.enable')
    await send('Page.enable')
    const show = async (file) => {
      await send('Page.navigate', { url: editor.url(file) })
      await waitFor(() => evalTop(`!!document.querySelector('${frame}')`), 'editor iframe')
      await waitFor(() => evalPage(`!!document.querySelector('[data-rh-loc]') && document.readyState === 'complete'`), 'instrumented page')
    }
    await show(path.join(ROOT, open))
    return { PORT, TOKEN, ROOT, send, evalTop, evalPage, waitFor, pointOf, mouse, click, key, show, errors, dialogs, cleanup }
  } catch (e) {
    await cleanup()
    throw e
  }
}

// A script's checks: print each, and fail the run if any did.
export function checker(name) {
  const failures = []
  const check = (ok, what) => {
    console.log(`${ok ? '✔' : '✖'} ${what}`)
    if (!ok) failures.push(what)
  }
  const report = () => {
    if (failures.length) {
      console.error(`\n${name}: ${failures.length} failed`)
      process.exit(1)
    }
    console.log(`\n${name}: ok`)
  }
  return { check, report }
}
