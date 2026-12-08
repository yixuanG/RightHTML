// RightHTML mod for Claude Code.
// - starts the local bridge server (server/index.mjs) for the session
// - drains the editor's selection-quote queue into the main prompt box
//   ($.prompt.fill) or sends it straight away ($.prompt.submit). The box gets a
//   short reference; the quoted passage itself is attached as context when the
//   prompt carrying that reference is sent. A direct send carries the whole
//   quote in its text: a mod's own submissions never pass through its own
//   prompt.submit hook, so nothing could attach it.
// - on Claude Desktop, the editor is the right-hand pane's HTML editor: a click on an
//   HTML file in a reply, /html <path>, and Claude showing an HTML file in the file
//   pane all open it in the app's built-in browser, docked on the right
// - a status pane, for where that browser is not there: bridge status, current file,
//   recent quotes
// - /html <path> opens a file in the editor, /html-locate <text> jumps back to a passage
//
// One bridge (port 4527) serves every session on the machine and is rooted at one
// folder. A quote goes only to a session working in the folder it was made under, and
// /html or /html-locate typed in another session moves the editor to that session's folder.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, McpToolResult, PromptDecoration, Register } from 'claude-code'

import type { BridgeStatus, Delivered, Staged } from '../types'
import { readLaunchEnv } from './bridge-env.mjs'

const PANE = 'righthtml'
const RUNTIME_DIR = `.${PANE}`
const SERVER_ENV = 'RIGHTHTML_SERVER'
const NODE_ENV = 'RIGHTHTML_NODE'
const WRITE_HEADER = `x-${PANE}`
const TOKEN_HEADER = `${WRITE_HEADER}-token`
const PORT = 4527
const BASE = `http://127.0.0.1:${PORT}`
const H = { 'content-type': 'application/json', [WRITE_HEADER]: '1' }
const POLL_MS = 600
const BUILD = 'v17'
const TOOL = 'html_status'
const EDITABLE_FILE = /\.html?$/i
// Files this editor opens in place of the desktop app's own file pane.
const MD_FILE = /\.html?$/i
// Claude Desktop's MCP servers: its built-in browser, which docks in the right-hand pane,
// and the session's side panes.
const BROWSER = 'Claude_Browser'
const VIEW = 'ccd_view'
// T3 Code gives a Claude thread its own MCP server, with a preview browser beside the chat.
const T3 = 't3-code'
const EDITOR_ORIGIN = new RegExp(`^http://(localhost|127\\.0\\.0\\.1):${PORT}$`)

// ---- What the mod says, in English and Chinese ----
//
// The language: the one picked in the editor's settings (the page tells the bridge, and
// /api/state hands it on), else the session's locale (LC_ALL, LC_MESSAGES, LANG, then the
// runtime's own), else English. What goes to the model (the <selection_quote> block, tool
// results) stays English whatever the language: only the chip label in it follows the box.
export type Lang = 'en' | 'zh'

// A chip's label, before its number. Both are chips in every language, so a draft
// written before a switch (or under 0.2, which wrote the Chinese one) still works.
export const CHIP_LABELS: Record<Lang, string> = { en: 'Ⓗ Selection', zh: 'Ⓗ 网页选区' }

export const STRINGS = {
  en: {
    noServer: (env: string) => `Could not find the editor service: install RightHTML with \`npx righthtml install\`, or set ${env}=/path/to/server/index.mjs`,
    noNode: (env: string) => `Could not find Node.js 22.12 or newer: install it and reopen the session, or set ${env}=/path/to/node`,
    locateUsage: 'Usage: /html-locate <text> · /html-locate <file>:12-14 · /html-locate <file> <text> (quote a path with spaces)',
    serviceDown: (err: string) => `The editor service did not start: ${err}`,
    notFound: (file: string) => `Not found: ${file}`,
    cannotOpen: (file: string, err: string) => `Could not open ${file}: ${err}`,
    paneFailed: (err: string) => `Could not open the right-hand pane: ${err}`,
    useFilePane: (err: string) => `${err}. Opening it in the app's file pane instead`,
    mdCommand: 'Open an HTML file in the editor on the right: /html <path>, /html --new <path> to create one, /html --status for the editor status',
    locateCommand: 'Find and highlight a passage in the editor: /html-locate <text>',
    locateFailed: (err: string) => `Could not locate: ${err}`,
    locateNoService: 'Could not locate: the editor service is not connected',
    locate: '⌖ Locate',
    remove: '✕ Remove',
    lines: (l: string) => (l.includes('-') ? `Lines ${l}` : `Line ${l}`),
    paneTitle: 'HTML editor',
    statusInPane: 'The editor status is in the side pane.',
    openedFile: (rel: string) => `Opened ${rel} in the editor on the right`,
    openedEditor: 'Opened the editor on the right',
    createWith: (err: string, arg: string) => `${err}. To create it: /html --new ${arg}`,
    pickedInPane: (arg: string) => `Selected ${arg}. Click "Open editor" in the side pane to continue.`,
    pickInPane: 'Click "Open editor" in the side pane to choose a file.',
    locatedIn: (file: string) => `Located in ${file}`,
    openInEditor: 'Open in the HTML editor on the right',
    running: '● Editor service running',
    reconnecting: '○ Editor service not connected, retrying…',
    elsewhere: (root: string) => `The editor is in use by the session in ${root}, so quotes will not come here. Type /html to bring it to this session`,
    root: (root: string) => `Root ${root}`,
    currentFile: (file: string) => `Current file ${file}`,
    noFile: 'No file open yet: type /html <path>',
    openEditor: 'Open editor',
    openInBrowser: 'Open in browser',
    waiting: (n: number) => (n === 1 ? '1 quote waiting for the prompt box' : `${n} quotes waiting for the prompt box`),
    parked: (n: number) => (n === 1 ? '1 quote will go to Claude with your next message' : `${n} quotes will go to Claude with your next message`),
    recent: 'Recent quotes',
    hint: 'Click an element or select text in the page, then click "AI edit" or press ⌘L',
    sent: 'Sent',
    attached: 'Attached to a message',
    inserted: 'Inserted',
  },
  zh: {
    noServer: (env: string) => `没有找到编辑器服务：用 \`npx righthtml install\` 安装 RightHTML，或设置 ${env}=/path/to/server/index.mjs`,
    noNode: (env: string) => `没有找到 Node.js 22.12 或更新的版本：装好后重开会话，或设置 ${env}=/path/to/node`,
    locateUsage: '用法 /html-locate <原文> · /html-locate <文件>:12-14 · /html-locate <文件> <原文>（路径有空格时加双引号）',
    serviceDown: (err: string) => `编辑器服务没起来：${err}`,
    notFound: (file: string) => `没找到 ${file}`,
    cannotOpen: (file: string, err: string) => `打不开 ${file}：${err}`,
    paneFailed: (err: string) => `右侧面板打不开：${err}`,
    useFilePane: (err: string) => `${err}。先用自带的文件面板打开`,
    mdCommand: '在右侧 HTML 编辑器里打开网页文件：/html <路径>，/html --new <路径> 新建，/html --status 看编辑器状态',
    locateCommand: '在编辑器里定位并高亮一段原文：/html-locate <原文>',
    locateFailed: (err: string) => `定位失败：${err}`,
    locateNoService: '定位失败：编辑器服务没连上',
    locate: '⌖ 定位',
    remove: '✕ 移除',
    lines: (l: string) => `第 ${l} 行`,
    paneTitle: 'HTML 编辑器',
    statusInPane: '编辑器状态在侧栏面板里。',
    openedFile: (rel: string) => `已在右侧编辑器打开 ${rel}`,
    openedEditor: '已在右侧打开编辑器',
    createWith: (err: string, arg: string) => `${err}。要新建就用 /html --new ${arg}`,
    pickedInPane: (arg: string) => `已选中 ${arg}。点侧栏的「打开编辑器」继续。`,
    pickInPane: '点侧栏的「打开编辑器」选文件。',
    locatedIn: (file: string) => `已在 ${file} 里定位`,
    openInEditor: '在右侧 HTML 编辑器打开',
    running: '● 编辑器服务运行中',
    reconnecting: '○ 编辑器服务未连接，正在重试…',
    elsewhere: (root: string) => `编辑器现在给 ${root} 里的会话用，引用不会发到这里。输入 /html 把它切到这个会话`,
    root: (root: string) => `根目录 ${root}`,
    currentFile: (file: string) => `当前文件 ${file}`,
    noFile: '还没打开文件：输入 /html <路径>',
    openEditor: '打开编辑器',
    openInBrowser: '在浏览器打开',
    waiting: (n: number) => `${n} 条引用等待放进输入框`,
    parked: (n: number) => `${n} 条引用会随你下一条消息一起发给 Claude`,
    recent: '最近的引用',
    hint: '在网页里点选元素或选中文字，点「AI 编辑」或按 ⌘L',
    sent: '已发送',
    attached: '已随消息附上',
    inserted: '已放入',
  },
} satisfies Record<Lang, Record<string, unknown>>

