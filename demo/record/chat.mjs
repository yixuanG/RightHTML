// The left half of the demo frame: a sleek dark-obsidian T3 Code thread panel,
// built for the stepped-clock 60 fps recording.
//
// Models RightHTML's native T3 Code Extension UX (t3code/src/web/composer.js):
//   - native cyan-tinted T3 selection chips (`Ⓗ Selection 1`, `Ⓗ Selection 2`)
//     staged straight into the composer with zero copy-paste;
//   - AbovePrompt chip bar above the composer with pill badges (`Ⓗ 1`, `Ⓗ 2`) and
//     dark glass hover preview cards (`q3-review.html`, line range, 2-line excerpt,
//     `× Remove`, `Locate`);
//   - completed `file_change` rows with `Locate edit` buttons (no legacy port-4527
//     or `html_open` / `html_locate` MCP text).
//
// Served at the throwaway recorder origin so the RightHTML editor iframe is same-origin
// and the recorder drives both documents from one stepped clock.

export const CHAT_TEXT = {
  en: {
    title: 'Q3 growth review',
    role: 'T3 Code',
    where: '~/reports',
    userDraft: 'Build a dark Q3 growth review page for the board',
    toolDraft: ['Wrote', 'q3-review.html'],
    agentDraft: 'Done: KPI cards, activation bars, and Q4 risk notes.',
    userOpen: '/html q3-review.html',
    toolOpen: ['RightHTML', 'q3-review.html'],
    agentOpen: 'Open in the right panel. Click text to edit, or press ⌘L on any element.',
    placeholder: 'Ask T3 Code anything…',
    chip: 'Selection',
    lines: (l) => (l.includes('-') ? `Lines ${l}` : `Line ${l}`),
    remove: '× Remove',
    locate: 'Locate',
    toolEdit: ['Edited', 'q3-review.html'],
    locateAction: 'Locate edit',
    agentDone: 'Shortened the conversion title into an alert card, and turned the note into a live status bar.',
  },
  zh: {
    title: 'Q3 增长复盘',
    role: 'T3 Code',
    where: '~/reports',
    userDraft: '帮我做一个深色风格的 Q3 增长复盘 HTML 汇报页',
    toolDraft: ['已写入', 'q3-review.html'],
    agentDraft: '做好了：核心指标卡、激活进度条，以及 Q4 风险提示。',
    userOpen: '/html q3-review.html',
    toolOpen: ['RightHTML', 'q3-review.html'],
    agentOpen: '已在右侧面板打开。单击直接改字，或点击任意元素按 ⌘L 发给 AI。',
    placeholder: '向 T3 Code 提问…',
    chip: '网页选区',
    lines: (l) => `第 ${l} 行`,
    remove: '× 移除',
    locate: '定位',
    toolEdit: ['已编辑', 'q3-review.html'],
    locateAction: '定位改动',
    agentDone: '转化率卡片已缩短标题并升级为红色警示，底部备注已改为带状态圆点的提示条。',
  },
}

