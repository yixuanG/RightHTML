#!/usr/bin/env node
// Records the footage the RightHTML demo video is cut from: the real RightHTML editor
// (with its sandboxed #page preview iframe) beside T3 Code, stepped one frame at a time
// at 60 fps.
//
// Output: demo/public/<lang>/frames/*.jpg and demo/public/<lang>/timeline.json
// Usage:  node demo/record/footage.mjs [--lang en|zh] [--still out.png]
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_ENV, BRIDGE_ENV_PREFIX, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER, PRODUCT_SLUG } from '../../server/product.mjs'
import story from '../story.json' with { type: 'json' }
import { chatHtml } from './chat.mjs'

const DEMO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO = path.resolve(DEMO, '..')
const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const LANG = option('--lang', 'en') === 'zh' ? 'zh' : 'en'
const STILL = option('--still', '')
const OUT = path.join(DEMO, 'public', LANG)

const { fps: FPS, stage: STAGE, deviceScaleFactor: DSF, camera: CAM } = story
const FRAME_MS = 1000 / FPS

const CHROME =
  process.env.CHROME_PATH ||
  [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].find((p) => existsSync(p))

const die = (message) => {
  console.error(`footage: ${message}`)
  process.exit(1)
}
if (!existsSync(path.join(REPO, 'web/dist/index.html'))) die('web/dist is missing. Run `npm run build` in the repo root first.')
if (!CHROME) die('Chrome not found. Set CHROME_PATH to the executable.')

// ---------------------------------------------------------------------------
// Localized dark-obsidian Q3 Growth Review HTML page & AI edit replacements.
// Sized to sit cleanly inside the 794x756 preview pane with crisp typography.
// ---------------------------------------------------------------------------

const PAGE_STYLE = `  :root {
    --ink: #f1f5f9;
    --mute: #94a3b8;
    --mute-2: #64748b;
    --line: rgba(255, 255, 255, 0.085);
    --bg: #0c0d11;
    --card: #13161f;
    --cyan: #38bdf8;
    --green: #34d399;
    --red: #fb7185;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font: 14px/1.55 -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Noto Sans CJK SC', 'Helvetica Neue', sans-serif;
    color: var(--ink);
    background: radial-gradient(90% 42% at 50% 0%, rgba(56, 189, 248, 0.07), transparent 60%), var(--bg);
    -webkit-font-smoothing: antialiased;
  }
  header { padding: 26px 34px 16px; border-bottom: 1px solid var(--line); }
  .kicker { font: 600 10.5px/1 'SF Mono', ui-monospace, Menlo, monospace; letter-spacing: 0.14em; text-transform: uppercase; color: var(--cyan); }
  h1 { font: 700 28px/1.18 -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang SC', 'Noto Sans CJK SC', sans-serif; margin: 8px 0 6px; letter-spacing: -0.02em; color: #f8fafc; }
  .meta { color: var(--mute); font-size: 12.5px; display: block; padding: 2px 6px; margin-left: -6px; border-radius: 4px; }
  main { padding: 22px 34px 30px; }
  .kpis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin: 0 0 24px; }
  .kpi {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 14px 16px 15px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
  .kpi h3 { margin: 0 0 8px; font-size: 12px; font-weight: 500; line-height: 1.35; color: var(--mute); }
  .kpi .v { font: 700 26px/1.05 'SF Pro Display', -apple-system, sans-serif; letter-spacing: -0.02em; color: #f8fafc; }
  .kpi .d { font-size: 12px; font-weight: 500; color: var(--green); margin-top: 7px; }
  .kpi .d.down { color: var(--red); }
  .kpi.alert {
    background: linear-gradient(180deg, rgba(244, 63, 94, 0.16), rgba(159, 18, 57, 0.09));
    border-color: rgba(251, 113, 133, 0.48);
    box-shadow: 0 0 24px rgba(244, 63, 94, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
  .kpi-top { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-bottom: 8px; }
  .kpi-top h3 { margin: 0; color: #fecdd3; font-weight: 600; }
  .kpi-top .tag {
    font: 700 9.5px/1 'SF Mono', ui-monospace, Menlo, monospace;
    letter-spacing: 0.08em; text-transform: uppercase;
    padding: 3px 6px; border-radius: 999px;
    background: rgba(244, 63, 94, 0.24); border: 1px solid rgba(251, 113, 133, 0.5); color: #fecdd3;
    flex: none;
  }
  h2 { font: 600 17px/1.3 -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang SC', 'Noto Sans CJK SC', sans-serif; margin: 22px 0 8px; letter-spacing: -0.01em; color: #f8fafc; }
  p { margin: 0 0 12px; max-width: 66ch; color: #cbd5e1; font-size: 13.5px; }
  .bars { display: grid; gap: 8px; margin: 12px 0 20px; }
  .bar { display: grid; grid-template-columns: 88px 1fr 38px; align-items: center; gap: 10px; font-size: 12.5px; color: var(--mute); }
  .bar .track { height: 7px; border-radius: 999px; background: rgba(255, 255, 255, 0.07); overflow: hidden; }
  .bar i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, #0284c7, #38bdf8); }
  .bar b { font-weight: 600; color: #e2e8f0; text-align: right; font-family: 'SF Mono', ui-monospace, Menlo, monospace; font-size: 12px; }
  .callout {
    display: flex; align-items: baseline; gap: 10px;
    border-left: 3px solid rgba(148, 163, 184, 0.45);
    padding: 10px 14px;
    border-radius: 0 8px 8px 0;
    background: rgba(255, 255, 255, 0.03);
    margin-top: 14px;
  }
  .callout .lbl { font: 600 11px/1 'SF Mono', ui-monospace, Menlo, monospace; text-transform: uppercase; letter-spacing: 0.08em; color: var(--mute-2); flex: none; }
  .callout p { margin: 0; font-size: 13px; color: var(--mute); }
  .callout.live {
    align-items: center;
    border-left: 0;
    border: 1px solid rgba(251, 191, 36, 0.36);
    border-radius: 999px;
    padding: 9px 16px;
    background: linear-gradient(90deg, rgba(251, 191, 36, 0.12), rgba(251, 191, 36, 0.04));
    box-shadow: 0 4px 20px rgba(0, 0, 0, 0.3);
  }
  .callout.live .dot { width: 8px; height: 8px; border-radius: 50%; background: #fbbf24; box-shadow: 0 0 10px #fbbf24; flex: none; }
  .callout.live .status {
    font: 700 10.5px/1 'SF Mono', ui-monospace, Menlo, monospace;
    letter-spacing: 0.08em; text-transform: uppercase; color: #fde68a; flex: none;
  }
  .callout.live p { color: #fef3c7; font-size: 12.5px; }`