// A locale name (zh_CN.UTF-8, en-US, zh-Hant-TW) as a language; the C and POSIX
// locales say nothing.
export function localeLang(value: string | undefined): Lang | null {
  const v = (value ?? '').trim()
  if (!v || /^(C|POSIX)([._@]|$)/i.test(v)) return null
  return /^zh([-_.@]|$)/i.test(v) ? 'zh' : 'en'
}

// The language picked in the editor, as /api/state last reported it.
let editorLang: Lang | null = null
// The session's locale, read at session start.
let systemLang: Lang | null = null
export const currentLang = (): Lang => editorLang ?? systemLang ?? 'en'
const say = (lang: Lang = currentLang()) => STRINGS[lang]

async function readSystemLang($: EngineInterface): Promise<Lang | null> {
  const env = [
    await $.env.get('LC_ALL').catch(() => undefined),
    await $.env.get('LC_MESSAGES').catch(() => undefined),
    await $.env.get('LANG').catch(() => undefined),
  ]
  for (const value of env) {
    const lang = localeLang(value)
    if (lang) return lang
  }
  try {
    return localeLang(Intl.DateTimeFormat().resolvedOptions().locale)
  } catch {
    return null
  }
}

const status = atom(
  { plugin: 'righthtml', key: 'status' } as const,
  { up: false, root: '', current: '', currentAbs: '', pending: 0 } as BridgeStatus,
  { shape: 'status-1' },
)
const delivered = atom({ plugin: 'righthtml', key: 'delivered' } as const, [] as Delivered[], {
  shape: 'delivered-1',
})
// References put in the prompt box, waiting for the prompt that carries them.
// Kept in session state so a mod reload does not lose a quote already shown.
const staged = atom({ plugin: 'righthtml', key: 'staged' } as const, [] as Staged[], { shape: 'staged-2' })
// The numbers of the chips now standing in the prompt box, in the order they appear;
// null until the box has been seen (then the band shows every staged quote).
const shown = atom({ plugin: 'righthtml', key: 'shown' } as const, null as number[] | null, { shape: 'shown-2' })
const STAGED_MAX = 20
const STAGED_TTL = 24 * 60 * 60 * 1000

type Quote = {
  id: number
  source: string
  text: string
  prompt: string
  lines?: string
  heading?: string
  selector?: string
  mode: 'insert' | 'send'
  // the bridge's root when the quote was made (older bridges leave it out)
  root?: string
}

// The session's working folder and the person's home; session.start sets them again
// after every reload.
let sessionCwd = ''
let homeDir = ''

const trimSlash = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p)

// Whether a session working in `dir` owns a bridge rooted at `root`: the same folder,
// or one inside it.
export function holds(dir: string, root: string): boolean {
  if (!dir || !root) return false
  const d = trimSlash(dir)
  const r = trimSlash(root)
  return d === '/' || r === d || r.startsWith(`${d}/`)
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

// With `ref`, the quote is the context behind a reference in the prompt: it
// names the reference and leaves the instruction to the prompt itself.
export function formatQuote(q: Quote, ref?: string): string {
  const a = [`source="${attr(q.source)}"`]
  if (q.heading) a.push(`heading="${attr(q.heading)}"`)
  if (q.selector) a.push(`selector="${attr(q.selector)}"`)
  if (q.lines) a.push(`lines="${attr(q.lines)}"`)
  if (ref) a.push(`ref="${attr(ref)}"`)
  const body = `<selection_quote ${a.join(' ')}>\n${q.text.replace(/<\/selection_quote>/g, '&lt;/selection_quote>')}\n</selection_quote>`
  if (ref) return body
  return q.prompt ? `${body}\n${q.prompt}` : `${body}\n`
}

// A chip is known by its NUMBER, not its text: `Ⓗ Selection 2` and `Ⓗ 网页选区 2` are the
// same chip, and a staged quote is kept under its number. One tokenizer reads every
// chip in a draft, for painting, numbering, removal and the submit alike:
//
//   a label, then optionally one space and a number (1, 2, …, no leading zero);
//   the number must not run on into a digit or an ASCII letter (`… 1a` is no chip);
//   a label followed directly by an ASCII letter or digit is no chip (`Ⓗ Selections`);
//   a label with no number is chip 1 (what builds before v16 wrote for the first
//   chip), unless a space and a digit follow it (`Ⓗ Selection 0`, `Ⓗ Selection 1a`).
//
// Text in another script (Chinese) may follow a chip directly.
export type Span = { ref: string; n: number; start: number; end: number }

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const TOKEN = new RegExp(`(?:${Object.values(CHIP_LABELS).map(escapeRe).join('|')})(?: ([1-9]\\d*))?`, 'g')

export function chipTokens(text: string): Span[] {
  const spans: Span[] = []
  if (!text.includes('Ⓗ')) return spans
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0
    const end = start + m[0].length
    if (/[0-9A-Za-z]/.test(text[end] ?? '')) continue
    if (!m[1] && text[end] === ' ' && /\d/.test(text[end + 1] ?? '')) continue
    spans.push({ ref: m[0], n: m[1] ? Number(m[1]) : 1, start, end })
  }
  return spans
}

// The number a chip label carries, or 0 for any other text.
export function chipNumber(ref: string): number {
  const [t, ...more] = chipTokens(ref)
  return t && !more.length && t.start === 0 && t.end === ref.length ? t.n : 0
}

// What the prompt box shows for a quote: a chip label in the current language with
// the lowest number not already standing in the draft. The passage, its file and lines
// stay out of the box: the band above the prompt shows them, and the quote is attached
// when the prompt is sent. A number taken under either label is taken.
export function quoteRef(taken: readonly string[] = [], lang: Lang = currentLang()): string {
  return chipLabel(freeNumber(taken.map(chipNumber)), lang)
}
export const chipLabel = (n: number, lang: Lang = currentLang()) => `${CHIP_LABELS[lang]} ${n}`
const freeNumber = (used: readonly number[]) => {
  const set = new Set(used)
  let n = 1
  while (set.has(n)) n++
  return n
}

// The chip labels standing in a draft, staged or not: what holds a number. A label
// left in the text after its quote was dropped still holds it, so a new chip never
// shares a number with a label already in the box. (The second argument is not used:
// earlier builds needed the staged labels here.)
export function chipsInDraft(text: string, _staged?: readonly unknown[]): string[] {
  return [...new Set(chipTokens(text).map((c) => c.ref))]
}

// The chips of `text` whose number is among `refs` (labels or numbers): the ones with
// a staged quote behind them.
export function chipSpans(text: string, refs: readonly (string | number)[]): Span[] {
  const nums = new Set(refs.map((r) => (typeof r === 'number' ? r : chipNumber(r))))
  return chipTokens(text).filter((c) => nums.has(c.n))
}

// The runs that draw each chip as a pill: a tinted label with a cell of padding on
// either side (virtual: not in the draft, so offsets and the sent text are unchanged).
export function chipRuns(text: string, refs: readonly (string | number)[]): PromptDecoration[] {
  return chipSpans(text, refs).flatMap(({ start, end }) => [
    { start, end: start, virtualText: ' ', backgroundColor: PILL },
    { start, end, bold: true, backgroundColor: PILL },
    { start: end, end, virtualText: ' ', backgroundColor: PILL },
  ])
}
const PILL = 'promptBorder'