export function chatHtml(lang, editorSrc, stage) {
  const L = CHAT_TEXT[lang]
  const text = Object.fromEntries(Object.entries(L).filter(([, v]) => typeof v !== 'function'))
  return `<!doctype html>
<html lang="${lang === 'zh' ? 'zh-CN' : 'en'}">
<head>
<meta charset="utf-8">
<title>demo</title>
<style>
  :root {
    --bg: #08090c;
    --surface: #0e1015;
    --card: #13161e;
    --card-2: #181c26;
    --ink: #eef2f8;
    --ink-2: #9ca5b4;
    --ink-3: #646e7f;
    --line: rgba(255, 255, 255, 0.08);
    --line-2: rgba(255, 255, 255, 0.14);
    --bubble: #151923;
    --cyan: #38bdf8;
    --cyan-ink: #7dd3fc;
    --cyan-soft: rgba(56, 189, 248, 0.14);
    --cyan-border: rgba(56, 189, 248, 0.34);
    --green: #34d399;
    --font: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Noto Sans CJK SC', 'Helvetica Neue', sans-serif;
    --mono: 'SF Mono', ui-monospace, Menlo, monospace;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; height: 100%; overflow: hidden;
    background: var(--bg); font-family: var(--font); color: var(--ink);
    -webkit-font-smoothing: antialiased;
  }
  #stage { position: fixed; inset: 0; display: grid; grid-template-columns: ${stage.chatWidth}px 1fr; }
  #chat {
    display: flex; flex-direction: column; min-height: 0;
    border-right: 1px solid var(--line-2);
    background: radial-gradient(120% 55% at 50% 0%, rgba(56, 189, 248, 0.05), transparent 62%), var(--bg);
  }
  #editor { width: 100%; height: 100%; border: 0; display: block; background: #0c0d11; }
  header {
    height: 48px; flex: none;
    display: flex; align-items: center; justify-content: space-between;
    padding: 0 18px; border-bottom: 1px solid var(--line);
    background: rgba(14, 16, 21, 0.78);
  }
  header .t { display: flex; align-items: center; gap: 9px; min-width: 0; }
  header .dots { display: flex; gap: 6px; margin-right: 4px; }
  header .dots s { width: 9px; height: 9px; border-radius: 50%; background: rgba(255,255,255,0.14); display: block; }
  header b { font-size: 13.5px; font-weight: 600; letter-spacing: -0.01em; color: var(--ink); white-space: nowrap; }
  header em {
    font-style: normal; display: inline-flex; align-items: center; gap: 5px;
    font-size: 11px; font-weight: 600; color: var(--cyan-ink);
    background: var(--cyan-soft); border: 1px solid var(--cyan-border);
    border-radius: 999px; padding: 1.5px 8px;
  }
  header em::before {
    content: ''; width: 5.5px; height: 5.5px; border-radius: 50%;
    background: var(--cyan); box-shadow: 0 0 8px var(--cyan);
  }
  header span { font-size: 11.5px; color: var(--ink-3); font-family: var(--mono); }
  #log {
    flex: 1; min-height: 0; overflow: hidden;
    display: flex; flex-direction: column; justify-content: flex-end; gap: 13px;
    padding: 18px 18px 46px; font-size: 13.5px; line-height: 1.55;
  }
  .me {
    align-self: flex-end; max-width: 86%;
    background: var(--bubble); border: 1px solid var(--line);
    border-radius: 15px 15px 4px 15px; padding: 8px 13px; color: var(--ink);
  }
  .me.slash { font-family: var(--mono); font-size: 12.5px; color: var(--cyan-ink); border-color: rgba(56, 189, 248, 0.22); }
  .ai { align-self: stretch; display: grid; gap: 7px; padding-right: 12px; color: #d5dce7; }
  .tools { display: flex; flex-wrap: wrap; gap: 6px; }
  .tool {
    display: inline-flex; align-items: center; gap: 7px; justify-self: start;
    font-size: 12px; color: var(--ink-2);
    border: 1px solid var(--line-2); border-radius: 8px;
    padding: 3.5px 9px; background: rgba(255, 255, 255, 0.035);
  }
  .tool code { font-family: var(--mono); font-size: 11.5px; color: var(--ink); }
  .tool i {
    font-style: normal; width: 6.5px; height: 6.5px; border-radius: 50%;
    background: var(--green); box-shadow: 0 0 8px rgba(52, 211, 153, 0.7);
  }
  .tool.panel i { background: var(--cyan); box-shadow: 0 0 8px rgba(56, 189, 248, 0.8); }
  .tool.loc {
    border-color: var(--cyan-border);
    background: rgba(56, 189, 248, 0.1);
    color: var(--cyan-ink);
  }
  .tool.loc i { display: none; }
  .tool.loc code { color: var(--cyan-ink); font-weight: 500; }
  .ico { width: 12px; height: 12px; flex: none; vertical-align: -1.5px; display: inline-block; }
  .card .top b { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; color: var(--ink); }
  .card .acts span { display: inline-flex; align-items: center; gap: 4px; }
  .h-badge {
    display: inline-grid; place-items: center;
    width: 13.5px; height: 13.5px; border-radius: 50%;
    border: 1.25px solid currentColor;
    font-size: 8.5px; font-weight: 700; line-height: 1;
    flex: none;
  }
  .chip {
    display: inline-flex; align-items: center; gap: 4px; vertical-align: -1px;
    background: var(--cyan-soft); border: 1px solid var(--cyan-border); color: var(--cyan-ink);
    border-radius: 6px; padding: 0.5px 6px; font-size: 12px; font-weight: 600;
    margin-right: 4px; white-space: nowrap;
  }
  .typing { display: inline-flex; gap: 5px; padding: 6px 2px; }
  .typing i { width: 6px; height: 6px; border-radius: 50%; background: var(--cyan); animation: blink 0.9s infinite ease-in-out; }
  .typing i:nth-child(2) { animation-delay: 0.14s; }
  .typing i:nth-child(3) { animation-delay: 0.28s; }
  @keyframes blink { 0%, 80%, 100% { opacity: 0.2; } 40% { opacity: 1; } }
  .in { animation: rise 0.24s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
  @keyframes rise { from { opacity: 0; transform: translateY(7px); } }

  #composer { flex: none; padding: 0 16px 16px; }
  #band { display: flex; flex-direction: column; align-items: flex-start; gap: 6px; padding: 0 4px 8px; }
  #band:empty { display: none; }
  .cards { display: grid; width: 100%; }
  .cards > .card { grid-area: 1 / 1; }
  .card {
    display: flex; visibility: hidden; flex-direction: column; gap: 4px; width: 100%;
    border: 1px solid rgba(56, 189, 248, 0.3); border-radius: 10px;
    background: var(--card); padding: 9px 11px; font-size: 12.5px; line-height: 1.45;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.04) inset;
  }
  .card .top { display: flex; gap: 8px; align-items: baseline; }
  .card .top span { color: var(--cyan-ink); font-family: var(--mono); font-size: 11.5px; }
  .card .ex { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; color: #cbd5e1; font-family: var(--mono); font-size: 11.5px; }
  .card .acts { display: flex; justify-content: flex-end; gap: 14px; color: var(--ink-2); font-size: 11.5px; }
  .card .acts span:last-child { color: var(--cyan-ink); }
  .pills { display: flex; gap: 6px; }
  .pill {
    display: inline-flex; align-items: center; gap: 4px;
    font-size: 12px; font-weight: 600;
    background: var(--card-2); color: var(--cyan-ink);
    border: 1px solid var(--line-2); border-radius: 7px; padding: 2px 9px;
    transition: background-color 0.12s, border-color 0.12s, box-shadow 0.12s;
  }
  .card.on { visibility: visible; animation: rise 0.16s cubic-bezier(0.2, 0.7, 0.2, 1) both; }
  .pill.on {
    background: rgba(56, 189, 248, 0.18);
    border-color: rgba(56, 189, 248, 0.55);
    box-shadow: 0 0 14px rgba(56, 189, 248, 0.24);
  }
  #box {
    background: var(--surface);
    border: 1px solid var(--line-2);
    border-radius: 15px; padding: 11px 13px 10px;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
  #draft { min-height: 44px; font-size: 13.5px; line-height: 1.55; color: var(--ink); }
  #draft .ln + .ln, .me .ln + .ln { margin-top: 4px; }
  #draft:empty::before { content: attr(data-placeholder); color: var(--ink-3); }
  #box .row { display: flex; justify-content: space-between; align-items: center; margin-top: 6px; }
  #box .row span { font-size: 18px; color: var(--ink-3); line-height: 1; }
  #send {
    width: 30px; height: 30px; border-radius: 50%; border: 0;
    background: #eef2f8; color: #08090c;
    display: grid; place-items: center;
    transition: background-color 0.12s, transform 0.12s, box-shadow 0.12s;
  }
  #send:disabled { background: #1e2330; color: #4d5667; }
  #send:not(:disabled) { box-shadow: 0 0 16px rgba(56, 189, 248, 0.35); }
  #send:hover:not(:disabled) { background: #ffffff; }
  #send:active:not(:disabled) { transform: scale(0.94); }
  #send svg { width: 15px; height: 15px; }
</style>
</head>
<body>
<div id="stage">
  <section id="chat">
    <header><div class="t"><div class="dots"><s></s><s></s><s></s></div><b></b><em></em></div><span></span></header>
    <div id="log"></div>
    <div id="composer">
      <div id="band"></div>
      <div id="box">
        <div id="draft"></div>
        <div class="row"><span>+</span><button id="send" disabled aria-label="send"><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button></div>
      </div>
    </div>
  </section>
  <iframe id="editor" src="${editorSrc}"></iframe>
</div>
<script>
  const T = ${JSON.stringify(text)}
  const LINES = ${L.lines.toString()}
  const $ = (s) => document.querySelector(s)
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e }
  const svgIcon = (d) => {
    const ns = 'http://www.w3.org/2000/svg'
    const s = document.createElementNS(ns, 'svg')
    s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('fill', 'none'); s.setAttribute('stroke', 'currentColor')
    s.setAttribute('stroke-width', '1.6'); s.setAttribute('stroke-linecap', 'round'); s.setAttribute('stroke-linejoin', 'round')
    s.setAttribute('class', 'ico')
    const p = document.createElementNS(ns, 'path'); p.setAttribute('d', d); s.append(p); return s
  }
  const ICON_DOC = () => svgIcon('M3.5 2.5h6l3 3v8h-9z M9.5 2.5v3h3 M5.5 8.5h5 M5.5 11h3.5')
  const ICON_LOC = () => svgIcon('M8 2v2.2 M8 11.8V14 M2 8h2.2 M11.8 8H14 M8 4.6a3.4 3.4 0 1 0 0 6.8a3.4 3.4 0 1 0 0-6.8')
  const hBadge = () => el('span', 'h-badge', 'H')
  $('header b').textContent = T.title
  $('header em').textContent = T.role
  $('header span').textContent = T.where
  $('#draft').dataset.placeholder = T.placeholder
  const log = $('#log')
  const say = (node, animate) => { if (animate) node.classList.add('in'); log.append(node); return node }
  const tool = ([words, name], cls = '') => {
    const t = el('div', cls ? 'tool ' + cls : 'tool'); t.append(el('i'))
    if (cls === 'loc') t.append(ICON_LOC())
    if (words) t.append(document.createTextNode(words))
    t.append(el('code', '', name)); return t
  }
  const chipEl = (n) => {
    const c = el('span', 'chip')
    c.append(hBadge(), document.createTextNode(T.chip + ' ' + n))
    return c
  }
  const staged = []
  const line = (n, prompt) => { const d = el('div', 'ln'); d.append(chipEl(n), document.createTextNode(' ' + prompt)); return d }
  window.chat = {
    seed() {
      say(el('div', 'me', T.userDraft))
      const d = el('div', 'ai'); d.append(tool(T.toolDraft), el('div', '', T.agentDraft)); say(d)
      say(el('div', 'me slash', T.userOpen))
      const a = el('div', 'ai'); a.append(tool(T.toolOpen, 'panel'), el('div', '', T.agentOpen)); say(a)
    },
    stage(q) {
      const n = staged.length + 1
      staged.push({ ...q, n })
      const ln = line(n, q.prompt); ln.classList.add('in')
      $('#draft').append(ln)
      const band = $('#band')
      if (!band.firstChild) {
        band.append(el('div', 'cards'), el('div', 'pills'))
        band.classList.add('in')
      }
      const card = el('div', 'card')
      const top = el('div', 'top')
      const b = el('b', ''); b.append(ICON_DOC(), document.createTextNode(q.name))
      top.append(b, el('span', '', LINES(q.lines)))
      const acts = el('div', 'acts')
      const loc = el('span', ''); loc.append(ICON_LOC(), document.createTextNode(T.locate))
      acts.append(el('span', '', T.remove), loc)
      card.append(top, el('div', 'ex', q.text.replace(/\\s+/g, ' ').trim()), acts)
      band.querySelector('.cards').append(card)
      const pill = el('span', 'pill')
      pill.append(hBadge(), document.createTextNode(String(n)))
      pill.dataset.n = n
      band.querySelector('.pills').append(pill)
      $('#send').disabled = false
      return n
    },
    hover(n) {
      document.querySelectorAll('#band .card').forEach((c, i) => c.classList.toggle('on', i + 1 === n))
      document.querySelectorAll('#band .pill').forEach((p, i) => p.classList.toggle('on', i + 1 === n))
    },
    sent: false,
    typing() { const a = el('div', 'ai'); const d = el('span', 'typing'); d.append(el('i'), el('i'), el('i')); a.append(d); a.id = 'typing'; say(a, true) },
    reply(ranges) {
      $('#typing')?.remove()
      const a = el('div', 'ai')
      const row = el('div', 'tools')
      row.append(tool(T.toolEdit), ...ranges.map((r) => tool([T.locateAction, 'L' + r], 'loc')))
      a.append(row, el('div', '', T.agentDone))
      say(a, true)
    },
  }
  $('#send').addEventListener('click', () => {
    if (!staged.length) return
    const me = el('div', 'me'); me.append(...staged.map((q) => line(q.n, q.prompt))); say(me, true)
    $('#draft').textContent = ''; $('#band').textContent = ''; $('#send').disabled = true
    staged.length = 0
    window.chat.sent = true
  })
  window.chat.seed()
</script>
</body>
</html>`
}
