#!/usr/bin/env node
// Screenshots for the landing page: the editor showing site/demo/report.html with
// a card selected and the ⌘L popover open, in English and Chinese, light theme.
//   node scripts/site-shots.mjs   → site/assets/demo.en.png, demo.zh.png, og.png
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX } from '../server/product.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHROME = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const PORT = 4700 + Math.floor(Math.random() * 60)
const TOKEN = 'shots-' + Math.random().toString(36).slice(2)
const ROOT = path.join(await fs.realpath(os.tmpdir()), `righthtml-shots-${process.pid}`)
const PROFILE = path.join(os.tmpdir(), `righthtml-shots-chrome-${process.pid}`)
const W = 1360
const H = 850

const INSTRUCTION = { en: 'Shorten this title and make the card red', zh: '标题缩短，卡片改成红色' }

async function shoot(lang) {
  await fs.rm(ROOT, { recursive: true, force: true })
  await fs.mkdir(ROOT, { recursive: true })
  const file = path.join(ROOT, 'q3-review.html')
  await fs.copyFile(path.join(REPO, 'site/demo/report.html'), file)
  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    env: { ...process.env, HOME: ROOT, [BRIDGE_ENV.port]: String(PORT), [BRIDGE_ENV.root]: ROOT, [BRIDGE_ENV.token]: TOKEN, [BRIDGE_ENV.previewPort]: String(PORT + 2) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT + 1}`, `--user-data-dir=${PROFILE}`, '--no-first-run', '--use-mock-keychain', '--hide-scrollbars', `--window-size=${W},${H}`, 'about:blank'], { stdio: 'ignore' })
  try {
    await new Promise((res, rej) => {
      server.stdout.on('data', (d) => String(d).includes(`${BRIDGE_ENV_PREFIX}_READY`) && res())
      server.on('exit', rej)
    })
    let ws
    for (let i = 0; i < 50 && !ws; i++) {
      await sleep(200)
      const t = await fetch(`http://127.0.0.1:${PORT + 1}/json`).then((r) => r.json()).catch(() => [])
      const p = t.find((x) => x.type === 'page')
      if (p) ws = await new Promise((res) => { const s = new WebSocket(p.webSocketDebuggerUrl); s.onopen = () => res(s); s.onerror = () => res(null) })
    }
    let id = 0
    const pending = new Map()
    const frames = []
    const ctxs = new Map()
    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id)
        pending.delete(msg.id)
        return msg.error ? rej(new Error(msg.error.message)) : res(msg.result)
      }
      if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
        frames.push(msg.params.sessionId)
        void send('Runtime.enable', {}, msg.params.sessionId)
      }
      if (msg.method === 'Runtime.executionContextCreated') {
        const sid = msg.sessionId || ''
        if (!ctxs.has(sid)) ctxs.set(sid, [])
        ctxs.get(sid).push(msg.params.context)
      }
    }
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
      const n = ++id
      pending.set(n, { res, rej })
      ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
    const top = async (e) => (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true })).result.value
    const page = async (e) => {
      for (const sid of [...frames].reverse()) {
        const c = (ctxs.get(sid) || []).filter((x) => x.auxData?.isDefault).pop()
        if (c) return (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, contextId: c.id }, sid)).result?.value
      }
      const tree = await send('Page.getFrameTree')
      const fid = tree.frameTree.childFrames?.[0]?.frame.id
      const c = (ctxs.get('') || []).filter((x) => x.auxData?.frameId === fid && x.auxData?.isDefault).pop()
      return (await send('Runtime.evaluate', { expression: e, awaitPromise: true, returnByValue: true, contextId: c.id })).result?.value
    }
    const until = async (fn) => { for (let i = 0; i < 100; i++) { try { if (await fn()) return } catch {} await sleep(100) } throw new Error('timeout') }

    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `try { localStorage.setItem('mir-prefs', JSON.stringify({ lang: '${lang}', theme: 'light' })) } catch {}` })
    await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?t=${TOKEN}&file=${encodeURIComponent(file)}` })
    await until(() => top(`!!document.querySelector('#page')`))
    await until(() => page(`document.readyState === 'complete' && !!document.querySelector('.kpi h3')`))
    await sleep(400)
    // hover outline on the bar, select the long KPI title
    const at = async (sel) => {
      const f = await top(`(() => { const r = document.querySelector('#page').getBoundingClientRect(); return { x: r.left, y: r.top } })()`)
      const r = await page(`(() => { const r = document.querySelectorAll(${JSON.stringify(sel)})[0].getBoundingClientRect(); return { x: r.left + 30, y: r.top + r.height / 2 } })()`)
      return { x: f.x + r.x, y: f.y + r.y }
    }
    const p = await at('.kpi:nth-child(2) h3')
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 })
    await sleep(200)
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'l', code: 'KeyL', modifiers: process.platform === 'darwin' ? 4 : 2 })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'l', code: 'KeyL', modifiers: process.platform === 'darwin' ? 4 : 2 })
    await until(() => top(`!!document.querySelector('.qp textarea')`))
    await send('Input.insertText', { text: INSTRUCTION[lang] })
    const hov = await at('.bar i')
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hov.x, y: hov.y })
    await sleep(400)
    const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    const out = path.join(REPO, `site/assets/demo.${lang}.png`)
    await fs.writeFile(out, Buffer.from(shot.data, 'base64'))
    if (lang === 'en') {
      await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 630, deviceScaleFactor: 1, mobile: false })
      await sleep(400)
      const og = await send('Page.captureScreenshot', { format: 'png' })
      await fs.writeFile(path.join(REPO, 'site/assets/og.png'), Buffer.from(og.data, 'base64'))
    }
    console.log('wrote', out)
  } finally {
    chrome.kill()
    server.kill()
    await sleep(300)
    await fs.rm(PROFILE, { recursive: true, force: true }).catch(() => {})
    await fs.rm(ROOT, { recursive: true, force: true }).catch(() => {})
  }
}

await shoot('en')
await shoot('zh')