// A deletion that cuts into a chip takes the whole chip, as one key would a pill.
export function deleteWhole(text: string, start: number, end: number, refs: readonly (string | number)[]): { start: number; end: number } | null {
  if (end <= start) return null
  const cut = chipSpans(text, refs).filter((c) => start < c.end && end > c.start && !(start <= c.start && end >= c.end))
  if (!cut.length) return null
  return { start: Math.min(start, ...cut.map((c) => c.start)), end: Math.max(end, ...cut.map((c) => c.end)) }
}

// A new chip starts a line of its own when text stands before the cursor; that line
// loses its trailing spaces. An empty or blank box, or a cursor already at the start
// of a line, takes the chip where it is. Text after the cursor is left as it is. The
// break is the draft's own: \r\n when the draft uses it.
export function placeChip(text: string, cursor: number, insert: string): { draft: string; cursor: number } {
  let before = text.slice(0, cursor)
  const lineBreak = text.includes('\r\n') ? '\r\n' : '\n'
  if (/\S/.test(before) && !/\n[ \t]*$/.test(before)) before = `${before.replace(/[ \t]+$/, '')}${lineBreak}`
  return { draft: before + insert + text.slice(cursor), cursor: before.length + insert.length }
}

// Takes a chip out of the draft with the space after it. A chip alone on its line
// takes the line break with it, so no empty line is left behind.
export function dropChip(text: string, at: Span): { text: string; cursor: number } {
  let start = at.start
  let end = text[at.end] === ' ' ? at.end + 1 : at.end
  // a line break is \n or \r\n
  const breakAfter = text.startsWith('\r\n', end) ? 2 : text[end] === '\n' ? 1 : 0
  const breakBefore = text.endsWith('\r\n', start) ? 2 : text[start - 1] === '\n' ? 1 : 0
  const lineStart = start === 0 || breakBefore > 0
  const lineEnd = end === text.length || breakAfter > 0
  if (lineStart && lineEnd) {
    if (start > 0) start -= breakBefore
    else end += breakAfter
  }
  // What stood on either side must not run together into a chip that was not there
  // ("… 2" then "0" would read as chip 20), and a label without a number must not pick
  // one up from what follows it. The cut keeps the chips that remain exactly as they
  // were: the first of these that does is taken.
  const numbers = (draft: string) => chipTokens(draft).map((token) => token.n).join(',')
  const before = chipTokens(text)
    .filter((token) => token.start !== at.start)
    .map((token) => token.n)
    .join(',')
  const head = text.slice(0, start)
  const tail = text.slice(end)
  const next = [head + tail, `${head} ${tail}`, `${head}  ${tail}`, `${head}\n${tail}`].find((draft) => numbers(draft) === before) ?? head + tail
  return { text: next, cursor: Math.min(start, next.length) }
}

// The same lists as stored by the earlier names of this plugin (MarkItRight 0.2,
// EditInClaude 0.1). Session state stays under the plugin that wrote it, and the
// upgrade puts a new plugin in its place within the same session: a draft kept across
// it still holds the old chips. Any plugin may read another's value, so the first
// start of this one takes the live entries over, once (`carried`).
const markitrightStaged = atom({ plugin: 'markitright', key: 'staged' } as const, [] as Staged[], { shape: 'staged-2' })
const editInClaudeStaged = atom({ plugin: 'edit-in-claude', key: 'staged' } as const, [] as Staged[], { shape: 'staged-1' })
const carried = atom({ plugin: 'righthtml', key: 'carried' } as const, false, { shape: 'carried-1' })

export async function carryEarlierStaged($: EngineInterface): Promise<void> {
  if (await read($, carried)) return
  const now = Date.now()
  const earlier: Chip[] = []
  const lists = [
    await read($, markitrightStaged).catch(() => [] as Staged[]),
    await read($, editInClaudeStaged).catch(() => [] as Staged[]),
  ]
  for (const list of lists) earlier.push(...live(list, now))
  if (earlier.length) {
    const list = await update($, staged, (list) => {
      // the current name wins a number both hold; an expired entry of it does not
      // stand in the way of a live one
      const merged = live(list, now)
      for (const entry of earlier) if (!merged.some((s) => s.n === entry.n)) merged.push(entry)
      return merged.sort((a, b) => a.at - b.at).slice(-STAGED_MAX)
    })
    chipNums = live(list).map((s) => s.n)
  }
  await update($, carried, () => true)
}

// A staged quote with the number it is kept under. Builds before v16 stored the label
// alone: it is read as its number (a bare label is 1).
type Chip = Staged & { n: number }

// The live entries of a stored list, one a number (of two, the later staged), in the
// order they were staged. Anything malformed or expired is left out.
export function live(list: unknown, now = Date.now()): Chip[] {
  if (!Array.isArray(list)) return []
  const byNumber = new Map<number, Chip>()
  for (const s of list as Staged[]) {
    if (typeof s?.ref !== 'string' || typeof s?.quote !== 'string' || typeof s?.at !== 'number') continue
    if (!(now - s.at < STAGED_TTL)) continue
    const n = typeof s.n === 'number' && Number.isInteger(s.n) && s.n > 0 ? s.n : chipNumber(s.ref)
    if (!n) continue
    const prev = byNumber.get(n)
    if (!prev || prev.at <= s.at) byNumber.set(n, { ...s, n })
  }
  return [...byNumber.values()].sort((a, b) => a.at - b.at)
}

// The staged numbers, kept beside the atom so the hook on every keystroke reads no state.
let chipNums: number[] = []

// A number reused for a new quote replaces the entry it had, whatever the language it
// was staged under: the quote dropped from the draft earlier must not ride along.
async function stage($: EngineInterface, entry: Omit<Chip, 'at'>) {
  const now = Date.now()
  const list = await update($, staged, (list) => [...live(list, now).filter((s) => s.n !== entry.n), { ...entry, at: now }].slice(-STAGED_MAX))
  chipNums = live(list).map((s) => s.n)
}

async function unstage($: EngineInterface, nums: readonly number[]) {
  if (!nums.length) return
  const list = await update($, staged, (list) => live(list).filter((s) => !nums.includes(s.n)))
  chipNums = list.map((s) => s.n)
}

// Remembers which chips the box holds (their numbers, in order), for the band; writes
// only on a change.
async function see($: EngineInterface, text: string) {
  const nums = chipSpans(text, chipNums).map((c) => c.n)
  const prev = await read($, shown)
  if (!prev || prev.join(',') !== nums.join(',')) await update($, shown, () => nums)
}

// The quote as sent: its `ref` names the chip as the draft spells it.
const withRef = (quote: string, from: string, to: string) =>
  from === to ? quote : quote.replace(` ref="${attr(from)}">`, ` ref="${attr(to)}">`)

function errText(text: string): string {
  try {
    return (JSON.parse(text) as { error?: string }).error ?? text
  } catch {
    return text.slice(0, 200)
  }
}

// The bridge refuses /api calls without its per-instance token, which the server
// writes to ~/.righthtml/token-<port> (0600). Read it lazily; on a 401 the
// server was restarted with a new token, so read it again and retry once.
let token = ''
// The person's home. `$.process.hookEnv()` carries only Claude's own variables, so it is
// read from the session's environment.
const getHome = ($: EngineInterface) => $.env.get('HOME').then((h) => h ?? '', () => '')
async function loadToken($: EngineInterface): Promise<string> {
  const home = await getHome($)
  if (!home) return ''
  const r = await $.process.run(['cat', `${home}/${RUNTIME_DIR}/token-${PORT}`]).catch(() => null)
  const loaded = r?.exitCode === 0 ? r.stdout.trim() : ''
  if (loaded && token && loaded !== token) {
    parked.clear()
    pendingAck.clear()
  }
  if (loaded) token = loaded
  return loaded
}
type Init = { method?: string; headers?: Record<string, string>; body?: string }
async function bridge($: EngineInterface, p: string, init: Init = {}) {
  const go = (t: string) => $.http.fetch(`${BASE}${p}`, { ...init, headers: { ...(init.headers ?? {}), [TOKEN_HEADER]: t } })
  const sentToken = token || (await loadToken($))
  const r = await go(sentToken)
  if (r.status !== 401) return r
  const refreshed = await loadToken($)
  // Acknowledgements refer to IDs in the previous instance's queue.
  if (!refreshed || (p === '/api/quotes/ack' && refreshed !== sentToken)) return r
  return go(refreshed)
}
// The T3 Code thread this session runs, when T3 runs it. T3 drives Claude Code headless:
// there is no prompt box to fill, so this session leaves the quote queue to sessions
// that have one, and the editor it opens sends quotes to the thread through T3 itself.
// Without a usable thread id the editor falls back to copying the reference.
let t3Thread = ''
let t3Session = false
async function readT3Thread($: EngineInterface) {
  const entry = await $.env.get('CLAUDE_CODE_ENTRYPOINT').catch(() => undefined)
  t3Session = entry === 't3-code'
  const id = t3Session ? await $.env.get('T3CODE_THREAD_ID').catch(() => undefined) : undefined
  t3Thread = typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%~-]{0,511}$/.test(id) ? id : ''
}