const CONTENT = {
  en: {
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Q3 Growth Review</title>
<style>
${PAGE_STYLE}
</style>
</head>
<body>
<header>
  <div class="kicker">Board update · Q3 2026</div>
  <h1>Q3 Growth Review</h1>
  <div class="meta">Prepared by the growth team · Draft 3</div>
</header>
<main>
  <section class="kpis">
    <div class="kpi"><h3>Monthly active users</h3><div class="v">1.84M</div><div class="d">▲ 18% vs Q2</div></div>
    <div class="kpi"><h3>Paid conversion rate across all self-serve plans</h3><div class="v">4.7%</div><div class="d down">▼ 0.3 pt vs Q2</div></div>
    <div class="kpi"><h3>Net revenue retention</h3><div class="v">112%</div><div class="d">▲ 4 pt vs Q2</div></div>
  </section>
  <h2>What moved the numbers</h2>
  <p>Activation climbed after the new onboarding checklist shipped in July: 61% of new teams now invite a second member in their first week, up from 44%.</p>
  <div class="bars">
    <div class="bar"><span>Onboarding</span><div class="track"><i style="width:61%"></i></div><b>61%</b></div>
    <div class="bar"><span>Templates</span><div class="track"><i style="width:38%"></i></div><b>38%</b></div>
  </div>
  <h2>Risks for Q4</h2>
  <p>Conversion slipped on annual plans after the August price update. We expect the October pricing test to recover most of the gap.</p>
  <div class="callout"><span class="lbl">Note</span><p>Numbers are preliminary until finance closes the quarter on October 9.</p></div>
</main>
</body>
</html>
`,
    typed: ' · Final',
    typedCheck: 'Final',
    card: {
      instruction: 'Shorten title and highlight card as red alert',
      before: '    <div class="kpi"><h3>Paid conversion rate across all self-serve plans</h3><div class="v">4.7%</div><div class="d down">▼ 0.3 pt vs Q2</div></div>',
      after: '    <div class="kpi alert"><div class="kpi-top"><h3>Self-serve conversion</h3><span class="tag">ALERT</span></div><div class="v">4.7%</div><div class="d down">▼ 0.3 pt vs Q2</div></div>',
    },
    callout: {
      instruction: 'Turn into a pill status bar with live dot',
      before: '  <div class="callout"><span class="lbl">Note</span><p>Numbers are preliminary until finance closes the quarter on October 9.</p></div>',
      after: '  <div class="callout live"><span class="dot"></span><span class="status">PRELIMINARY</span><p>Finance closes Q3 books on Oct 9 · subject to final audit</p></div>',
    },
    find: {
      title: 'Q3 Growth Review',
      cardChanged: 'Self-serve conversion',
      calloutChanged: 'PRELIMINARY',
    },
  },
  zh: {
    html: `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Q3 增长复盘</title>
<style>
${PAGE_STYLE}
</style>
</head>
<body>
<header>
  <div class="kicker">季度经营复盘 · 2026 Q3</div>
  <h1>Q3 增长复盘报告</h1>
  <div class="meta">增长团队整理 · 第 3 稿</div>
</header>
<main>
  <section class="kpis">
    <div class="kpi"><h3>月活跃用户</h3><div class="v">1.84M</div><div class="d">▲ 较 Q2 +18%</div></div>
    <div class="kpi"><h3>全自助套餐付费转化率（年度及月度）</h3><div class="v">4.7%</div><div class="d down">▼ 较 Q2 -0.3 pt</div></div>
    <div class="kpi"><h3>净收入留存率</h3><div class="v">112%</div><div class="d">▲ 较 Q2 +4 pt</div></div>
  </section>
  <h2>核心增长驱动</h2>
  <p>7 月上线新版引导清单后激活率显著提升：61% 的新团队在首周内邀请了第二位成员，较此前 44% 大幅抬升。</p>
  <div class="bars">
    <div class="bar"><span>新手引导</span><div class="track"><i style="width:61%"></i></div><b>61%</b></div>
    <div class="bar"><span>模板复用</span><div class="track"><i style="width:38%"></i></div><b>38%</b></div>
  </div>
  <h2>Q4 重点风险</h2>
  <p>8 月年付价格调整后转化略有回落，预计 10 月分级定价实验可收回大部分缺口。</p>
  <div class="callout"><span class="lbl">备注</span><p>当前为初步口径，以 10 月 9 日财务关账数据为准。</p></div>
</main>
</body>
</html>
`,
    typed: [' ', '·', ' ', '终稿'],
    typedCheck: '终稿',
    card: {
      instruction: ['缩短', '标题', '，', '卡片', '改成', '红色', '警示'],
      before: '    <div class="kpi"><h3>全自助套餐付费转化率（年度及月度）</h3><div class="v">4.7%</div><div class="d down">▼ 较 Q2 -0.3 pt</div></div>',
      after: '    <div class="kpi alert"><div class="kpi-top"><h3>自助付费转化率</h3><span class="tag">需关注</span></div><div class="v">4.7%</div><div class="d down">▼ 较 Q2 -0.3 pt</div></div>',
    },
    callout: {
      instruction: ['改成', '带', '状态', '圆点', '的', '提示条'],
      before: '  <div class="callout"><span class="lbl">备注</span><p>当前为初步口径，以 10 月 9 日财务关账数据为准。</p></div>',
      after: '  <div class="callout live"><span class="dot"></span><span class="status">待关账</span><p>财务将于 10 月 9 日完成 Q3 关账 · 最终口径以审计为准</p></div>',
    },
    find: {
      title: 'Q3 增长复盘报告',
      cardChanged: '自助付费转化率',
      calloutChanged: '待关账',
    },
  },
}[LANG]

const text = (t) => (Array.isArray(t) ? t.join('') : t)

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

function rng(seed) {
  return () => {
    seed |= 0
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const rand = rng(11)

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2)
function travel(t) {
  const main = 0.84
  if (t < main) return easeInOut(t / main) * 1.012
  const s = (t - main) / (1 - main)
  return 1.012 - 0.012 * (1 - (1 - s) ** 2)
}
const travelFrames = (dist) => Math.round(Math.min(52, Math.max(24, 20 + dist / 22)))

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    ws.onopen = () => resolve(ws)
    ws.onerror = reject
  })
}

// ---------------------------------------------------------------------------
// Stepped clock installed in host + editor documents (not the sandboxed #page
// preview, which has minimal transient animations and reloads on AI edits).
// ---------------------------------------------------------------------------

const CLOCK = String.raw`(() => {
  const b = (fn) => fn.bind(window)
  const real = { setTimeout: b(setTimeout), clearTimeout: b(clearTimeout), setInterval: b(setInterval), clearInterval: b(clearInterval), raf: b(requestAnimationFrame), caf: b(cancelAnimationFrame), now: performance.now.bind(performance), Date }
  let engaged = false, now = 0, base = 0, epoch = 0, seq = 1
  const timers = new Map(), rafs = new Map(), realIds = new Map()
  const run = (fn, args) => { try { typeof fn === 'function' ? fn(...args) : (0, eval)(String(fn)) } catch (e) { reportError(e) } }
  const add = (fn, ms, args, every) => { const id = seq++; timers.set(id, { at: now + Math.max(0, +ms || 0), fn, args, every: every ? Math.max(1, +ms || 0) : 0, seq: id }); return id }
  window.setTimeout = (fn, ms, ...args) => { if (!engaged) { const id = seq++; realIds.set(id, real.setTimeout(() => { realIds.delete(id); run(fn, args) }, ms)); return id } return add(fn, ms, args, false) }
  window.setInterval = (fn, ms, ...args) => { if (!engaged) { const id = seq++; realIds.set(id, real.setInterval(() => run(fn, args), ms)); return id } return add(fn, ms, args, true) }
  window.clearTimeout = window.clearInterval = (id) => { timers.delete(id); if (realIds.has(id)) { real.clearTimeout(realIds.get(id)); real.clearInterval(realIds.get(id)); realIds.delete(id) } }
  window.requestAnimationFrame = (cb) => { if (!engaged) return real.raf(cb); const id = seq++; rafs.set(id, cb); return id }
  window.cancelAnimationFrame = (id) => { rafs.delete(id); real.caf(id) }
  performance.now = () => (engaged ? base + now : real.now())
  class FakeDate extends real.Date {
    constructor(...a) { a.length ? super(...a) : super(engaged ? epoch + now : real.Date.now()) }
    static now() { return engaged ? epoch + now : real.Date.now() }
  }
  window.Date = FakeDate
  window.__clock = {
    engage() { if (engaged) return; base = real.now(); epoch = real.Date.now(); now = 0; engaged = true },
    advance(ms) {
      const until = now + ms
      for (;;) {
        let next = null
        for (const t of timers.values()) if (t.at <= until && (!next || t.at < next.at || (t.at === next.at && t.seq < next.seq))) next = t
        if (!next) break
        const id = [...timers].find(([, t]) => t === next)[0]
        now = Math.max(now, next.at)
        if (next.every) { next.at += next.every; next.seq = seq++ } else timers.delete(id)
        run(next.fn, next.args)
      }
      now = until
      const cbs = [...rafs.values()]
      rafs.clear()
      for (const cb of cbs) run(cb, [base + now])
    },
  }
})()`

// ---------------------------------------------------------------------------
// In-page helpers for host + editor shell
// ---------------------------------------------------------------------------

const PAGE_HELPERS = String.raw`(() => {
  const frame = () => document.querySelector('#editor')
  const ed = () => frame().contentWindow
  const docs = () => [document, ed().document]
  window.__demo = {
    ed,
    pageOrigin() {
      const fr = frame().getBoundingClientRect()
      const pg = ed().document.querySelector('#page')?.getBoundingClientRect()
      return pg ? { x: fr.left + pg.left, y: fr.top + pg.top, w: pg.width, h: pg.height } : { x: fr.left, y: fr.top, w: fr.width, h: fr.height }
    },
    tick(t) {
      for (const d of docs()) {
        for (const a of d.getAnimations()) {
          if (a.__t0 === undefined) {
            a.__t0 = t
            try { a.pause() } catch {}
          }
          const local = t - a.__t0
          const end = a.effect ? a.effect.getComputedTiming().endTime : 0
          if (end !== Infinity && local >= end) { try { a.finish() } catch {} }
          else a.currentTime = local
        }
      }
      const o = frame().getBoundingClientRect()
      const toasts = [...ed().document.querySelectorAll('#toasts .toast:not(.out)')].map((el) => {
        const r = el.getBoundingClientRect()
        return [+(r.left + o.left).toFixed(1), +(r.top + o.top).toFixed(1), +r.width.toFixed(1), +r.height.toFixed(1)]
      })
      return { toasts, caret: __demo.caret() }
    },
    caret() {
      const w = ed()
      const d = w.document
      if (!document.hasFocus() || document.activeElement !== frame()) return null
      const a = d.activeElement
      const o = frame().getBoundingClientRect()
      const out = (x, y, h) => [+(x + o.left).toFixed(2), +(y + o.top).toFixed(2), +h.toFixed(2)]
      if (a && a.tagName === 'TEXTAREA') {
        if (a.selectionStart !== a.selectionEnd) return null
        const cs = w.getComputedStyle(a)
        const m = d.createElement('div')
        for (const k of ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderStyle', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'textIndent', 'tabSize', 'fontFeatureSettings'])
          m.style[k] = cs[k]
        Object.assign(m.style, { position: 'absolute', visibility: 'hidden', whiteSpace: 'pre-wrap', overflowWrap: 'break-word', top: '0', left: '-9999px', height: 'auto' })
        m.textContent = a.value.slice(0, a.selectionStart)
        const mk = d.createElement('span')
        mk.textContent = '\u200b'
        m.append(mk)
        d.body.append(m)
        const r = a.getBoundingClientRect()
        const x = r.left + parseFloat(cs.borderLeftWidth) + mk.offsetLeft - a.scrollLeft
        const y = r.top + parseFloat(cs.borderTopWidth) + mk.offsetTop - a.scrollTop
        const fs = parseFloat(cs.fontSize)
        const lh = mk.offsetHeight
        m.remove()
        return out(x, y + (lh - fs * 1.2) / 2, fs * 1.2)
      }
      return null
    },
    ink() {
      const out = []
      const fr = frame().getBoundingClientRect()
      const BOXES = '.me, .tool, .card, .pill, #box, .chip, #send, header, #bar, .qp, .toast, #status, #selinfo'
      for (const [d, o] of [[document, { left: 0, top: 0 }], [ed().document, fr]]) {
        const win = d.defaultView
        const clipOf = (node) => {
          let c = { l: -1e9, t: -1e9, r: 1e9, b: 1e9 }
          for (let el = node.parentElement; el && el !== d.documentElement; el = el.parentElement) {
            const cs = win.getComputedStyle(el)
            if (cs.overflow !== 'visible' || cs.overflowY !== 'visible') {
              const r = el.getBoundingClientRect()
              c = { l: Math.max(c.l, r.left), t: Math.max(c.t, r.top), r: Math.min(c.r, r.right), b: Math.min(c.b, r.bottom) }
            }
          }
          return c
        }
        const visible = (el) => {
          for (let e = el; e && e !== d.documentElement; e = e.parentElement) {
            const cs = win.getComputedStyle(e)
            if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return false
          }
          return true
        }
        const add = (r, c) => {
          const l = Math.max(r.left, c.l), t = Math.max(r.top, c.t), rr = Math.min(r.right, c.r), b = Math.min(r.bottom, c.b)
          if (rr - l > 0.5 && b - t > 0.5) out.push({ x: l + o.left, y: t + o.top, w: rr - l, h: b - t })
        }
        const walker = d.createTreeWalker(d.body, NodeFilter.SHOW_TEXT)
        const range = d.createRange()
        while (walker.nextNode()) {
          const n = walker.currentNode
          if (!n.textContent.trim() || !visible(n.parentElement)) continue
          const c = clipOf(n)
          range.selectNodeContents(n)
          for (const r of range.getClientRects()) add(r, c)
        }
        for (const el of d.querySelectorAll(BOXES)) {
          if (!visible(el)) continue
          add(el.getBoundingClientRect(), clipOf(el))
        }
      }
      return out
    },
    rect(r, inEditor = true) {
      const o = inEditor ? frame().getBoundingClientRect() : { left: 0, top: 0 }
      return { x: r.left + o.left, y: r.top + o.top, w: r.width, h: r.height }
    },
    union(rs) {
      const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
      const x2 = Math.max(...rs.map((r) => r.x + r.w)), y2 = Math.max(...rs.map((r) => r.y + r.h))
      return { x, y, w: x2 - x, h: y2 - y }
    },
  }
})()`

// ---------------------------------------------------------------------------
// Framing a hold: pick a camera pose inside `region` that contains `target`
// while cutting zero text lines or UI boxes.
// ---------------------------------------------------------------------------

function cutsAt(l, t, W, H, ink) {
  const cut = []
  for (const r of ink) {
    if (r.x >= l + W || r.x + r.w <= l || r.y >= t + H || r.y + r.h <= t) continue
    if (r.x >= l - 0.75 && r.x + r.w <= l + W + 0.75 && r.y >= t - 0.75 && r.y + r.h <= t + H + 0.75) continue
    cut.push(r)
  }
  return cut
}

function frameHold(name, target, ink, { region, zMin, zMax }) {
  let best = null
  const steps = (lo, hi, step) => {
    const out = []
    for (let v = lo; v < hi; v += step) out.push(v)
    out.push(hi)
    return out
  }
  for (let z = zMin; z <= zMax + 1e-9; z += 0.004) {
    const W = STAGE.width / z
    const H = STAGE.height / z
    const lLo = Math.max(region[0], target.x + target.w - W)
    const lHi = Math.min(region[1] - W, target.x)
    const tLo = Math.max(0, target.y + target.h - H)
    const tHi = Math.min(STAGE.height - H, target.y)
    if (lLo > lHi + 0.01 || tLo > tHi + 0.01) continue
    const pad = (r, m) => {
      const y = Math.max(0, r.y - m)
      return { ...r, y, h: Math.min(STAGE.height, r.y + r.h + m) - y }
    }
    const near = ink.map((r) => (r.soft ? r : pad(r, 4))).filter((r) => r.x < lHi + W && r.x + r.w > lLo && r.y < tHi + H && r.y + r.h > tLo)
    for (const l of steps(lLo, Math.max(lLo, lHi), 2)) {
      for (const t of steps(tLo, Math.max(tLo, tHi), 1)) {
        const cuts = cutsAt(l, t, W, H, near)
        const hard = cuts.filter((r) => !r.soft)
        const cost =
          hard.length * 1e4 +
          (cuts.length - hard.length) * 2000 +
          (z - zMin) * 300 +
          Math.abs(t + H / 2 - (target.y + target.h / 2)) * 0.4 +
          Math.abs(l + W / 2 - (target.x + target.w / 2)) * 0.1
        if (!best || cost < best.cost) best = { cost, z, l, t, W, H, cuts: hard, soft: cuts.length - hard.length }
      }
    }
  }
  if (!best) throw new Error(`no framing for ${name}`)
  const pose = {
    zoom: +best.z.toFixed(4),
    x: +((best.l + best.W / 2) / STAGE.width).toFixed(5),
    y: +((best.t + best.H / 2) / STAGE.height).toFixed(5),
    view: { x: +best.l.toFixed(1), y: +best.t.toFixed(1), w: +best.W.toFixed(1), h: +best.H.toFixed(1) },
  }
  if (best.soft) pose.softCuts = best.soft
  if (best.cuts.length) {
    console.warn(`\nfootage: ${name}: every framing cuts something; least: ${best.cuts.length}`)
    pose.cuts = best.cuts.length
  }
  return pose
}

async function main() {
  const port = 4540 + Math.floor(Math.random() * 25) * 4
  const debugPort = port + 1
  const previewPort = port + 2
  const token = 'demo-' + Math.random().toString(36).slice(2)

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), `${PRODUCT_SLUG}-footage-`))
  const root = path.join(tmp, 'workspace')
  const profile = path.join(tmp, 'chrome-profile')
  const fakeHome = path.join(tmp, 'home')
  const docPath = path.join(root, 'q3-review.html')
  await Promise.all([root, profile, fakeHome].map((d) => fs.mkdir(d, { recursive: true })))
  await fs.writeFile(docPath, CONTENT.html, 'utf8')

  const server = spawn(process.execPath, [path.join(REPO, 'server/index.mjs')], {
    cwd: REPO,
    env: {
      ...process.env,
      HOME: fakeHome,
      [BRIDGE_ENV.port]: String(port),
      [BRIDGE_ENV.previewPort]: String(previewPort),
      [BRIDGE_ENV.root]: root,
      [BRIDGE_ENV.token]: token,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const chromeArgs = [
    '--headless=new',
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profile}`,
    `--window-size=${STAGE.width},${STAGE.height}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--use-mock-keychain',
    '--hide-scrollbars',
    '--disable-smooth-scrolling',
    '--force-color-profile=srgb',
    '--font-render-hinting=none',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] : []),
    'about:blank',
  ]
  const chrome = spawn(CHROME, chromeArgs, { stdio: 'ignore' })

  let cleaned = false
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true
    for (const p of [chrome, server]) try { p.kill('SIGTERM') } catch {}
    await sleep(200)
    for (const p of [chrome, server]) try { p.kill('SIGKILL') } catch {}
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
  }
  const onSignal = (sig) => void cleanup().finally(() => process.exit(sig === 'SIGINT' ? 130 : 143))
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  let ws = null
  let modPoll = null
  try {
    await new Promise((resolve, reject) => {
      server.stdout.on('data', (d) => String(d).includes(`${BRIDGE_ENV_PREFIX}_READY`) && resolve())
      server.stderr.on('data', (d) => process.stderr.write(`[server] ${d}`))
      server.on('exit', (code) => reject(new Error(`server exited ${code}`)))
    })
    for (let i = 0; i < 60 && !ws; i++) {
      await sleep(150)
      const targets = await fetch(`http://127.0.0.1:${debugPort}/json`).then((r) => r.json()).catch(() => [])
      const pageTarget = targets.find((t) => t.type === 'page')
      if (pageTarget) ws = await connectWs(pageTarget.webSocketDebuggerUrl).catch(() => null)
    }
    if (!ws) throw new Error('could not attach to Chrome DevTools target')

    // --- CDP plumbing (multi-target to reach opaque sandboxed #page) ------
    let msgId = 0
    const pending = new Map()
    const listeners = new Map()
    const consoleErrors = []
    const iframeSessions = [] // newest last
    const ctxs = new Map() // sessionId -> execution contexts

    const send = (method, params = {}, sessionId) =>
      new Promise((resolve, reject) => {
        const id = ++msgId
        pending.set(id, { resolve, reject })
        ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
      })

    ws.onmessage = (m) => {
      const msg = JSON.parse(m.data)
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)
        pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
        return
      }
      if (msg.method === 'Target.attachedToTarget' && msg.params.targetInfo.type === 'iframe') {
        const sid = msg.params.sessionId
        iframeSessions.push({ sid, url: msg.params.targetInfo.url || '' })
        void send('Runtime.enable', {}, sid).catch(() => {})
      } else if (msg.method === 'Target.detachedFromTarget') {
        const sid = msg.params.sessionId
        const idx = iframeSessions.findIndex((x) => x.sid === sid)
        if (idx >= 0) iframeSessions.splice(idx, 1)
        ctxs.delete(sid)
      } else if (msg.method === 'Runtime.executionContextCreated') {
        const sid = msg.sessionId || ''
        if (!ctxs.has(sid)) ctxs.set(sid, [])
        ctxs.get(sid).push(msg.params.context)
      } else if (msg.method === 'Runtime.executionContextDestroyed') {
        const sid = msg.sessionId || ''
        if (ctxs.has(sid)) ctxs.set(sid, ctxs.get(sid).filter((c) => c.id !== msg.params.executionContextId))
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '))
      } else if (msg.method === 'Runtime.exceptionThrown') {
        consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text)
      }
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params)
    }
    const on = (method, fn) => listeners.set(method, [...(listeners.get(method) ?? []), fn])

    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (r.exceptionDetails) {
        throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'eval failed')
      }
      return r.result.value
    }
    const inEditor = (body) => evaluate(`(() => { const w = __demo.ed(); const d = w.document; return (${body}) })()`)

    // Evaluate inside the live sandboxed #page preview iframe (served from previewPort).
    const inPage = async (expression) => {
      const candidates = [...iframeSessions].reverse()
      for (const { sid } of candidates) {
        const list = (ctxs.get(sid) || []).filter((x) => x.auxData?.isDefault)
        const c = list[list.length - 1]
        if (!c) continue
        try {
          const check = await send('Runtime.evaluate', { expression: '!!window.__rhRuntime', returnByValue: true, contextId: c.id }, sid)
          if (!check.result?.value) continue
          const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, contextId: c.id }, sid)
          if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? 'page eval failed')
          return r.result?.value
        } catch {}
      }
      return null
    }

    const apiFetch = async (urlPath, method = 'GET', body) => {
      const res = await fetch(`http://127.0.0.1:${port}${urlPath}`, {
        method,
        headers: {
          [BRIDGE_TOKEN_HEADER]: token,
          ...(method !== 'GET' ? { [BRIDGE_WRITE_HEADER]: '1', 'content-type': 'application/json' } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      if (!res.ok) throw new Error(`${method} ${urlPath} failed (${res.status})`)
      return res.json()
    }

    // Poll /api/quotes?mod=demo so RightHTML's quote popover sees an active composer bridge.
    modPoll = setInterval(() => void apiFetch('/api/quotes?mod=demo').catch(() => {}), 1000)
    await apiFetch('/api/quotes?mod=demo')

    // --- Page setup -------------------------------------------------------
    await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true })
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Emulation.setDeviceMetricsOverride', {
      width: STAGE.width,
      height: STAGE.height,
      deviceScaleFactor: DSF,
      mobile: false,
    })
    await send('Emulation.setEmulatedMedia', {
      media: 'screen',
      features: [
        { name: 'prefers-color-scheme', value: 'dark' },
        { name: 'prefers-reduced-motion', value: 'no-preference' },
      ],
    })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: CLOCK })
    // Spoof MacIntel so macOS shortcut labels (⌘L) appear consistently even when recording on Linux Colab.
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `try { Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }); localStorage.setItem('mir-prefs', JSON.stringify({ theme: 'dark', lang: ${JSON.stringify(LANG)}, scheme: 'codex' })) } catch {}`,
    })

    const origin = `http://127.0.0.1:${port}`
    const hostUrl = `${origin}/__demo/host.html`
    const editorSrc = `/?t=${encodeURIComponent(token)}&file=${encodeURIComponent(docPath)}&harness=claude`
    const hostHtml = chatHtml(LANG, editorSrc, STAGE)
    await send('Fetch.enable', { patterns: [{ urlPattern: `${origin}/__demo/*` }] })
    on('Fetch.requestPaused', (p) => {
      void send('Fetch.fulfillRequest', {
        requestId: p.requestId,
        responseCode: 200,
        responseHeaders: [{ name: 'content-type', value: 'text/html; charset=utf-8' }],
        body: Buffer.from(hostHtml).toString('base64'),
      })
    })
    await send('Page.navigate', { url: hostUrl })

    // Wait for both #editor shell and sandboxed #page iframe to finish loading.
    const deadline = Date.now() + 20000
    for (;;) {
      const ok = await inPage(`document.readyState === 'complete' && document.body && document.body.innerText.includes(${JSON.stringify(CONTENT.find.title)})`).catch(() => false)
      if (ok) break
      if (Date.now() > deadline) throw new Error('RightHTML preview did not load' + (consoleErrors.length ? ':\n' + consoleErrors.join('\n') : ''))
      await sleep(120)
    }

    await evaluate(PAGE_HELPERS)
    await inEditor(`d.fonts.ready.then(() => true)`)
    await evaluate(`document.fonts.ready.then(() => true)`)
    await inPage(`document.fonts.ready.then(() => true)`)

    // Align RightHTML's shell chrome with T3 Code's obsidian dark theme & hide blinking native carets.
    const EDITOR_DARK_CSS = `
      :root[data-scheme='codex'][data-theme='dark'] {
        --bg: #0c0d11;
        --bg-soft: #12141b;
        --surface-low: #101218;
        --line: rgba(255, 255, 255, 0.08);
        --line-strong: rgba(255, 255, 255, 0.14);
        --fg: #eef2f8;
        --fg-2: #9ba4b5;
        --fg-3: #646e7f;
        --accent: #38bdf8;
        --accent-soft: rgba(56, 189, 248, 0.16);
        --hover: #1d212c;
        --selected: #284266;
        --secondary: #1e222d;
        --ok: #34d399;
      }
      #page { background: #0c0d11 !important; }
      .qp textarea { caret-color: transparent !important; }
      .qp {
        background: #13161f !important;
        border-color: rgba(56, 189, 248, 0.34) !important;
        box-shadow: 0 18px 44px rgba(0, 0, 0, 0.72), 0 0 0 1px rgba(255, 255, 255, 0.05) inset !important;
      }
      .qp-quote {
        background: #0d1017 !important;
        border-left-color: #38bdf8 !important;
      }
      .qp-hint { visibility: hidden !important; }
      .qp-location { color: #7dd3fc !important; }
      .qp textarea {
        background: #0b0d13 !important;
        border-color: rgba(255, 255, 255, 0.14) !important;
      }
      .qp textarea:focus {
        border-color: #38bdf8 !important;
        box-shadow: 0 0 0 1px #38bdf8 !important;
      }
      .toast {
        background: #161a24 !important;
        color: #eef2f8 !important;
        border: 1px solid rgba(255, 255, 255, 0.12) !important;
      }
      .toast.ok {
        background: #0f2922 !important;
        color: #6ee7b7 !important;
        border: 1px solid rgba(52, 211, 153, 0.38) !important;
      }
    `
    await inEditor(`(d.head.append(Object.assign(d.createElement('style'), { textContent: ${JSON.stringify(EDITOR_DARK_CSS)} })), true)`)

    // Polish #page's rh-overlay shadow root (electric cyan select/flash, emerald edit box,
    // no blinking native caret or spellcheck squiggles). Re-applied after AI live-reload.
    const polishPage = async () => {
      await inPage(`(() => {
        document.body.spellcheck = false
        if (!document.getElementById('__rh_demo_style')) {
          const st = document.createElement('style')
          st.id = '__rh_demo_style'
          st.textContent = '[contenteditable] { caret-color: transparent !important; outline: none !important; }'
          document.head.appendChild(st)
        }
        const applyOverlay = () => {
          const host = document.querySelector('rh-overlay')
          const root = host && host.shadowRoot
          if (!root || root.getElementById('__rh_ov_style')) return !!root
          const s = document.createElement('style')
          s.id = '__rh_ov_style'
          s.textContent = \`
            .b { border-radius: 8px !important; }
            .hover { outline: 1.5px solid rgba(56, 189, 248, 0.85) !important; background: rgba(56, 189, 248, 0.06) !important; }
            .sel { outline: 2px solid #38bdf8 !important; background: rgba(56, 189, 248, 0.09) !important; box-shadow: 0 0 22px rgba(56, 189, 248, 0.22) !important; }
            .edit { outline: 2px dashed #34d399 !important; background: rgba(52, 211, 153, 0.07) !important; border-radius: 5px !important; }
            .flash { outline: 2.5px solid #38bdf8 !important; background: rgba(56, 189, 248, 0.16) !important; box-shadow: 0 0 26px rgba(56, 189, 248, 0.32) !important; transition: none !important; }
            .tag { background: #0f172a !important; color: #7dd3fc !important; border: 1px solid rgba(56, 189, 248, 0.45) !important; padding: 1px 7px !important; border-radius: 5px !important; box-shadow: 0 6px 16px rgba(0, 0, 0, 0.5) !important; }
            .tag.s { background: #0c2233 !important; color: #bae6fd !important; border: 1px solid rgba(56, 189, 248, 0.7) !important; }
          \`
          root.appendChild(s)
          return true
        }
        if (!applyOverlay()) {
          const mo = new MutationObserver(() => { if (applyOverlay()) mo.disconnect() })
          mo.observe(document.documentElement, { childList: true })
        }
        return true
      })()`)
    }
    await polishPage()

    await send('Emulation.setFocusEmulationEnabled', { enabled: true })
    await sleep(300)

    if (STILL) {
      const { data } = await send('Page.captureScreenshot', { format: 'png' })
      await fs.writeFile(path.resolve(STILL), Buffer.from(data, 'base64'))
      console.log(path.resolve(STILL))
      return
    }

    // --- Frame clock --------------------------------------------------------
    await fs.rm(OUT, { recursive: true, force: true })
    await fs.mkdir(path.join(OUT, 'frames'), { recursive: true })

    await evaluate('__clock.engage(); __demo.ed().__clock.engage()')

    const timeline = {
      lang: LANG,
      fps: FPS,
      stage: STAGE,
      deviceScaleFactor: DSF,
      frames: [],
      cursor: [],
      clicks: [],
      keys: [],
      captions: [],
      markers: {},
      poses: {},
      toasts: [],
      caret: [],
      caretColor: '#38bdf8',
      quotes: [],
      rects: {},
    }
    const cursor = { x: STAGE.width * 0.9, y: STAGE.height + 40, down: false, shown: true }
    let f = 0
    let lastHash = ''
    let fileIndex = -1
    let trackPageCaret = false
    const writes = new Set()
    const write = (file, buf) => {
      const p = fs.writeFile(file, buf).finally(() => writes.delete(p))
      writes.add(p)
    }

    const inputs = new Set()
    const input = (method, params) => {
      const p = send(method, params)
      inputs.add(p)
      p.catch(() => {}).finally(() => inputs.delete(p))
      return p
    }

    // Reads the collapsed caret inside #page when inline-editing text (Beat 2).
    const readPageCaret = async () => {
      const o = await evaluate('__demo.pageOrigin()')
      const r = await inPage(`(() => {
        const a = document.activeElement
        if (!a || !a.isContentEditable) return null
        const s = getSelection()
        if (!s || !s.rangeCount || !s.isCollapsed) return null
        const rg = s.getRangeAt(0)
        let rc = [...rg.getClientRects()].find((x) => x.height > 0)
        let x = rc ? rc.left : 0
        if (!rc && rg.startContainer.nodeType === 3 && rg.startOffset > 0) {
          const prev = document.createRange()
          prev.setStart(rg.startContainer, rg.startOffset - 1)
          prev.setEnd(rg.startContainer, rg.startOffset)
          rc = [...prev.getClientRects()].pop()
          x = rc ? rc.right : 0
        }
        if (!rc || !rc.height) return null
        return [x, rc.top, rc.height]
      })()`)
      return r ? [+(r[0] + o.x).toFixed(2), +(r[1] + o.y).toFixed(2), +r[2].toFixed(2)] : null
    }

    const frame = async () => {
      if (inputs.size) await Promise.all([...inputs])
      await evaluate(`__clock.advance(${FRAME_MS}); __demo.ed().__clock.advance(${FRAME_MS})`)
      const { toasts, caret: shellCaret } = await evaluate(`__demo.tick(${(f * FRAME_MS).toFixed(3)})`)
      const caret = shellCaret || (trackPageCaret ? await readPageCaret() : null)
      for (const r of toasts) timeline.toasts.push([f, ...r])
      timeline.caret.push(caret)
      const { data } = await send('Page.captureScreenshot', { format: 'jpeg', quality: 93, optimizeForSpeed: true })
      const hash = createHash('sha1').update(data).digest('hex')
      if (hash !== lastHash) {
        fileIndex++
        lastHash = hash
        write(path.join(OUT, 'frames', `${String(fileIndex).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'))
      }
      timeline.frames.push(fileIndex)
      timeline.cursor.push(cursor.shown ? [+cursor.x.toFixed(2), +cursor.y.toFixed(2), cursor.down ? 1 : 0] : null)
      f++
      if (writes.size > 24) await Promise.race(writes)
      if (f % 60 === 0) process.stdout.write(`\r${LANG}: ${f} frames`)
    }
    const hold = async (n) => {
      for (let i = 0; i < n; i++) await frame()
    }
    const until = async (label, cond, max = 600) => {
      for (let i = 0; i < max; i++) {
        if (await cond()) return
        await frame()
      }
      throw new Error(`timed out waiting for ${label}`)
    }
    const mark = (name) => (timeline.markers[name] = f)
    const caption = (n, side = false) => timeline.captions.push({ f, n, ...(side ? { side: true } : {}) })

    const mouse = (type, extra = {}) =>
      input('Input.dispatchMouseEvent', {
        type,
        x: cursor.x,
        y: cursor.y,
        button: cursor.down || type !== 'mouseMoved' ? 'left' : 'none',
        buttons: cursor.down ? 1 : 0,
        ...extra,
      })

    const moveTo = async (x, y, frames) => {
      const x0 = cursor.x
      const y0 = cursor.y
      const dist = Math.hypot(x - x0, y - y0)
      const n = frames ?? travelFrames(dist)
      const bow = Math.min(38, dist * 0.08)
      const nx = dist ? -(y - y0) / dist : 0
      const ny = dist ? (x - x0) / dist : 0
      for (let i = 1; i <= n; i++) {
        const p = travel(i / n)
        const arc = Math.sin(Math.min(1, p) * Math.PI) * bow
        cursor.x = x0 + (x - x0) * p + nx * arc
        cursor.y = y0 + (y - y0) * p + ny * arc
        if (i === n) {
          cursor.x = x
          cursor.y = y
        }
        mouse('mouseMoved')
        await frame()
      }
    }
    const click = async () => {
      timeline.clicks.push({ f, x: cursor.x, y: cursor.y })
      cursor.down = true
      mouse('mousePressed', { clickCount: 1 })
      await hold(4)
      cursor.down = false
      mouse('mouseReleased', { clickCount: 1 })
      await frame()
    }
    const key = (k) => ({
      key: k.key,
      code: k.code,
      windowsVirtualKeyCode: k.vk,
      modifiers: k.modifiers ?? 0,
    })
    const press = async (k, caps) => {
      if (caps) timeline.keys.push({ f, caps })
      input('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key(k) })
      await frame()
      await frame()
      input('Input.dispatchKeyEvent', { type: 'keyUp', ...key(k) })
      await frame()
    }
    const type = async (what, base = 5) => {
      const parts = Array.isArray(what) ? what : [...what]
      for (const ch of parts) {
        input('Input.insertText', { text: ch })
        const word = Array.isArray(what) && ch.length > 1
        let n = base * (word ? 2.4 : 1) + (rand() - 0.5) * base * 0.5
        if (ch === ' ') n += base * 0.35
        if (/[.,;:!?，。；：]$/.test(ch)) n += base * 0.9
        if (rand() < 0.06) n += base * 0.8
        await hold(Math.max(2, Math.round(n)))
      }
    }
    const CMD_L = { key: 'l', code: 'KeyL', vk: 76, modifiers: 4 }
    const ENTER = { key: 'Enter', code: 'Enter', vk: 13 }

    const hostRect = (sel) => evaluate(`__demo.rect(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(), false)`)
    const pageRect = async (sel) => {
      const o = await evaluate('__demo.pageOrigin()')
      const r = await inPage(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })()`)
      if (!r) throw new Error(`page element not found: ${sel}`)
      return { x: o.x + r.x, y: o.y + r.y, w: r.w, h: r.h }
    }
    const pageTextEnd = async (sel) => {
      const o = await evaluate('__demo.pageOrigin()')
      const r = await inPage(`(() => {
        const el = document.querySelector(${JSON.stringify(sel)})
        const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
        let node = null
        while (w.nextNode()) node = w.currentNode
        const rg = document.createRange()
        rg.setStart(node, node.length); rg.setEnd(node, node.length)
        const rc = rg.getBoundingClientRect()
        return { x: rc.left - 1, y: rc.top + rc.height / 2 }
      })()`)
      return { x: o.x + r.x, y: o.y + r.y }
    }
    const pageInk = async () => {
      const o = await evaluate('__demo.pageOrigin()')
      const boxes = await inPage(`(() => {
        const out = []
        const add = (r, soft = false) => {
          if (r.width > 0.5 && r.height > 0.5 && r.bottom > 0 && r.top < innerHeight)
            out.push({ x: r.left, y: Math.max(0, r.top), w: r.width, h: Math.min(innerHeight, r.bottom) - Math.max(0, r.top), ...(soft ? { soft: true } : {}) })
        }
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        const range = document.createRange()
        while (walker.nextNode()) {
          const n = walker.currentNode
          if (!n.textContent.trim()) continue
          range.selectNodeContents(n)
          for (const r of range.getClientRects()) add(r)
        }
        for (const el of document.querySelectorAll('.kpi, .callout, .bar, header')) add(el.getBoundingClientRect(), true)
        return out
      })()`)
      return (boxes || []).map((r) => ({ ...r, x: r.x + o.x, y: r.y + o.y }))
    }

    const EDITOR = [STAGE.chatWidth, STAGE.width]
    const CHAT = [0, STAGE.chatWidth]
    const pointerInk = () => ({ x: cursor.x - 2, y: cursor.y - 2, w: 21, h: 30 })
    const toastZone = async () => {
      const o = await evaluate(`__demo.rect(document.querySelector('#editor').getBoundingClientRect(), false)`)
      return { x: o.x + o.w / 2 - 170, y: STAGE.height - 58, w: 340, h: 46 }
    }
    const union = (rs) => {
      const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
      const x2 = Math.max(...rs.map((r) => r.x + r.w)), y2 = Math.max(...rs.map((r) => r.y + r.h))
      return { x, y, w: x2 - x, h: y2 - y }
    }
    const poseFor = async (name, target, region, zoom, more = []) => {
      const ink = [...(await evaluate('__demo.ink()')), ...(await pageInk()), pointerInk(), ...more]
      const zMin = Math.max(zoom, STAGE.width / (region[1] - region[0]))
      const x0 = Math.max(target.x, region[0])
      const x1 = Math.min(target.x + target.w, region[1])
      timeline.poses[name] = frameHold(name, { ...target, x: x0, w: x1 - x0 }, ink, { region, zMin, zMax: zMin + 0.35 })
      return ink
    }

    // ======================================================================
    // Beat 1: Whole dark dual-pane frame, still; pointer glides to .meta.
    // ======================================================================
    caption(1)
    mark('beat1')
    await hold(22)
    const metaEnd = await pageTextEnd('.meta')
    mark('enter')
    await moveTo(metaEnd.x, metaEnd.y, 34)
    await hold(6)

    // ======================================================================
    // Beat 2: Single-click .meta -> instant inline text edit -> type ' · Final'
    // -> press Enter -> byte-exact commit + "Edited <div> · Undo" + autosave!
    // ======================================================================
    mark('beat2')
    mark('typingPush')
    await click()
    await until('inline edit active', () => inPage(`!!document.querySelector('.meta[contenteditable]')`), 90)
    trackPageCaret = true
    // step pointer into the right empty area of the top bar so #page fires mouseleave
    // and zero stray hover outlines appear while typing inline
    await moveTo(STAGE.width - 170, 22, 22)
    await hold(Math.max(0, CAM.pushFrames - 5 - 22))
    await type(CONTENT.typed, LANG === 'zh' ? 5 : 4.2)
    mark('typed')
    await hold(10)
    trackPageCaret = false
    await press(ENTER, ['↵'])
    await until('autosave', async () =>
      (await fs.readFile(docPath, 'utf8')).includes(CONTENT.typedCheck) &&
      (await inEditor(`!w.__mir.hasLocalEdits() && d.querySelector('#dirty').hidden && d.querySelector('#status').classList.contains('ok')`)),
      260,
    )
    mark('saved')
    const barRect = await inEditor(`__demo.rect(d.querySelector('#bar').getBoundingClientRect())`)
    const headerRect = await pageRect('header')
    timeline.rects.typing = union([headerRect, barRect])
    await poseFor('typing', timeline.rects.typing, EDITOR, CAM.editorZoom)
    await hold(28)
    mark('typingPull')

    // ======================================================================
    // Beat 3: Two rounds of click element -> ⌘L -> instruction -> ↵.
    // Each quote lands as a native Ⓗ chip in T3 Code's composer!
    // ======================================================================
    const quoteElement = async (n, sel, clickPosFn, instruction) => {
      const r = await pageRect(sel)
      const pt = clickPosFn(r)
      mark(`push${n}`)
      await moveTo(pt.x, pt.y, CAM.pushFrames)
      await hold(6)
      await click()
      await until(`element selected ${n}`, () => inEditor(`!d.querySelector('#selinfo').hidden`), 90)
      mark(`selected${n}`)
      await hold(14)
      await press(CMD_L, ['⌘', 'L'])
      await until('quote popover', () => inEditor(`!!d.querySelector('.qp textarea')`), 90)
      mark(`popover${n}`)
      await hold(10)
      await type(instruction, LANG === 'zh' ? 3.8 : 2.9)
      const qpRect = await inEditor(`__demo.rect(d.querySelector('.qp').getBoundingClientRect())`)
      timeline.rects[`sel${n}`] = union([r, qpRect])
      await poseFor(`sel${n}`, timeline.rects[`sel${n}`], EDITOR, CAM.editorZoom, [await toastZone()])
      mark(`typed${n}`)
      await hold(24)
      await press(ENTER, ['↵'])
      mark(`enter${n}`)
      await until('quote sent', () => inEditor(`!d.querySelector('.qp') && !!d.querySelector('#toasts .toast')`), 120)
      const prompt = text(instruction)
      const queued = await (async () => {
        for (let i = 0; i < 120; i++) {
          const q = await apiFetch('/api/quotes?mod=demo')
          const hit = q.quotes.find((x) => x.prompt === prompt)
          if (hit) return { all: q.quotes, hit }
          await frame()
        }
        throw new Error('quote never reached the queue')
      })()
      await hold(8)
      const q = queued.hit
      const num = await evaluate(`chat.stage(${JSON.stringify({ name: path.basename(q.source || docPath), lines: q.lines || '', text: q.text || '', prompt: q.prompt })})`)
      if (num !== n) throw new Error(`chip ${n} came out as ${num}`)
      mark(`chip${n}`)
      await apiFetch('/api/quotes/ack', 'POST', { ids: queued.all.map((x) => x.id) })
      timeline.quotes.push({ n, lines: q.lines, source: path.basename(q.source || docPath) })
    }

    mark('beat3')
    caption(2)
    await hold(26)
    // Click top-right padding of card #2 so the whole <div class="kpi"> card selects cleanly
    await quoteElement(1, '.kpi:nth-child(2)', (r) => ({ x: r.x + r.w - 8, y: r.y + 8 }), CONTENT.card.instruction)
    mark('pull1')
    caption(3)
    await hold(34)
    // Click right padding of .callout so the whole <div class="callout"> selects cleanly
    await quoteElement(2, '.callout', (r) => ({ x: r.x + r.w - 7, y: r.y + r.h / 2 }), CONTENT.callout.instruction)
    await hold(14)

    // Pan smoothly to T3 Code composer, hover both Ⓗ pills, then click Send
    mark('pan')
    caption(4)
    const pills = await evaluate(`[...document.querySelectorAll('#band .pill')].map((el) => __demo.rect(el.getBoundingClientRect(), false))`)
    const at = (r) => [r.x + r.w * 0.55, r.y + r.h * 0.6]
    await moveTo(...at(pills[0]), CAM.panFrames + 2)
    await evaluate(`chat.hover(1)`)
    await frame()
    mark('hover1')
    await hold(34)
    await moveTo(...at(pills[1]), 14)
    await evaluate(`chat.hover(2)`)
    await frame()
    mark('hover2')
    await hold(6)
    timeline.rects.chat = await evaluate(`__demo.union([__demo.rect(document.querySelector('#band').getBoundingClientRect(), false), __demo.rect(document.querySelector('#box').getBoundingClientRect(), false)])`)
    await poseFor('chat', timeline.rects.chat, CHAT, 1)
    await hold(34)
    const sendBtn = await hostRect('#send')
    await evaluate(`chat.hover(0)`)
    await moveTo(sendBtn.x + sendBtn.w / 2, sendBtn.y + sendBtn.h / 2, 22)
    await hold(4)
    await click()
    await until('sent', () => evaluate(`chat.sent`), 10)
    mark('sent')

    // ======================================================================
    // Beat 4: AI edits q3-review.html on disk -> RightHTML live-reloads
    // -> Locate edit flashes the red alert KPI card & new status bar!
    // ======================================================================
    await hold(4)
    mark('beat4')
    caption(5, true)
    await evaluate(`chat.typing()`)
    await moveTo(1160, 748, 36)
    await hold(14)

    const before = await fs.readFile(docPath, 'utf8')
    if (!before.includes(CONTENT.card.before)) throw new Error('expected card markup not found in saved file')
    if (!before.includes(CONTENT.callout.before)) throw new Error('expected callout markup not found in saved file')
    const after = before.replace(CONTENT.card.before, CONTENT.card.after).replace(CONTENT.callout.before, CONTENT.callout.after)
    await fs.writeFile(docPath, after, 'utf8')
    const lines = after.split('\n')
    const cardLine = String(lines.indexOf(CONTENT.card.after) + 1)
    const calloutLine = String(lines.indexOf(CONTENT.callout.after) + 1)

    // Wait for RightHTML's SSE live-reload to mount the updated #page
    await until('live reload', async () => {
      const ok = await inPage(`document.readyState === 'complete' && !!document.querySelector('.kpi.alert') && !!document.querySelector('.callout.live')`)
      return !!ok
    }, 300)
    await polishPage()
    await hold(4)
    mark('updated')
    await evaluate(`chat.reply(${JSON.stringify([cardLine, calloutLine])})`)
    await hold(34)

    // Locate #1: crimson alert KPI card (with full dual-pane frame — also used for hero poster!)
    await apiFetch('/api/locate', 'POST', { path: docPath, lines: cardLine, selector: '.kpi.alert' })
    await until('locate1 flash', () => inPage(`!!document.querySelector('rh-overlay')?.shadowRoot?.querySelector('.flash')`), 120)
    mark('locate1')
    mark('settled1')
    timeline.rects.locate1 = await pageRect('.kpi.alert')
    await hold(52)

    // Locate #2: pill status banner -> push camera in cleanly with luminous EditGlow wave!
    await apiFetch('/api/locate', 'POST', { path: docPath, lines: calloutLine, selector: '.callout.live' })
    await hold(4)
    mark('locate2')
    mark('settled2')
    timeline.markers.locatePush = Math.max(timeline.markers.locate2, f - 4)
    cursor.x += 2
    cursor.y += 1
    mouse('mouseMoved')
    timeline.rects.locate = await pageRect('.callout.live')
    const risksH2 = await pageRect('main h2:last-of-type')
    await poseFor('locate', union([risksH2, timeline.rects.locate]), EDITOR, CAM.editorZoom, [await toastZone()])
    await hold(CAM.pushFrames + 56)
    mark('end')

    process.stdout.write('\n')
    await Promise.all(writes)
    if (consoleErrors.length) throw new Error(`Browser console errors:\n${consoleErrors.join('\n')}`)
    await fs.writeFile(path.join(OUT, 'timeline.json'), JSON.stringify(timeline) + '\n')
    console.log(`${LANG}: ${f} frames (${(f / FPS).toFixed(2)} s), ${fileIndex + 1} distinct images -> ${path.relative(REPO, OUT)}`)
  } finally {
    clearInterval(modPoll)
    try { ws?.close() } catch {}
    await cleanup()
  }
}

main().catch((e) => {
  console.error(e?.stack || e?.message || e)
  process.exit(1)
})