const editorUrl = (file: string, lines?: string) => {
  const q = new URLSearchParams()
  if (token) q.set('t', token)
  if (file) q.set('file', file)
  if (file && lines) q.set('lines', lines)
  // the page's color scheme follows the app it sits in
  q.set('harness', 'claude')
  if (t3Thread) q.set('thread', t3Thread)
  const s = q.toString()
  return `http://localhost:${PORT}/${s ? `?${s}` : ''}`
}

// best effort: tell the bridge what happened, so delivery problems are visible from outside
async function report($: EngineInterface, body: Record<string, unknown>) {
  try {
    await bridge($, `/api/mod-report`, { method: 'POST', headers: H, body: JSON.stringify(body) })
  } catch {}
}

// quotes the prompt box would not take (desktop draws its own composer): they ride
// along with the next prompt the person sends, as context
const parked = new Set<number>()
const pendingAck = new Set<number>()
let acknowledging = false

async function flushAcks($: EngineInterface) {
  if (acknowledging || !pendingAck.size) return
  acknowledging = true
  const ids = [...pendingAck]
  try {
    const r = await bridge($, '/api/quotes/ack', { method: 'POST', headers: H, body: JSON.stringify({ ids }) })
    if (r.ok) ids.forEach((id) => { pendingAck.delete(id); parked.delete(id) })
  } catch {
    // Delivery already succeeded; retry only the acknowledgement on the next poll.
  } finally {
    acknowledging = false
  }
}

let spawning = false
let polling = false
let failures = 0
let launch: { node: string; server: string } | null = null
let launchError = ''

const isFile = ($: EngineInterface, p: string) =>
  $.process.run(['test', '-f', p]).then((r) => r.exitCode === 0, () => false)

// The server needs Node 22.12 or newer.
export function nodeOk(version: string): boolean {
  const m = /^v?(\d+)\.(\d+)\./.exec(version.trim())
  const major = Number(m?.[1] ?? 0)
  return major > 22 || (major === 22 && Number(m?.[2] ?? 0) >= 12)
}

// A recent enough node: the one on PATH, else nvm's newest, Volta's or Homebrew's. The
// desktop app's PATH often lacks a version manager's node.
async function findNode($: EngineInterface, home: string): Promise<string> {
  const candidates = ['node']
  if (home) {
    const nvm = await $.process.run(['ls', `${home}/.nvm/versions/node`]).catch(() => null)
    const versions = (nvm?.exitCode === 0 ? nvm.stdout.split('\n') : [])
      .filter((v) => /^v\d+\.\d+\.\d+$/.test(v))
      .sort((a, b) => b.slice(1).localeCompare(a.slice(1), 'en', { numeric: true }))
    candidates.push(...versions.map((v) => `${home}/.nvm/versions/node/${v}/bin/node`), `${home}/.volta/bin/node`)
  }
  candidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node')
  for (const node of candidates) {
    const r = await $.process.run([node, '-p', 'process.versions.node']).catch(() => null)
    if (r?.exitCode === 0 && nodeOk(r.stdout)) return node
  }
  return ''
}

// Where the bridge lives, found with no setup step:
//   1. RIGHTHTML_SERVER from the session environment (MARKITRIGHT_SERVER, then
//      EDIT_IN_CLAUDE_SERVER, still work)
//   2. the server beside this mod, when the mod runs from the repository (installed from
//      the checkout's folder, or from a clone of the repository)
//   3. ~/.righthtml/config.json, written by `npm run install-mod`
// The node that runs it: RIGHTHTML_NODE, else the config's, else one found on the machine.
export async function resolveLaunch($: EngineInterface): Promise<{ node: string; server: string } | null> {
  if (launch) return launch
  const found = await findLaunch($)
  if ('error' in found) {
    launchError = found.error
    $.ui.log(`${PANE}: ${launchError}`, { to: 'debug' })
    return null
  }
  launch = found
  launchError = ''
  return launch
}

export async function findLaunch($: EngineInterface): Promise<{ node: string; server: string } | { error: string }> {
  const home = await getHome($)
  let cfg: { server?: string; node?: string } = {}
  const r = home ? await $.process.run(['cat', `${home}/${RUNTIME_DIR}/config.json`]).catch(() => null) : null
  if (r?.exitCode === 0) {
    try {
      cfg = JSON.parse(r.stdout) as typeof cfg
    } catch {}
  }
  const env = await readLaunchEnv($)
  let server = env.server ?? ''
  if (!server) {
    const root = (await $.process.hookEnv().catch(() => ({}) as Record<string, string>)).CLAUDE_PLUGIN_ROOT
    const beside = root ? normalizePath(`${root}/../server/index.mjs`) : ''
    if (beside && (await isFile($, beside))) server = beside
  }
  if (!server && cfg.server && (await isFile($, cfg.server))) server = cfg.server
  if (!server) return { error: say().noServer(SERVER_ENV) }
  const node =
    env.node ||
    (cfg.node && (await isFile($, cfg.node)) ? cfg.node : '') ||
    (await findNode($, home))
  if (!node) return { error: say().noNode(NODE_ENV) }
  return { node, server }
}

async function ensureServer($: EngineInterface, cwd: string) {
  if (spawning) return
  spawning = true
  const target = await resolveLaunch($)
  if (!target) {
    spawning = false
    return
  }
  const base = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  const env = { ...base, RIGHTHTML_ROOT: cwd, RIGHTHTML_PORT: String(PORT) }
  void (async () => {
    try {
      const child = $.process.spawn({ argv: [target.node, target.server], env })
      for await (const { text } of child) $.ui.log(`${PANE}: ${text.trim()}`, { to: 'debug' })
    } catch (err) {
      $.ui.log(`${PANE}: server failed to start: ${String(err)}`, { to: 'debug' })
    } finally {
      spawning = false
    }
  })()
}

// The language the slash commands were last registered in.
let commandLang: Lang | null = null
async function registerCommands($: EngineInterface) {
  const lang = currentLang()
  if (lang === commandLang) return
  commandLang = lang
  await $.command.register({ name: 'html', description: say(lang).mdCommand })
  await $.command.register({ name: 'html-locate', description: say(lang).locateCommand })
}

const readLang = (st: { lang?: unknown }): Lang | null => (st.lang === 'en' || st.lang === 'zh' ? st.lang : null)
async function askLang($: EngineInterface) {
  try {
    const r = await bridge($, '/api/state')
    if (r.ok) editorLang = readLang(JSON.parse(r.text))
  } catch {}
}

async function poll($: EngineInterface, cwd: string) {
  if (polling) return
  polling = true
  try {
    // A T3 session polls without claiming the queue (see readT3Thread).
    const qr = await bridge($, t3Session ? '/api/quotes' : `/api/quotes?mod=${BUILD}`)
    if (!qr.ok) throw new Error(`quotes ${qr.status}`)
    const st = JSON.parse((await bridge($, `/api/state`)).text) as {
      root: string
      current: string | null
      currentRel: string | null
      lang?: string | null
    }
    // an older bridge does not report it: the locale decides
    editorLang = readLang(st)
    await registerCommands($).catch(() => {})
    // Other sessions poll the same queue: take only the quotes made for this folder.
    const quotes = t3Session ? [] : (JSON.parse(qr.text) as { quotes: Quote[] }).quotes.filter((q) => holds(cwd, q.root ?? st.root))
    failures = 0
    const next: BridgeStatus = {
      up: true,
      root: st.root,
      current: st.currentRel ?? '',
      currentAbs: st.current ?? '',
      pending: quotes.length,
      parked: quotes.filter((q) => parked.has(q.id) && !pendingAck.has(q.id)).length,
      elsewhere: !holds(cwd, st.root),
      lang: currentLang(),
    }
    const prev = await read($, status)
    if (JSON.stringify(prev) !== JSON.stringify(next)) await update($, status, () => next)

    for (const q of quotes) {
      if (parked.has(q.id) || pendingAck.has(q.id)) continue
      if (q.mode === 'send') {
        const result = await $.prompt.submit({ text: formatQuote(q) })
        if (result.drop !== undefined) {
          parked.add(q.id)
          void report($, { kind: 'send-refused', id: q.id })
          continue
        }
      } else {
        void report($, { kind: 'try', id: q.id, build: BUILD })
        const taken = live(await read($, staged)).map((s) => s.n)
        const box = await $.prompt.read()
        // The lowest number free in the draft as it is now: a chip removed from it (with
        // its ✕ or by deleting its text) gives its number back, and an empty box starts
        // again from the first.
        const n = freeNumber(chipTokens(box.text).map((c) => c.n))
        const ref = chipLabel(n)
        const text = q.prompt ? `${ref} ${q.prompt}` : `${ref} `
        // The whole draft goes back in one write, so one list of runs paints every chip:
        // an insert would paint the new chip alone and leave the others bare.
        const { draft, cursor } = placeChip(box.text, box.cursor, text)
        const filled = await $.prompt.fill({
          text: draft,
          mode: 'replace',
          cursor,
          decorations: chipRuns(draft, [...taken, n]),
        })
        if (filled.isFilled) {
          await stage($, { n, ref, quote: formatQuote(q, ref), source: q.source, lines: q.lines, text: q.text })
          await see($, filled.text || draft)
        }
        void report($, { kind: 'fill', id: q.id, isFilled: filled.isFilled, refusal: filled.refusal ?? null, boxLen: filled.text.length })
        if (!filled.isFilled && filled.refusal === 'dialog') break // a dialog holds the keys: retry next tick
        if (!filled.isFilled) {
          parked.add(q.id)
          continue
        }
      }
      pendingAck.add(q.id)
      await update($, delivered, (list) =>
        [...list, { id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: q.mode, at: Date.now() }].slice(-8),
      )
    }
    await flushAcks($)
  } catch (err) {
    failures += 1
    void report($, { kind: 'error', error: String(err) })
    const prev = await read($, status)
    if (prev.up) await update($, status, (s) => ({ ...s, up: false }))
    // the bridge died: start it again after a few misses
    if (failures >= 3 && !spawning) {
      failures = 0
      await ensureServer($, cwd)
    }
  } finally {
    polling = false
  }
}

type LocateTarget = { path: string; text: string; lines?: string; selector?: string }
const FILE_ARG = /^(?:"([^"\n]+\.(?:html?))"|(\S+\.(?:html?)))(?::(\d+(?:-\d+)?))?(?:\s+([\s\S]*))?$/i

// "site/a.html:12-14", "site/a.html 原文" or just "原文" (in the file the editor shows)
export function parseLocate(args: string, current: string): LocateTarget | null {
  const a = args.trim()
  if (!a) return null
  const m = a.match(FILE_ARG)
  const rest = (m?.[4] ?? '').trim()
  const file = m?.[1] ?? m?.[2]
  const lines = m?.[3]
  if (file && (lines || rest)) return { path: file, text: rest, lines }
  if (!current) return null
  return { path: current, text: a }
}

function locateIn($: EngineInterface, t: LocateTarget) {
  return bridge($, `/api/locate`, { method: 'POST', headers: H, body: JSON.stringify(t) })
}

// Before the person uses the editor from this session, root the bridge at this
// session's folder if it is rooted somewhere else. Quotes made before the move keep
// their root, so they still go to the session they were made for.
async function claim($: EngineInterface): Promise<void> {
  if (!sessionCwd) return
  const tryState = () =>
    bridge($, `/api/state`).catch((e) => ({ ok: false, status: 0, text: String(e) }))
  let r = await tryState()
  if (!r.ok && t3Session) {
    // Lazy-start fallback only if /html or html_locate is explicitly invoked without the T3 extension
    await ensureServer($, sessionCwd)
    token = ''
    for (let i = 0; i < 25 && !r.ok; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100))
      token = ''
      r = await tryState()
    }
  }
  if (!r.ok) throw new Error(errText(r.text))
  if (holds(sessionCwd, (JSON.parse(r.text) as { root: string }).root)) return
  const moved = await bridge($, `/api/root`, { method: 'POST', headers: H, body: JSON.stringify({ root: sessionCwd }) })
  if (!moved.ok) throw new Error(errText(moved.text))
  await update($, status, (s) => ({ ...s, root: sessionCwd, elsewhere: false }))
}

// ---- The editor in Claude Desktop's right-hand pane ----

type Opened = { ok: true; rel: string } | { ok: false; stage: 'bridge' | 'file' | 'pane'; error: string; missing?: boolean }

const textOf = (r: McpToolResult) => r.content.map((b) => (b.type === 'text' ? (b.text ?? '') : '')).join('\n')

// Calls one of Claude Desktop's own tools; a failure it reports throws with its text.
async function desktop($: EngineInterface, server: string, tool: string, args: Record<string, unknown>): Promise<string> {
  const r = await $.mcp.call(server, tool, args)
  const text = textOf(r)
  if (r.isError) throw new Error(text || `${tool} failed`)
  return text
}

// The JSON object a desktop tool's answer opens with; a line of prose may follow it.
export function leadingJson(text: string): unknown {
  const start = text.indexOf('{')
  if (start < 0) return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const c = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (c === '\\') escaped = true
      else if (c === '"') inString = false
    } else if (c === '"') inString = true
    else if (c === '{') depth += 1
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(text.slice(start, i + 1))
      } catch {
        return null
      }
    }
  }
  return null
}

// The bridge token the editor in this session's browser pane was last loaded with. A
// page loaded with an older one lost its session when the bridge restarted.
let paneToken = ''

// Shows the editor in the right-hand pane, on `abs` when given. `editors` is how many open
// editor pages already switched to it on their own. The pane keeps one editor tab: a live
// one comes to the front, a stale one is reloaded, and the first is opened.
async function showEditor($: EngineInterface, abs: string, lines: string | undefined, editors: number) {
  try {
    await showInDesktop($, abs, lines, editors)
  } catch (err) {
    // Not Claude Desktop. In T3 Code the editor opens in the thread's preview browser;
    // anywhere else the first error stands.
    try {
      await desktop($, T3, 'preview_open', { url: editorUrl(abs, lines), open: true })
    } catch {
      throw err
    }
    paneToken = token
  }
}

async function showInDesktop($: EngineInterface, abs: string, lines: string | undefined, editors: number) {
  const context = leadingJson(await desktop($, BROWSER, 'tabs_context', {})) as {
    tabs?: { tabId: string; origin: string }[]
  } | null
  const tab = context?.tabs?.find((t) => EDITOR_ORIGIN.test(t.origin))
  if (tab && editors > 0 && paneToken === token) {
    // The page already switched (and, at a line, located) on the bridge's events.
    await desktop($, BROWSER, 'tabs_select', { tabId: tab.tabId })
  } else {
    const url = editorUrl(abs, lines)
    if (tab) await desktop($, BROWSER, 'navigate', { tabId: tab.tabId, url })
    else await desktop($, BROWSER, 'preview_start', { url })
    paneToken = token
  }
  await desktop($, VIEW, 'show_pane', { pane: 'preview' })
}

// Opens `file` (absolute, or relative to the session folder) in the editor in the
// right-hand pane, rooting the bridge at this session's folder first. Without a file the
// editor opens on the one it showed last.
async function openInEditor($: EngineInterface, file: string, opts: { create?: boolean; lines?: string } = {}): Promise<Opened> {
  const down = (err: unknown): Opened => ({ ok: false, stage: 'bridge', error: launchError || say().serviceDown(String(err)) })
  try {
    await claim($)
  } catch (err) {
    return down(err)
  }
  let abs = ''
  let shown = ''
  let editors = 0
  if (file) {
    // At a line, one /api/locate both switches the editor to the file and points at the
    // line. A locate sent after a separate switch reaches an editor page while it is
    // changing files, and gets lost there.
    const atLine = !!opts.lines && !opts.create
    let r: { ok: boolean; text: string }
    try {
      r = await bridge($, atLine ? `/api/locate` : `/api/current`, {
        method: 'POST',
        headers: H,
        body: JSON.stringify(atLine ? { path: file, text: '', lines: opts.lines } : { path: file, create: !!opts.create }),
      })
    } catch (err) {
      return down(err)
    }
    if (!r.ok) {
      const msg = errText(r.text)
      const missing = msg.startsWith('not found')
      return { ok: false, stage: 'file', missing, error: missing ? say().notFound(file) : say().cannotOpen(file, msg) }
    }
    // An older bridge answers a locate with { ok } alone.
    const cur = JSON.parse(r.text) as { path?: string; rel?: string; editors?: number }
    abs = cur.path ?? file
    shown = cur.rel ?? file
    editors = cur.editors ?? 0
  }
  try {
    await showEditor($, abs, opts.lines, editors)
  } catch (err) {
    return { ok: false, stage: 'pane', error: say().paneFailed(String(err)) }
  }
  return { ok: true, rel: shown }
}

// The desktop app's own file pane, at a line when given.
function showFilePane($: EngineInterface, path: string, lines?: string) {
  const line = lines ? Number(lines.split('-')[0]) : 0
  return desktop($, VIEW, 'show_pane', line ? { pane: 'file', path, line } : { pane: 'file', path })
}

// A click in the chat on a file. HTML (or any file the editor takes, when the click
// asked for the editor) opens in the editor; anything else, and anything while the editor
// cannot be reached, in the app's own file pane.
async function openFromChat($: EngineInterface, path: string, lines?: string, inEditor = MD_FILE.test(path)) {
  if (inEditor) {
    const r = await openInEditor($, path, { lines })
    if (r.ok) return
    if (r.stage === 'file') {
      $.ui.toast(r.error)
      return
    }
    $.ui.toast(say().useFilePane(r.error))
  }
  try {
    await showFilePane($, path, lines)
  } catch (err) {
    $.ui.toast(say().cannotOpen(path, String(err)))
  }
}

// ---- File links in Claude's replies ----

type FileTarget = { path: string; lines?: string }

function normalizePath(p: string): string {
  const out: string[] = []
  for (const seg of p.split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') out.pop()
    else out.push(seg)
  }
  return `/${out.join('/')}`
}

// A link's destination as a file on this machine: relative to the session folder,
// absolute, under ~ or a file: URL, with an optional line (`:12`, `:12-14`, `#L12`).
// Web links, other schemes and in-page anchors are not files.
export function linkTarget(href: string, cwd: string, home: string): FileTarget | null {
  let h = href.trim()
  if (h.startsWith('<') && h.endsWith('>')) h = h.slice(1, -1).trim()
  if (!h || h.startsWith('#')) return null
  if (/^file:/i.test(h)) h = h.replace(/^file:(\/\/(localhost)?)?/i, '')
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(h) || /^(mailto|tel|data|javascript|about|blob|vscode|cursor|claude):/i.test(h)) {
    return null
  }
  let lines: string | undefined
  const hash = h.indexOf('#')
  if (hash >= 0) {
    const m = /^L(\d+)(?:-L?(\d+))?$/.exec(h.slice(hash + 1))
    if (m) lines = m[2] ? `${m[1]}-${m[2]}` : m[1]
    h = h.slice(0, hash)
  }
  const at = /^(.+?):(\d+)(?:-(\d+))?(?::\d+)?$/.exec(h)
  if (at?.[1] && at[2]) {
    h = at[1]
    lines ??= at[3] ? `${at[2]}-${at[3]}` : at[2]
  }
  try {
    h = decodeURIComponent(h)
  } catch {}
  if (!h) return null
  if (h === '~' || h.startsWith('~/')) {
    if (!home) return null
    h = home + h.slice(1)
  } else if (!h.startsWith('/')) {
    if (!cwd) return null
    h = `${cwd}/${h}`
  }
  return { path: normalizePath(h), lines }
}

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

// An absolute file: URL already in the form a URL parser leaves alone, so the link the
// surface reports pressed is the one listed as pressable.
export function fileHref(t: FileTarget): string {
  return `file://${t.path.split('/').map(enc).join('/')}${t.lines ? `#L${t.lines}` : ''}`
}

export function fromFileHref(href: string): FileTarget | null {
  const m = /^file:\/\/(?:localhost)?(\/[^#?]*)(?:\?[^#]*)?(?:#L(\d+(?:-\d+)?))?$/i.exec(href)
  if (!m?.[1]) return null
  try {
    return { path: m[1].split('/').map(decodeURIComponent).join('/'), lines: m[2] }
  } catch {
    return null
  }
}

// The text with fenced blocks and code spans blanked out, at the same length, so links
// are looked for in prose only.
function maskCode(text: string): string {
  let fence: { ch: string; len: number } | null = null
  const lines = text.split('\n').map((line) => {
    const run = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? ''
    const ch = run.charAt(0)
    if (fence) {
      if (ch === fence.ch && run.length >= fence.len && /^ {0,3}(`{3,}|~{3,})\s*$/.test(line)) fence = null
      return ' '.repeat(line.length)
    }
    if (run && !(ch === '`' && line.slice(line.indexOf(run) + run.length).includes('`'))) {
      fence = { ch, len: run.length }
      return ' '.repeat(line.length)
    }
    return line
  })
  return lines.join('\n').replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m) => ' '.repeat(m.length))
}

// [label](destination "title"), one level of brackets in the label and of parentheses in
// the destination. Groups: 1 `!` of an image, 2 label, 3 space, 4 destination.
const LINK =
  /(!?)\[((?:\\.|[^\\[\]]|\[(?:\\.|[^\\[\]])*\])*)\]\((\s*)(<[^<>\n]*>|(?:\\.|[^\s()\\]|\((?:\\.|[^\s()\\])*\))+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g

// A reply block with its file links turned into absolute file: URLs the mod answers.
// Null when it links no HTML file: the app then draws the block as it would.
export function rewriteLinks(text: string, cwd: string, home: string): { text: string; hrefs: string[] } | null {
  const masked = maskCode(text)
  const hrefs = new Set<string>()
  let hasMarkdown = false
  let out = ''
  let last = 0
  for (const m of masked.matchAll(LINK)) {
    const [, bang, label = '', space = '', dest = ''] = m
    if (bang || m.index === undefined || !dest) continue
    const start = m.index + 1 + label.length + 2 + space.length
    const end = start + dest.length
    const target = linkTarget(text.slice(start, end), cwd, home)
    if (!target) continue
    const href = fileHref(target)
    if (href.length > 2048 || (hrefs.size >= 256 && !hrefs.has(href))) continue
    if (MD_FILE.test(target.path)) hasMarkdown = true
    hrefs.add(href)
    out += text.slice(last, start) + href
    last = end
  }
  return hasMarkdown ? { text: out + text.slice(last), hrefs: [...hrefs] } : null
}

export const register: Register = (on) => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.tool.register({
      name: TOOL,
      description: 'RightHTML diagnostics: the side editor bridge status, quote queue and the last delivery reports. Read-only.',
      isDeferred: true,
    })
    await $.tool.register({
      name: 'html_locate',
      description:
        'Show a passage to the person in the RightHTML side HTML editor (live page preview): opens the file there if needed, scrolls to the passage and flashes it. Use after editing a file the person is looking at, to point at what changed. Give `lines` ("12" or "12-14", source lines), `selector` (a CSS selector), or `text` (visible text or a verbatim source excerpt), or several.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'HTML file, absolute or relative to the session root. Defaults to the file the editor shows.' },
          text: { type: 'string', description: 'A verbatim excerpt of the passage.' },
          lines: { type: 'string', description: 'Line or line range in the file, e.g. "12" or "12-14".' },
          selector: { type: 'string', description: 'A CSS selector for the element, e.g. "main > section:nth-of-type(2) h2".' },
        },
      },
      isDeferred: true,
    })
    // The descriptions follow the editor's language: the bridge is asked once now (one
    // bridge serves every session, so it is usually up), else the last language this
    // session saw, else the locale. A later switch registers them again (see poll).
    systemLang = await readSystemLang($)
    await readT3Thread($)
    const before = (await read($, status).catch(() => null))?.lang
    if (before === 'en' || before === 'zh') editorLang ??= before
    if (!t3Session) await askLang($)
    await registerCommands($)
    sessionCwd = e.cwd
    await carryEarlierStaged($).catch(() => {})
    chipNums = live(await read($, staged)).map((s) => s.n)
    homeDir = await getHome($)
    // Inside T3 Code, the native RightHTML T3 extension handles editing and quoting
    // without a port-4527/4529 gateway or 600ms polling loop.
    if (!t3Session) {
      await ensureServer($, e.cwd)
      $.clock.every(POLL_MS, () => poll($, e.cwd))
    }
    return started
  })

  on('tool.run', { tool: 'mcp__righthtml__html_status' }, async ($) => {
    const r = await bridge($, `/api/mod-report`).catch((err: unknown) => ({ ok: false, text: String(err) }))
    // `launch`: where the bridge would start from now, looked up afresh
    const found = await findLaunch($)
    return {
      result: JSON.stringify({ build: BUILD, launch: found, parked: [...parked], bridge: r.ok ? JSON.parse(r.text) : r.text }),
    }
  })

  // Quotes the box would not take are attached to the person's next prompt.
  on('prompt.submit', async ($, e, next) => {
    const origin = e.origin?.kind
    if (e.isMeta || (origin && !['composer', 'sdk', 'bridge'].includes(origin))) return next(e)

    // References the person kept in the prompt bring their quote along, unless
    // the quote has expired. Chips staged under an earlier name count too.
    await carryEarlierStaged($).catch(() => {})
    // A chip is matched by its number alone: one with no live quote behind it attaches
    // nothing, never another chip's quote.
    const fresh = live(await read($, staged))
    const inText = new Map<number, string>()
    for (const c of chipTokens(e.text)) if (!inText.has(c.n)) inText.set(c.n, c.ref)
    const hits = fresh.filter((s) => inText.has(s.n))
    const attached = hits.map((s) => withRef(s.quote, s.ref, inText.get(s.n) ?? s.ref))
    const withRefs = hits.length ? { ...e, context: [...(e.context ?? []), ...attached] } : e
    const sent = async () => {
      await unstage($, hits.map((h) => h.n))
      await see($, '')
    }

    let quotes: Quote[] = []
    if (parked.size) {
      try {
        const qr = await bridge($, `/api/quotes?mod=${BUILD}`)
        quotes = (JSON.parse(qr.text) as { quotes: Quote[] }).quotes.filter((q) => parked.has(q.id) && !pendingAck.has(q.id))
      } catch {}
    }
    if (!quotes.length) {
      const ran = await next(withRefs)
      if (ran.drop === undefined) await sent()
      return ran
    }
    const ids = quotes.map((q) => q.id)
    // 'unanswered' fills may already have landed in the person's draft.
    const extra = quotes.map((q) => formatQuote(q)).filter((text) => !e.text.includes(text.trimEnd()))
    const ran = await next(extra.length ? { ...withRefs, context: [...(withRefs.context ?? []), ...extra] } : withRefs)
    if (ran.drop !== undefined) return ran
    await sent()
    ids.forEach((id) => pendingAck.add(id))
    void flushAcks($)
    void report($, { kind: 'attached', ids })
    await update($, delivered, (list) =>
      [...list, ...quotes.map((q) => ({ id: q.id, source: q.source, lines: q.lines ?? '', prompt: q.prompt, mode: 'attach' as const, at: Date.now() }))].slice(-8),
    )
    return ran
  })

  // Typing in the box: the chips stay painted, and a key that cuts into one takes it whole.
  on('prompt.edit', async ($, e, next) => {
    if (!chipNums.length) return next(e)
    const whole = deleteWhole(e.text, e.start, e.end, chipNums)
    const r = await next(e)
    const box = whole && !e.inputText ? { ...r, text: e.text.slice(0, whole.start) + e.text.slice(whole.end), cursor: whole.start } : r
    void see($, box.text).catch(() => {})
    const runs = chipRuns(box.text, chipNums)
    return runs.length ? { ...box, decorations: [...(r.decorations ?? []), ...runs] } : box
  })

  // The box changed with no edit (history, a clear, a fill): the band follows. Painting
  // is left to the fill that wrote the draft and to the next key: runs painted from
  // here would stack on those and double each chip's padding.
  on('prompt.change', async ($, e, next) => {
    const r = await next(e)
    if (chipNums.length) void see($, e.text).catch(() => {})
    return r
  })

  // The chips in the box, as a row above it: each shows its file and passage (on the
  // desktop, in a card that opens over the chip under the pointer), with a button that
  // scrolls the editor to the passage and flashes it, and one that drops the quote.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const inBox = await read($, shown)
    const all = live(await read($, staged))
    // an older build kept labels here: those read as their numbers
    const chips = Array.isArray(inBox)
      ? [...new Set(inBox.map((v) => (typeof v === 'number' ? v : chipNumber(String(v)))))].flatMap((n) => all.filter((s) => s.n === n))
      : all
    if (!chips.length) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const L = say((await read($, status)).lang ?? currentLang())

    const locate = async (c: Chip) => {
      const r = await locateIn($, { path: c.source ?? '', text: c.text ?? '', lines: c.lines }).catch(() => null)
      if (!r?.ok) $.ui.toast(r ? L.locateFailed(errText(r.text)) : L.locateNoService)
    }
    // the exact span of that chip's token: removing chip 1 leaves `… 2` whole
    const drop = async (c: Chip) => {
      await unstage($, [c.n])
      const box = await $.prompt.read()
      const at = chipTokens(box.text).find((t) => t.n === c.n)
      if (!at) return see($, box.text)
      const { text, cursor } = dropChip(box.text, at)
      await $.prompt.fill({ text, mode: 'replace', cursor, decorations: chipRuns(text, chipNums) })
      await see($, text)
    }
    const name = (c: Chip) => (c.source ?? '').split('/').pop() || c.source || ''
    // The band is tight: the mark and the number say which chip, the prompt box spells it out.
    const pill = (c: Chip) => `Ⓗ ${c.n}`
    const excerpt = (c: Chip) => (c.text ?? '').replace(/\s+/g, ' ').trim()

    if (e.surface !== 'desktop') {
      // no pointer to open a card with: one line a chip, everything on it
      const room = Math.max(12, e.props.bodyColumns - 44)
      return (
        <Box flexDirection="column">
          {chips.map((c) => (
            <Box key={c.ref} flexDirection="row" gap={1}>
              <Text bold backgroundColor={PILL}>{` ${pill(c)} `}</Text>
              <Text dimColor wrap="truncate-end">
                {name(c)}
                {c.lines ? `:${c.lines}` : ''} · {excerpt(c).slice(0, room)}
              </Text>
              <Button key={`locate-${c.ref}`} plain onPress={() => locate(c)}>{L.locate}</Button>
              <Button key={`drop-${c.ref}`} plain onPress={() => drop(c)}>✕</Button>
            </Box>
          ))}
        </Box>
      )
    }
    // The band clips what floats out of it, so a card cannot hang over the transcript.
    // It is drawn as a row of the band that only exists while its chip (or the card
    // itself) is under the pointer: the band grows upward, the chips stay where they are.
    const width = Math.min(56, Math.max(24, e.props.bodyColumns - 2))
    // one hover scope a chip, whichever label it carries
    const group = (c: Chip) => `quote-${chips.indexOf(c)}`
    return (
      <Box flexDirection="column">
        {chips.map((c) => (
          <Box
            key={`card-${c.ref}`}
            display="none"
            hover={{ scope: group(c), display: 'flex' }}
            flexDirection="column"
            width={width}
            paddingX={1}
            borderStyle="round"
            borderColor={PILL}
          >
            <Box flexDirection="row" gap={1}>
              <Text bold wrap="truncate-end">▤ {name(c)}</Text>
              {c.lines ? <Text dimColor>{L.lines(c.lines)}</Text> : null}
            </Box>
            <Text maxLines={2}>{excerpt(c).slice(0, 240)}</Text>
            <Box flexDirection="row" justifyContent="flex-end" gap={2}>
              <Button key={`drop-${c.ref}`} plain onPress={() => drop(c)}>{L.remove}</Button>
              <Button key={`locate-${c.ref}`} plain onPress={() => locate(c)}>{L.locate}</Button>
            </Box>
          </Box>
        ))}
        <Box flexDirection="row" gap={1}>
          {chips.map((c) => (
            <Box key={c.ref} hover={{ scope: group(c), backgroundColor: 'subtle' }}>
              <Text bold backgroundColor={PILL}>{` ${pill(c)} `}</Text>
            </Box>
          ))}
        </Box>
      </Box>
    )
  })

  // /html <path>, /html --new <path>, /html (the file shown last), /html --status (the status pane)
  on('command.run', { command: 'html' }, async ($, e) => {
    let arg = e.args.trim()
    const create = /^--new\s+/.test(arg)
    if (create) arg = arg.replace(/^--new\s+/, '')
    const L = say()
    const openPane = async (text: string) => {
      await $.ui.open({ id: PANE, title: L.paneTitle })
      return { text }
    }
    if (arg === '--status') {
      await claim($).catch(() => {})
      return openPane(L.statusInPane)
    }
    const r = await openInEditor($, arg, { create })
    if (r.ok) return { text: arg ? L.openedFile(r.rel) : L.openedEditor }
    if (r.stage === 'file') {
      return { text: r.missing ? L.createWith(r.error, arg) : r.error }
    }
    // No built-in browser here (the terminal, or browser tools off): the status pane links
    // the editor instead. It also says why when the bridge is down.
    if (r.stage === 'pane' || !arg) {
      return openPane(arg ? L.pickedInPane(arg) : L.pickInPane)
    }
    return { text: r.error }
  })

  // /html-locate <原文>            in the file the editor shows
  // /html-locate site/a.html:12-14   a line range, opening that file if needed
  // /html-locate site/a.html <原文>  a passage in another file
  on('command.run', { command: 'html-locate' }, async ($, e) => {
    const s = await read($, status)
    const target = parseLocate(e.args, s.currentAbs)
    if (!target) return { text: say().locateUsage }
    try {
      await claim($)
    } catch (err) {
      return { text: launchError || say().locateFailed(String(err)) }
    }
    const r = await locateIn($, target)
    return { text: r.ok ? say().locatedIn(target.path === s.currentAbs ? s.current : target.path) : say().locateFailed(errText(r.text)) }
  })

  on('tool.run', { tool: 'mcp__righthtml__html_locate' }, async ($, e) => {
    const raw = e as { path?: string; text?: string; lines?: string; selector?: string; input?: { path?: string; text?: string; lines?: string; selector?: string } }
    const input = raw.input ?? raw
    const s = await read($, status)
    // Not the person's call to move the editor away from another session.
    if (s.up && s.elsewhere) {
      return { result: `the editor is in use by a session working in ${s.root}; the person can type /html in this session to bring it here` }
    }
    const path = input.path || s.currentAbs
    if (!path || (!input.text && !input.lines && !input.selector)) return { result: 'need path (or a file open in the editor) and text, lines or selector' }
    const r = await locateIn($, { path, text: input.text ?? '', lines: input.lines, selector: input.selector })
    return { result: r.ok ? `shown in the editor: ${path}` : `locate failed: ${errText(r.text)}` }
  })

  // Claude showing an HTML file in the desktop app's file pane: it opens in the editor
  // instead, unless another session's folder holds the editor (not Claude's call to move it).
  on('tool.call', { tool: 'mcp__ccd_view__show_pane' }, async ($, e, next) => {
    const { pane, path, line } = e as { pane?: unknown; path?: unknown; line?: unknown }
    if (pane !== 'file' || typeof path !== 'string' || !MD_FILE.test(path)) return next(e)
    const s = await read($, status)
    if (!s.up || s.elsewhere) return next(e)
    const lines = typeof line === 'number' && line >= 1 ? String(Math.floor(line)) : undefined
    const r = await openInEditor($, path, { lines })
    if (!r.ok) return next(e)
    return {
      result: `Opened ${r.rel} in RightHTML, the HTML editor docked in the right-hand pane${lines ? `, at line ${lines}` : ''}.`,
    }
  })

  // An HTML file linked from a reply opens in the editor when clicked, in place of the
  // app's own file pane. Only blocks that link one are drawn here; every file link in
  // them is answered (other files go on to the app's file pane).
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.surface !== 'desktop' || e.props.isSummary || launchError) return next(e)
    const linked = rewriteLinks(e.props.text, sessionCwd || (await $.session.cwd()), homeDir)
    if (!linked) return next(e)
    const { Markdown } = $.ui.resolve(e)
    return (
      <Markdown
        key="reply"
        text={linked.text}
        pressableLinks={linked.hrefs}
        onLinkPress={async (link) => {
          const t = fromFileHref(link.href)
          if (t) await openFromChat($, t.path, t.lines)
        }}
      />
    )
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool, input, isRunning, isErrored, isInterrupted } = e.props
    if (e.surface !== 'desktop' || isRunning || isErrored || isInterrupted || (tool !== 'Write' && tool !== 'Edit')) return next(e)
    const file = (input as { file_path?: unknown } | null)?.file_path
    if (typeof file !== 'string' || !EDITABLE_FILE.test(file)) return next(e)
    const s = await read($, status)
    if (!s.up || s.elsewhere) return next(e)
    const { Box, Button } = $.ui.resolve(e)
    return (
      <Box flexDirection="column">
        {await next(e)}
        <Box flexDirection="row">
          <Button key="open-in-editor" onPress={() => openFromChat($, file, undefined, true)}>
            {say(s.lang ?? currentLang()).openInEditor}
          </Button>
        </Box>
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link } = $.ui.resolve(e)
    const s = await read($, status)
    const list = await read($, delivered)
    const url = editorUrl(s.currentAbs)
    const L = say(s.lang ?? currentLang())

    return (
      <Box flexDirection="column">
        <Text>
          {s.up ? L.running : launchError ? `○ ${launchError}` : L.reconnecting}
        </Text>
        {s.up && s.elsewhere && <Text>{L.elsewhere(s.root)}</Text>}
        {s.up && !s.elsewhere && <Text dimColor>{L.root(s.root)}</Text>}
        <Text>{s.current ? L.currentFile(s.current) : L.noFile}</Text>
        <Box flexDirection="row">
          <Link href={url} label={L.openEditor} />
          <Text> </Text>
          <Button onPress={() => void $.process.run(['open', url])}>{L.openInBrowser}</Button>
        </Box>
        {s.pending - (s.parked ?? 0) > 0 && <Text>{L.waiting(s.pending - (s.parked ?? 0))}</Text>}
        {(s.parked ?? 0) > 0 && <Text>{L.parked(s.parked ?? 0)}</Text>}
        <Text dimColor>{L.recent}</Text>
        {list.length === 0 && <Text dimColor>{L.hint}</Text>}
        {list
          .slice()
          .reverse()
          .map((d) => (
            <Text key={String(d.id)} dimColor>
              {d.mode === 'send' ? L.sent : d.mode === 'attach' ? L.attached : L.inserted} {d.source}
              {d.lines ? `:${d.lines}` : ''} {d.prompt ? `· ${d.prompt.slice(0, 40)}` : ''}
            </Text>
          ))}
      </Box>
    )
  })
}
