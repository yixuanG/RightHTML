import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'
import { CHIP_LABELS, STRINGS, chipNumber, chipRuns, chipSpans, chipTokens, deleteWhole, dropChip, fileHref, fromFileHref, leadingJson, linkTarget, localeLang, nodeOk, parseLocate, placeChip, quoteRef, rewriteLinks } from './register'

type On = Parameters<TestBody>[1]
type McpCall = { server: string; tool: string; args: Record<string, unknown> }

const toolRow = {
  plugin: 'righthtml',
  surface: 'desktop',
  component: 'ToolUse',
  requestId: 'markdown-write',
  props: {
    tool_use_id: 'markdown-write',
    tool: 'Write',
    input: { file_path: '/workspace/设计 方案.html' },
    isRunning: false,
    isErrored: false,
    isInterrupted: false,
  },
} as const

const upStatus = (extra: Record<string, unknown> = {}) => ({
  value: {
    version: 1,
    value: { shape: 'status-1', value: { up: true, root: '/workspace', current: '', currentAbs: '', pending: 0, ...extra } },
  },
})

const ran = (stdout: string, exitCode = 0) => ({
  value: { stdout, stderr: '', exitCode, isStdoutTruncated: false, isStderrTruncated: false },
})

// The machine as the mod's lookup sees it: HOME, the plugin's own folder, which files
// exist, the config file if any, which node binaries run (and their versions), nvm's list.
type Machine = { root?: string; files?: string[]; config?: object; nodes?: Record<string, string>; nvm?: string[]; env?: Record<string, string> }
function machine(on: On, m: Machine) {
  mock.env(on, { HOME: '/home/me', ...m.env })
  on('process.hookEnv', () => ({ value: (m.root ? { CLAUDE_PLUGIN_ROOT: m.root } : {}) as Record<string, string> }))
  on('process.run', (_, e) => {
    const [cmd = '', arg = ''] = e.argv
    if (cmd === 'test') return ran('', (m.files ?? []).includes(e.argv[2] ?? '') ? 0 : 1)
    if (cmd === 'cat') {
      if (!arg.endsWith('config.json')) return ran('test-token')
      return m.config ? ran(JSON.stringify(m.config)) : ran('', 1)
    }
    if (cmd === 'ls') return m.nvm ? ran(m.nvm.join('\n')) : ran('', 1)
    const version = m.nodes?.[cmd]
    return version ? ran(`${version}\n`) : ran('', 127)
  })
}

// The bridge on 4527 and Claude Desktop's browser and pane tools, as a session in /workspace
// sees them. `editors` is how many editor pages a switch of file reaches. A test registers
// its own hooks, then calls `start`.
function desktopMocks(on: On, opts: { tabs?: { tabId: string; origin: string }[]; editors?: number; lang?: string | null; env?: Record<string, string>; commands?: boolean; t3?: boolean; onFetch?: (pathname: string) => { deny: string } | undefined } = {}) {
  const calls: McpCall[] = []
  const posted: { path: string; body: Record<string, unknown> }[] = []
  const fetched: string[] = []
  const bridge = { editors: opts.editors ?? 0, lang: opts.lang ?? null }
  const clock = mock.clock(on)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  if (!opts.commands) on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  machine(on, { root: '/repo/mod', files: ['/repo/server/index.mjs'], nodes: { node: '24.1.0' }, env: opts.env })
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    const override = opts.onFetch?.(pathname)
    if (override) return override
    fetched.push(e.url)
    const body = typeof e.init?.body === 'string' ? (JSON.parse(e.init.body) as Record<string, unknown>) : {}
    if (e.init?.method === 'POST') posted.push({ path: pathname, body })
    let result: unknown = { ok: true }
    if (pathname === '/api/state') result = { root: '/workspace', current: null, currentRel: null, lang: bridge.lang }
    if (pathname === '/api/quotes') result = { quotes: [] }
    if (pathname === '/api/current' || pathname === '/api/locate') {
      const p = String(body.path)
      const abs = p.startsWith('/') ? p : `/workspace/${p}`
      result = { ok: true, path: abs, rel: abs.replace('/workspace/', ''), editors: bridge.editors }
    }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('mcp.call', (_, e) => {
    calls.push({ server: e.server, tool: e.tool, args: e.args })
    // In T3 Code there is no Claude Desktop browser or pane, only the thread's t3-code server.
    if (opts.t3 && e.server !== 't3-code') return { value: { content: [{ type: 'text', text: `No MCP server named ${e.server}` }], isError: true } }
    const text =
      e.tool === 'tabs_context'
        ? `${JSON.stringify({ browserOpen: !!opts.tabs?.length, tabs: opts.tabs ?? [] }, null, 2)}\nThe Browser pane isn't open yet. Call preview_start or navigate with {"url": "https://…"} to open it.`
        : 'ok'
    return { value: { content: [{ type: 'text', text }], isError: false } }
  })
  const start = ($: Engine) => $.session.start({ cwd: '/workspace', surface: 'desktop', isInteractive: true })
  return { calls, posted, fetched, bridge, start, clock }
}

const opened = (calls: McpCall[]) => {
  const open = calls.find((c) => c.tool === 'preview_start' || c.tool === 'navigate')
  return open ? new URL(String(open.args.url)) : null
}

test('successful Markdown writes add a desktop button that opens the file in the right-hand editor', async ($, on) => {
  const { calls, start } = desktopMocks(on)
  on('state.get', () => upStatus())
  on('ui.render', { component: 'ToolUse' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>Original tool output</Text>
  })
  await start($)

  const row = await $.ui.mount(toolRow)
  expect(await row.find({ type: 'Text', text: 'Original tool output' })).toBeTruthy()
  expect((await row.find({ type: 'Button', key: 'open-in-editor' }))?.text).toBe('Open in the HTML editor on the right')
  await row.press({ key: 'open-in-editor' })
  const url = opened(calls)
  expect(url?.hostname).toBe('localhost')
  expect(url?.searchParams.get('file')).toBe(toolRow.props.input.file_path)
  expect(url?.searchParams.get('t')).toBe('test-token')
  expect(calls.at(-1)).toEqual({ server: 'ccd_view', tool: 'show_pane', args: { pane: 'preview' } })
  await row.unmount()

  const failed = await $.ui.mount({ ...toolRow, props: { ...toolRow.props, isErrored: true } })
  expect(await failed.find({ type: 'Button', key: 'open-in-editor' })).toBe(undefined)
  await failed.unmount()
})

test('a Markdown file linked from a desktop reply opens in the right-hand editor', async ($, on) => {
  const { calls, posted, start } = desktopMocks(on)
  on('ui.render', { component: 'AssistantMessage' }, ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>native reply</Text>
  })
  await start($)
  const text =
    'See [plan](docs/plan.html:12) and [a.ts](src/a.ts:3), `[code](x.html)`, ![pic](i.html), [web](https://example.com/README.html) and [notes](<~/设计 方案.html>).'
  const reply = { plugin: 'righthtml', surface: 'desktop', component: 'AssistantMessage', requestId: 'm1' } as const
  const block = await $.ui.mount({ ...reply, props: { text, isFirstOfReply: true } })
  const md = await block.find({ type: 'Markdown', key: 'reply' })
  const plan = 'file:///workspace/docs/plan.html#L12'
  const code = 'file:///workspace/src/a.ts#L3'
  const notes = 'file:///home/me/%E8%AE%BE%E8%AE%A1%20%E6%96%B9%E6%A1%88.html'
  expect(md?.props.text).toBe(
    `See [plan](${plan}) and [a.ts](${code}), \`[code](x.html)\`, ![pic](i.html), [web](https://example.com/README.html) and [notes](${notes}).`,
  )
  expect(md?.props.pressableLinks).toEqual([plan, code, notes])

  await block.press({ key: 'reply', link: { href: plan } })
  // At a line, one locate both switches the editor and points at the line.
  expect(posted.filter((p) => p.path === '/api/current')).toEqual([])
  expect(posted.find((p) => p.path === '/api/locate')?.body).toEqual({ path: '/workspace/docs/plan.html', text: '', lines: '12' })
  expect(opened(calls)?.searchParams.get('lines')).toBe('12')
  expect(calls.at(-1)).toEqual({ server: 'ccd_view', tool: 'show_pane', args: { pane: 'preview' } })

  calls.length = 0
  await block.press({ key: 'reply', link: { href: code } })
  expect(calls).toEqual([{ server: 'ccd_view', tool: 'show_pane', args: { pane: 'file', path: '/workspace/src/a.ts', line: 3 } }])
  await block.unmount()

  // No Markdown file linked, or not the desktop: the app draws the block itself.
  const plain = await $.ui.mount({ ...reply, requestId: 'm2', props: { text: 'Edited [a.ts](src/a.ts).', isFirstOfReply: true } })
  expect(await plain.find({ type: 'Markdown', key: 'reply' })).toBe(undefined)
  await plain.unmount()
  const terminal = await $.ui.mount({ ...reply, surface: 'terminal', requestId: 'm3', props: { text, isFirstOfReply: true } })
  expect(await terminal.find({ type: 'Markdown', key: 'reply' })).toBe(undefined)
  await terminal.unmount()
})

test('a live editor tab is brought to the front; a stale one is reloaded', async ($, on) => {
  const tab = { tabId: 't1', origin: 'http://localhost:4527' }
  const { calls, bridge, start } = desktopMocks(on, { tabs: [tab], editors: 0 })
  await start($)
  const md = (args: string) =>
    $.command.run({ command: 'html', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await md('docs/a.html')
  expect(calls.map((c) => c.tool)).toEqual(['tabs_context', 'navigate', 'show_pane'])
  expect(calls[1]?.args.tabId).toBe('t1')

  calls.length = 0
  bridge.editors = 1
  const r = await md('docs/b.html')
  expect(calls.map((c) => c.tool)).toEqual(['tabs_context', 'tabs_select', 'show_pane'])
  expect(r.text).toBe('Opened docs/b.html in the editor on the right')
})

test('in T3 Code, /md opens the editor in the thread preview browser', async ($, on) => {
  const { calls, start } = desktopMocks(on, { t3: true })
  await start($)
  const r = await $.command.run({ command: 'html', args: 'docs/a.html', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(r.text).toBe('Opened docs/a.html in the editor on the right')
  const open = calls.at(-1)
  expect(open?.server).toBe('t3-code')
  expect(open?.tool).toBe('preview_open')
  expect(open?.args.open).toBe(true)
  const url = new URL(String(open?.args.url))
  expect(url.searchParams.get('file')).toBe('/workspace/docs/a.html')
  expect(url.searchParams.get('t')).toBe('test-token')
})

test('a T3 Code session opens the editor for its thread and skips gateway polling', async ($, on) => {
  const { calls, fetched, start, clock } = desktopMocks(on, { t3: true, env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', T3CODE_THREAD_ID: 'mcp:abc-123' } })
  await start($)
  await $.command.run({ command: 'html', args: 'docs/a.html', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  const url = new URL(String(calls.at(-1)?.args.url))
  expect(url.searchParams.get('thread')).toBe('mcp:abc-123')
  await clock.advance(2000)
  const polls = fetched.filter((u) => new URL(u).pathname === '/api/quotes')
  expect(polls.length).toBe(0)
})

test('a T3 Code session without a usable thread id still skips gateway polling', async ($, on) => {
  const { calls, fetched, start, clock } = desktopMocks(on, { t3: true, env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', T3CODE_THREAD_ID: '-bad' } })
  await start($)
  await $.command.run({ command: 'html', args: 'docs/a.html', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(new URL(String(calls.at(-1)?.args.url)).searchParams.has('thread')).toBe(false)
  await clock.advance(2000)
  expect(fetched.some((u) => new URL(u).pathname === '/api/quotes')).toBe(false)
})

test('a T3 Code session cold-starting /html catches ECONNREFUSED, spawns server, and retries /api/state', async ($, on) => {
  let spawned = false
  let stateCalls = 0
  const { calls, start } = desktopMocks(on, {
    t3: true,
    env: { CLAUDE_CODE_ENTRYPOINT: 't3-code', T3CODE_THREAD_ID: 'mcp:cold-1' },
    onFetch: (pathname) => {
      if (pathname === '/api/state') {
        stateCalls++
        if (!spawned || stateCalls < 2) return { deny: 'ECONNREFUSED' }
      }
      return undefined
    },
  })
  on('process.spawn', async function* () {
    spawned = true
    return { value: { exitCode: 0 } }
  })
  await start($)
  expect(spawned).toBe(false)
  const r = await $.command.run({ command: 'html', args: 'docs/a.html', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(spawned).toBe(true)
  expect(stateCalls >= 2).toBe(true)
  expect(r.text).toBe('Opened docs/a.html in the editor on the right')
  expect(new URL(String(calls.at(-1)?.args.url)).searchParams.get('thread')).toBe('mcp:cold-1')
})

test('a T3 thread id from another entrypoint is ignored', async ($, on) => {
  const { calls, fetched, start, clock } = desktopMocks(on, { t3: true, env: { T3CODE_THREAD_ID: 'abc' } })
  await start($)
  await $.command.run({ command: 'html', args: 'docs/a.html', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  expect(new URL(String(calls.at(-1)?.args.url)).searchParams.has('thread')).toBe(false)
  await clock.advance(2000)
  expect(fetched.some((u) => new URL(u).pathname === '/api/quotes' && new URL(u).searchParams.has('mod'))).toBe(true)
})

test('Claude showing a Markdown file in the file pane gets the editor instead', async ($, on) => {
  const { calls, start } = desktopMocks(on)
  let status = upStatus()
  on('state.get', () => status)
  on('tool.call', () => ({ result: 'the app file pane' }))
  await start($)
  const show = (path: string) => $.tool.call({ tool: 'mcp__ccd_view__show_pane', tool_use_id: `show-${path}`, pane: 'file', path, line: 4 })

  const r = await show('docs/plan.html')
  expect(r.result).toBe('Opened docs/plan.html in RightHTML, the HTML editor docked in the right-hand pane, at line 4.')
  expect(opened(calls)?.searchParams.get('lines')).toBe('4')

  expect((await show('src/a.ts')).result).toBe('the app file pane')
  // Another session's folder holds the editor: not Claude's call to move it.
  status = upStatus({ elsewhere: true })
  expect((await show('docs/plan.html')).result).toBe('the app file pane')
})

test('file links parse to absolute paths and lines, and survive the round trip', () => {
  const cwd = '/workspace/app'
  expect(linkTarget('docs/plan.html:12-14', cwd, '/home/me')).toEqual({ path: '/workspace/app/docs/plan.html', lines: '12-14' })
  expect(linkTarget('../README.html#L7', cwd, '/home/me')).toEqual({ path: '/workspace/README.html', lines: '7' })
  expect(linkTarget('<my notes.html>', cwd, '/home/me')).toEqual({ path: '/workspace/app/my notes.html', lines: undefined })
  expect(linkTarget('file:///tmp/a%20b.html', cwd, '/home/me')).toEqual({ path: '/tmp/a b.html', lines: undefined })
  expect(linkTarget('~/x.html', cwd, '/home/me')).toEqual({ path: '/home/me/x.html', lines: undefined })
  expect(linkTarget('README.html#usage', cwd, '/home/me')).toEqual({ path: '/workspace/app/README.html', lines: undefined })
  for (const web of ['https://github.com/a/b/README.html', 'mailto:a@b.c', '#heading']) expect(linkTarget(web, cwd, '')).toBe(null)

  const target = { path: "/w/设计 (v2) #1's.html", lines: '3-4' }
  const href = fileHref(target)
  expect(href).toBe('file:///w/%E8%AE%BE%E8%AE%A1%20%28v2%29%20%231%27s.html#L3-4')
  expect(new URL(href).href).toBe(href)
  expect(fromFileHref(href)).toEqual(target)
})

test('replies link Markdown only outside code, and keep blocks without it', () => {
  const fenced = 'Before\n```md\n[a](a.html)\n```\nafter'
  expect(rewriteLinks(fenced, '/w', '')).toBe(null)
  expect(rewriteLinks('[[x]](a.html "Title")', '/w', '')).toEqual({ text: '[[x]](file:///w/a.html "Title")', hrefs: ['file:///w/a.html'] })
  expect(rewriteLinks('[`register.tsx`](src/register.tsx) only', '/w', '')).toBe(null)
})

test('the bridge is found beside the mod, else from the config, with no setup step', async ($, on) => {
  const m: Machine = { root: '/repo/mod', files: ['/repo/server/index.mjs'], nodes: { node: '24.1.0' } }
  machine(on, m)
  // html_status reports the lookup as it stands now
  const findLaunch = async () => {
    const r = await $.tool.run({ tool: 'mcp__righthtml__html_status', tool_use_id: 'status' })
    return (JSON.parse(String(r.result)) as { launch: unknown }).launch
  }
  expect(await findLaunch()).toEqual({ node: 'node', server: '/repo/server/index.mjs' })

  // A copy in a session's mods folder has no server beside it: the config names one.
  m.root = '/home/me/.claude/dev-mods/s1/righthtml'
  m.config = { server: '/repo/server/index.mjs', node: '/opt/node' }
  m.files = ['/repo/server/index.mjs', '/opt/node']
  expect(await findLaunch()).toEqual({ node: '/opt/node', server: '/repo/server/index.mjs' })

  // No node on the app's PATH: nvm's newest that is recent enough.
  m.root = '/repo/mod'
  m.config = undefined
  m.files = ['/repo/server/index.mjs']
  m.nvm = ['v20.1.0', 'v24.22.3', 'v22.3.0']
  m.nodes = { '/home/me/.nvm/versions/node/v24.22.3/bin/node': '24.22.3' }
  expect(await findLaunch()).toEqual({ node: '/home/me/.nvm/versions/node/v24.22.3/bin/node', server: '/repo/server/index.mjs' })

  m.nodes = {}
  expect(await findLaunch()).toHaveProperty('error')
  m.files = []
  expect(await findLaunch()).toHaveProperty('error')
})

test('the server runs on Node 22.12 or newer', () => {
  expect(nodeOk('22.12.0')).toBe(true)
  expect(nodeOk('v24.22.3\n')).toBe(true)
  expect(nodeOk('22.11.9')).toBe(false)
  expect(nodeOk('20.19.0')).toBe(false)
  expect(nodeOk('')).toBe(false)
})

test('the JSON a desktop tool answers with is read past the prose after it', () => {
  expect(leadingJson('{\n  "tabs": [{ "origin": "a}b" }]\n}\nCall navigate with {"url": "x"}')).toEqual({ tabs: [{ origin: 'a}b' }] })
  expect(leadingJson('no json')).toBe(null)
})

test('locate accepts a quoted path with a line range or excerpt', () => {
  expect(parseLocate('"docs/设计 方案.html":12-14', '')).toEqual({ path: 'docs/设计 方案.html', text: '', lines: '12-14' })
  expect(parseLocate('"docs/设计 方案.html" 引用原文', '')).toEqual({ path: 'docs/设计 方案.html', text: '引用原文', lines: undefined })
})

test('a refused direct send stays queued and is acknowledged after the next typed prompt', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 1, source: 'sample.html', text: 'selected passage', prompt: 'Tighten this', lines: '12', mode: 'send' }
  let waiting = true
  let attachments: readonly string[] = []
  let typed = false
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/sample.html', currentRel: 'sample.html' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.submit', (_, e) => {
    if (!typed) return { drop: 'not accepted' }
    attachments = e.context ?? []
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(waiting).toBe(true)

  typed = true
  await $.prompt.submit({ text: 'Use this selection.', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(attachments).toEqual(['<selection_quote source="sample.html" lines="12">\nselected passage\n</selection_quote>\nTighten this'])
  expect(waiting).toBe(false)
})

test('html_locate tool forwards top-level path and text arguments to /api/locate', async ($, on) => {
  let located: Record<string, unknown> | null = null
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    if (new URL(e.url).pathname === '/api/locate' && typeof e.init?.body === 'string') {
      located = JSON.parse(e.init.body) as Record<string, unknown>
    }
    return { value: { status: 200, ok: true, headers: {}, text: '{"ok":true}' } }
  })
  const res = await $.tool.run({ tool: 'mcp__righthtml__html_locate', tool_use_id: 'locate-1', path: 'mod/README.html', text: 'Mermaid 图表' })
  expect(res).toEqual({ result: 'shown in the editor: mod/README.html' })
  expect(located).toEqual({ path: 'mod/README.html', text: 'Mermaid 图表' })
})

test('a quote is a numbered chip label in the box, from 1, in either language', () => {
  for (const lang of ['en', 'zh'] as const) {
    const label = CHIP_LABELS[lang]
    expect(quoteRef([], lang)).toBe(`${label} 1`)
    expect(quoteRef([`${label} 1`], lang)).toBe(`${label} 2`)
    // a bare label, as earlier builds wrote the first chip, holds number 1
    expect(quoteRef([label], lang)).toBe(`${label} 2`)
    expect(quoteRef([label, `${label} 2`], lang)).toBe(`${label} 3`)
    expect(quoteRef([`${label} 2`], lang)).toBe(`${label} 1`)
  }
  expect(CHIP_LABELS).toEqual({ en: 'Ⓗ Selection', zh: 'Ⓗ 网页选区' })
  // a number taken under the other label is taken
  expect(quoteRef(['Ⓗ 网页选区'], 'en')).toBe('Ⓗ Selection 2')
  expect(quoteRef(['Ⓗ Selection 1', 'Ⓗ 网页选区 2'], 'zh')).toBe('Ⓗ 网页选区 3')
  expect([
    chipNumber('Ⓗ Selection'), chipNumber('Ⓗ Selection 1'), chipNumber('Ⓗ 网页选区 12'), chipNumber('Ⓗ Selection 0'),
    chipNumber('Ⓗ Selection 01'), chipNumber('Ⓗ Selection 1a'), chipNumber('Ⓗ Selections'), chipNumber('note'),
  ]).toEqual([1, 1, 12, 0, 0, 0, 0, 0])
})

test('one tokenizer: a label, then optionally a space and a number that runs on into nothing', () => {
  const at = (text: string) => chipTokens(text).map((c) => [c.ref, c.n, c.start, c.end])
  for (const label of Object.values(CHIP_LABELS)) {
    const L = label.length
    expect(at(`${label} 12 x`)).toEqual([[`${label} 12`, 12, 0, L + 3]])
    expect(at(`${label} 1`)).toEqual([[`${label} 1`, 1, 0, L + 2]])
    // bare: chip 1, as earlier builds wrote it
    expect(at(`${label} fix`)).toEqual([[label, 1, 0, L]])
    expect(at(label)).toEqual([[label, 1, 0, L]])
    // a number running on into a letter or digit, a bare label before a space and a
    // digit, a label running on into a letter or digit: no chip at all
    for (const text of [`${label} 1a`, `${label} 12b`, `${label} 0`, `${label} 01`, `${label}9`, `${label}XYZ`, `${label} 1_`.slice(0, -1) + 'Z']) {
      expect(at(text)).toEqual([])
    }
    // Chinese straight after a chip is fine
    expect(at(`${label}改`)).toEqual([[label, 1, 0, L]])
    expect(at(`${label} 3改一下`)).toEqual([[`${label} 3`, 3, 0, L + 2]])
    // punctuation ends it
    expect(at(`(${label} 2).`)).toEqual([[`${label} 2`, 2, 1, L + 3]])
  }
  // both spellings, any order
  expect(at('Ⓗ Selection 2\nⒽ 网页选区 1 Ⓗ Selection')).toEqual([
    ['Ⓗ Selection 2', 2, 0, 13], ['Ⓗ 网页选区 1', 1, 14, 22], ['Ⓗ Selection', 1, 23, 34],
  ])
})

test('the mod speaks the language of the locale, Chinese for any zh locale and English otherwise', () => {
  expect([localeLang('zh_CN.UTF-8'), localeLang('zh-Hant-TW'), localeLang('zh'), localeLang('en_US.UTF-8'), localeLang('fr_FR'), localeLang('C'), localeLang('POSIX'), localeLang('C.UTF-8'), localeLang(''), localeLang(undefined)])
    .toEqual(['zh', 'zh', 'zh', 'en', 'en', null, null, null, null, null])
  // every string has both languages
  expect(Object.keys(STRINGS.zh).sort()).toEqual(Object.keys(STRINGS.en).sort())
})

test('English with no locale, Chinese from a zh locale, and the editor’s own setting over both', async ($, on) => {
  const { start, clock, bridge } = desktopMocks(on, { env: { LC_ALL: 'zh_CN.UTF-8', LANG: 'en_US.UTF-8' }, commands: true })
  const registered: Record<string, string> = {}
  on('command.register', (_, e) => {
    registered[e.name] = e.description ?? ''
    return { value: { command: e.name } }
  })
  on('state.get', () => upStatus())
  await start($)
  // LC_ALL comes before LANG
  expect(registered.html).toBe(STRINGS.zh.mdCommand)
  const md = (args: string) => $.command.run({ command: 'html', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 80 } })
  await clock.advance(600)
  expect((await md('docs/a.html')).text).toBe('已在右侧编辑器打开 docs/a.html')
  // English picked in the editor's settings
  bridge.lang = 'en'
  await clock.advance(600)
  expect((await md('docs/a.html')).text).toBe('Opened docs/a.html in the editor on the right')
  bridge.lang = null
  await clock.advance(600)
  expect((await md('docs/a.html')).text).toBe('已在右侧编辑器打开 docs/a.html')
})

test('Chinese picked in the editor reaches the Desktop button and the band', async ($, on) => {
  const { start, clock } = desktopMocks(on, { lang: 'zh', env: { LANG: 'en_US.UTF-8' } })
  on('state.get', () => upStatus({ lang: 'zh' }))
  await start($)
  await clock.advance(600)
  const row = await $.ui.mount(toolRow)
  expect((await row.find({ type: 'Button', key: 'open-in-editor' }))?.text).toBe('在右侧 HTML 编辑器打开')
  await row.unmount()
})

test('chips are found where they stand, by number', () => {
  const refs = ['Ⓗ 网页选区', 'Ⓗ 网页选区 2']
  const text = 'Ⓗ 网页选区 2 对照 Ⓗ 网页选区 改'
  expect(chipSpans(text, refs)).toEqual([
    { ref: 'Ⓗ 网页选区 2', n: 2, start: 0, end: 8 },
    { ref: 'Ⓗ 网页选区', n: 1, start: 12, end: 18 },
  ])
  // numbers do as well as labels, and either spelling is the same chip
  expect(chipSpans(text, [1, 2])).toEqual(chipSpans(text, refs))
  expect(chipSpans('Ⓗ Selection 2 Ⓗ Selection 1', ['Ⓗ 网页选区 1']).map((c) => c.ref)).toEqual(['Ⓗ Selection 1'])
  // only the second chip is staged: the first label alone is not it
  expect(chipSpans('Ⓗ 网页选区 2 改', ['Ⓗ 网页选区 2']).map((c) => c.ref)).toEqual(['Ⓗ 网页选区 2'])
  expect(chipSpans('Ⓗ 网页选区 23', ['Ⓗ 网页选区 2'])).toEqual([])
  expect(chipSpans('no chip here', refs)).toEqual([])
})

test('a chip is painted as a pill: padded, tinted, with the draft untouched', () => {
  const runs = chipRuns('改 Ⓗ 网页选区 这里', ['Ⓗ 网页选区'])
  expect(runs.map((r) => [r.start, r.end, r.virtualText ?? ''])).toEqual([
    [2, 2, ' '],
    [2, 8, ''],
    [8, 8, ' '],
  ])
  expect(runs.every((r) => r.backgroundColor)).toBe(true)
})

test('a deletion that cuts into a chip takes the whole chip', () => {
  const refs = ['Ⓗ 网页选区']
  const text = 'a Ⓗ 网页选区 b'
  expect(deleteWhole(text, 7, 8, refs)).toEqual({ start: 2, end: 8 }) // Backspace at its end
  expect(deleteWhole(text, 2, 3, refs)).toEqual({ start: 2, end: 8 }) // Delete at its start
  expect(deleteWhole(text, 0, 1, refs)).toBe(null) // outside
  expect(deleteWhole(text, 2, 8, refs)).toBe(null) // already the whole chip
  expect(deleteWhole(text, 4, 4, refs)).toBe(null) // an insertion
})

test('a new chip starts its own line when text stands before the cursor', () => {
  const chip = 'Ⓗ 网页选区 3 '
  // empty or blank box: where the cursor is
  expect(placeChip('', 0, chip)).toEqual({ draft: chip, cursor: chip.length })
  expect(placeChip('  ', 2, chip)).toEqual({ draft: `  ${chip}`, cursor: 2 + chip.length })
  // after text: a line break, and no trailing space left on the line above
  const one = 'Ⓗ 网页选区 2 some instruction'
  for (const before of [one, `${one} `, `${one} \t `]) {
    expect(placeChip(before, before.length, chip)).toEqual({ draft: `${one}\n${chip}`, cursor: one.length + 1 + chip.length })
  }
  // already at the start of a line, indented or not
  for (const before of [`${one}\n`, `${one}\n  `]) {
    expect(placeChip(before, before.length, chip)).toEqual({ draft: before + chip, cursor: before.length + chip.length })
  }
  // in the middle of text: the text after the cursor stays as it is
  expect(placeChip('fix this and that', 9, chip)).toEqual({ draft: `fix this\n${chip}and that`, cursor: 9 + chip.length })
  expect(placeChip('fix this\nand that', 9, chip)).toEqual({ draft: `fix this\n${chip}and that`, cursor: 9 + chip.length })
})

test('a new chip in a CRLF draft gets a CRLF line break', () => {
  const chip = 'Ⓗ 网页选区 2 '
  const draft = 'first line\r\nsecond line'
  expect(placeChip(draft, draft.length, chip)).toEqual({ draft: `${draft}\r\n${chip}`, cursor: draft.length + 2 + chip.length })
  // the draft's break also when the cursor stands before its first one
  expect(placeChip('alpha beta\r\nlast', 5, chip).draft).toBe(`alpha\r\n${chip} beta\r\nlast`)
  // a draft with no line break yet takes \n
  expect(placeChip('one', 3, chip).draft).toBe(`one\n${chip}`)
})

test('removing a chip alone on its line leaves no empty line', () => {
  const refs = ['Ⓗ 网页选区 2', 'Ⓗ 网页选区 3']
  const drop = (text: string, ref: string) => dropChip(text, chipSpans(text, refs).find((c) => c.ref === ref)!)
  const two = 'Ⓗ 网页选区 2 some instruction'
  expect(drop(`${two}\nⒽ 网页选区 3 `, 'Ⓗ 网页选区 3')).toEqual({ text: two, cursor: two.length })
  expect(drop(`${two}\nⒽ 网页选区 3\nmore`, 'Ⓗ 网页选区 3')).toEqual({ text: `${two}\nmore`, cursor: two.length })
  expect(drop('Ⓗ 网页选区 2 \nⒽ 网页选区 3 next', 'Ⓗ 网页选区 2')).toEqual({ text: 'Ⓗ 网页选区 3 next', cursor: 0 })
  expect(drop('Ⓗ 网页选区 2 ', 'Ⓗ 网页选区 2')).toEqual({ text: '', cursor: 0 })
  // with an instruction after it, the line stays and keeps the instruction
  expect(drop(`x\nⒽ 网页选区 3 fix it`, 'Ⓗ 网页选区 3')).toEqual({ text: 'x\nfix it', cursor: 2 })
  expect(drop('改 Ⓗ 网页选区 3 这里', 'Ⓗ 网页选区 3')).toEqual({ text: '改 这里', cursor: 2 })
  // a draft with CRLF line breaks loses the whole break, not half of it
  expect(drop('first line\r\nⒽ 网页选区 2 ', 'Ⓗ 网页选区 2')).toEqual({ text: 'first line', cursor: 10 })
  expect(drop('Ⓗ 网页选区 2 \r\nⒽ 网页选区 3 next', 'Ⓗ 网页选区 2')).toEqual({ text: 'Ⓗ 网页选区 3 next', cursor: 0 })
  expect(drop('line1\r\nⒽ 网页选区 2\r\nline3', 'Ⓗ 网页选区 2')).toEqual({ text: 'line1\r\nline3', cursor: 5 })
})

test('a second quote lands on a new line with its chip painted and the cursor after it', async ($, on) => {
  const clock = mock.clock(on)
  const quotes = [
    { id: 1, source: 'a.html', text: 'one', prompt: 'some instruction', lines: '1', mode: 'insert' },
    { id: 2, source: 'a.html', text: 'two', prompt: '', lines: '2', mode: 'insert' },
  ]
  let waiting = [quotes[0]]
  let box = ''
  let cursor = 0
  const fills: { text: string; cursor?: number; decorations?: readonly { start: number; end: number }[] }[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting }
    if (pathname === '/api/state') result = { root: '/', current: '/a.html', currentRel: 'a.html' }
    if (pathname === '/api/quotes/ack') waiting = []
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: box, cursor } }))
  on('prompt.fill', (_, e) => {
    box = e.text
    cursor = e.cursor ?? box.length
    fills.push(e)
    return { isFilled: true }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(box).toBe('Ⓗ Selection 1 some instruction')
  box += ' '
  cursor = box.length
  waiting = [quotes[1]]
  await clock.advance(600)
  expect(box).toBe('Ⓗ Selection 1 some instruction\nⒽ Selection 2 ')
  const last = fills.at(-1)!
  expect(last.cursor).toBe(box.length)
  expect(last.decorations).toEqual(chipRuns(box, [1, 2]))
  expect(chipSpans(box, [1, 2]).map((c) => box.slice(c.start, c.end))).toEqual(['Ⓗ Selection 1', 'Ⓗ Selection 2'])
})

test('an inserted quote shows a reference and is attached when that prompt is sent', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 7, source: 'README.zh-CN.html', heading: '## 解决什么问题', text: '## 解决什么问题', prompt: '字体不要用仿宋', lines: '13', mode: 'insert' }
  let waiting = true
  let box = ''
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    // the editor is set to Chinese
    if (pathname === '/api/state') result = { root: '/', current: '/README.zh-CN.html', currentRel: 'README.zh-CN.html', lang: 'zh' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_, e) => {
    box = e.text
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(box).toBe('Ⓗ 网页选区 1 字体不要用仿宋')
  expect(waiting).toBe(false)

  await $.prompt.submit({ text: box, wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([
    '<selection_quote source="README.zh-CN.html" heading="## 解决什么问题" lines="13" ref="Ⓗ 网页选区 1">\n## 解决什么问题\n</selection_quote>',
  ])

  // Sent once: the same reference typed again brings nothing along.
  await $.prompt.submit({ text: box, wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[1]).toEqual([])
})

test('a reference deleted from the prompt leaves its quote out', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 8, source: 'a.html', text: 'passage', prompt: '', lines: '2', mode: 'insert' }
  let waiting = true
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/a.html', currentRel: 'a.html' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: '', cursor: 0 } }))
  on('prompt.fill', () => ({ isFilled: true }))
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  await $.prompt.submit({ text: 'never mind', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([])
})

test('a direct send carries the whole quote and stages nothing', async ($, on) => {
  const clock = mock.clock(on)
  const quote = { id: 9, source: 'b.html', text: 'passage', prompt: 'Fix it', lines: '4', mode: 'send' }
  let waiting = true
  const sent: { text: string; context: readonly string[] }[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ({ value: { stdout: 'test-session', stderr: '', exitCode: 0, isStdoutTruncated: false, isStderrTruncated: false } }))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting ? [quote] : [] }
    if (pathname === '/api/state') result = { root: '/', current: '/b.html', currentRel: 'b.html' }
    if (pathname === '/api/quotes/ack') waiting = false
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.submit', (_, e) => {
    sent.push({ text: e.text, context: e.context ?? [] })
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  expect(waiting).toBe(false)
  expect(sent[0]?.text).toBe('<selection_quote source="b.html" lines="4">\npassage\n</selection_quote>\nFix it')
})

test('an expired staged quote is not attached', async ($, on) => {
  const clock = mock.clock(on)
  const old = [{ ref: 'Ⓗ 网页选区', quote: 'stale passage', at: Date.now() - 25 * 3600 * 1000 }]
  on('state.get', () => ({ value: { version: 1, value: { shape: 'staged-2', value: old } } }))
  let context: readonly string[] = ['unset']
  on('prompt.submit', (_, e) => {
    context = e.context ?? []
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({ text: 'Ⓗ 网页选区 inspect', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(context).toEqual([])
})


const band = (surface: 'desktop' | 'terminal') =>
  ({
    plugin: 'righthtml',
    surface,
    component: 'AbovePrompt',
    requestId: 'band',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 12,
      bodyColumns: 80,
      scroll: { offset: 0, bodyRows: 12, totalRows: 0 },
      view: {},
    },
  }) as const

test('the band above the prompt shows each chip with its file, passage and a locate button', async ($, on) => {
  const chip = { ref: 'Ⓗ 网页选区', quote: 'q', at: Date.now(), source: 'docs/1112-方案.html', lines: '12-14', text: '罗列直播间\n第二行' }
  const posted: Record<string, unknown>[] = []
  let box = 'Ⓗ 网页选区 这里应该这样改'
  // session state as a store: seeded with one staged quote, then holding what is written
  const held = new Map<string, { version: number; value: unknown }>([
    ['staged', { version: 1, value: { shape: 'staged-2', value: [chip] } }],
  ])
  on('state.get', (_, e, next) => {
    const value = held.get(e.key)
    return value ? { value } : next(e)
  })
  on('state.set', (_, e) => {
    const version = (held.get(e.key)?.version ?? 0) + 1
    held.set(e.key, { version, value: e.value })
    return { value: { isSet: true, version } }
  })
  on('process.hookEnv', () => ({ value: {} }))
  on('process.run', () => ran('test-token'))
  on('http.fetch', (_, e) => {
    if (new URL(e.url).pathname === '/api/locate') posted.push(JSON.parse(typeof e.init?.body === 'string' ? e.init.body : '{}') as Record<string, unknown>)
    return { value: { status: 200, ok: true, headers: {}, text: '{"ok":true}' } }
  })
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_, e) => {
    box = e.text
    return { isFilled: true }
  })

  for (const surface of ['desktop', 'terminal'] as const) {
    const row = await $.ui.mount(band(surface))
    // the band shows the mark and the number only
    expect(await row.find({ type: 'Text', text: ' Ⓗ 1 ' })).toBeTruthy()
    expect(await row.find({ type: 'Text', text: ' Ⓗ 网页选区 ' })).toBeFalsy()
    await row.press({ key: 'locate-Ⓗ 网页选区' })
    expect(posted.at(-1)).toEqual({ path: 'docs/1112-方案.html', text: '罗列直播间\n第二行', lines: '12-14' })
    await row.unmount()
  }

  // ✕ drops the quote and takes its chip out of the box
  const row = await $.ui.mount(band('desktop'))
  await row.press({ key: 'drop-Ⓗ 网页选区' })
  expect(box).toBe('这里应该这样改')
  await row.unmount()
})

test('no staged quote, no band row', async ($) => {
  const row = await $.ui.mount(band('desktop'))
  expect(await row.find({ type: 'Text' })).toBe(undefined)
  await row.unmount()
})

// Session state of one session, keyed by plugin and key, as the host holds it.
function sessionState(on: On, seed: Record<string, { shape: string; value: unknown }>) {
  const held = new Map<string, { version: number; value: unknown }>(Object.entries(seed).map(([k, v]) => [k, { version: 1, value: v }]))
  on('state.get', (_, e, next) => {
    const value = held.get(`${e.plugin}/${e.key}`)
    return value ? { value } : next(e)
  })
  on('state.set', (_, e) => {
    const name = `${e.plugin}/${e.key}`
    const version = (held.get(name)?.version ?? 0) + 1
    held.set(name, { version, value: e.value })
    return { value: { isSet: true, version } }
  })
  return held
}

test('chips staged under the earlier plugin names are carried over once and attached when sent', async ($, on) => {
  const clock = mock.clock(on)
  const now = Date.now()
  const old = { ref: 'Ⓗ 网页选区 2', quote: '<selection_quote source="a.html" ref="Ⓗ 网页选区 2">\nold passage\n</selection_quote>', at: now - 1000, source: 'a.html', text: 'old passage' }
  const older = { ref: 'Ⓗ 网页选区 3', quote: '<selection_quote ref="Ⓗ 网页选区 3">\noldest\n</selection_quote>', at: now - 2000 }
  const expired = { ref: 'Ⓗ 网页选区 4', quote: 'gone', at: now - 25 * 3600 * 1000 }
  const held = sessionState(on, {
    'markitright/staged': { shape: 'staged-2', value: [old, expired] },
    'edit-in-claude/staged': { shape: 'staged-1', value: [older] },
  })
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  on('process.hookEnv', () => ({ value: { HOME: '/mock-home' } }))
  on('process.run', () => ran('test-token'))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: [] }
    if (pathname === '/api/state') result = { root: '/', current: null, currentRel: null }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  await $.prompt.submit({ text: 'Ⓗ 网页选区 2 and Ⓗ 网页选区 3 and Ⓗ 网页选区 4', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([older.quote, old.quote])

  // a second start (a reload) does not bring the sent chips back
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.settle()
  await $.prompt.submit({ text: 'Ⓗ 网页选区 2', wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[1]).toEqual([])
  expect((held.get('righthtml/carried')?.value as { value: unknown }).value).toBe(true)
})

test('a draft kept across the upgrade sends its old chip even before the new plugin has started', async ($, on) => {
  const passage = '<selection_quote source="notes.html" ref="Ⓗ 网页选区">\nquoted passage\n</selection_quote>'
  sessionState(on, { 'markitright/staged': { shape: 'staged-2', value: [{ ref: 'Ⓗ 网页选区', quote: passage, at: Date.now() }] } })
  const sent: (readonly string[])[] = []
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.prompt.submit({ text: 'Ⓗ 网页选区 inspect this', wait: false, origin: { kind: 'composer' } })
  expect(sent).toEqual([[passage]])
})

test('a draft holding both labels submits, paints, numbers and removes every chip, whatever the language', async ($, on) => {
  const clock = mock.clock(on)
  const now = Date.now()
  const zhChip = { ref: 'Ⓗ 网页选区', quote: '<selection_quote source="a.html" ref="Ⓗ 网页选区">\nfirst\n</selection_quote>', at: now - 2000, source: 'a.html', lines: '3', text: 'first' }
  const enChip = { ref: 'Ⓗ Selection 2', quote: '<selection_quote source="b.html" ref="Ⓗ Selection 2">\nsecond\n</selection_quote>', at: now - 1000, source: 'b.html', lines: '4-5', text: 'second' }
  sessionState(on, { 'righthtml/staged': { shape: 'staged-2', value: [zhChip, enChip] } })
  let box = 'Ⓗ 网页选区 tighten\nⒽ Selection 2 and this'
  const waiting = [{ id: 3, source: 'c.html', text: 'third', prompt: 'too', lines: '9', mode: 'insert' }]
  const sent: (readonly string[])[] = []
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  mock.env(on, { HOME: '/mock-home', LANG: 'en_US.UTF-8' })
  on('process.hookEnv', () => ({ value: {} }))
  on('process.run', () => ran('test-token'))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: waiting }
    if (pathname === '/api/state') result = { root: '/', current: null, currentRel: null, lang: null }
    if (pathname === '/api/quotes/ack') waiting.length = 0
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: box, cursor: box.length } }))
  on('prompt.fill', (_, e) => {
    box = e.text
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await clock.advance(600)
  // the new chip is English and takes the next number free under either label
  expect(box).toBe('Ⓗ 网页选区 tighten\nⒽ Selection 2 and this\nⒽ Selection 3 too')
  const refs = ['Ⓗ 网页选区', 'Ⓗ Selection 2', 'Ⓗ Selection 3']
  expect(chipSpans(box, refs).map((c) => c.ref)).toEqual(refs)

  // the band shows all three, and the Chinese one can be removed from an English session
  const row = await $.ui.mount(band('desktop'))
  for (const n of [1, 2, 3]) expect(await row.find({ type: 'Text', text: ` Ⓗ ${n} ` })).toBeTruthy()
  expect(await row.find({ type: 'Button', text: '⌖ Locate' })).toBeTruthy()
  expect(await row.find({ type: 'Text', text: 'Lines 4-5' })).toBeTruthy()
  await row.press({ key: 'drop-Ⓗ 网页选区' })
  await row.unmount()
  expect(box).toBe('tighten\nⒽ Selection 2 and this\nⒽ Selection 3 too')

  await $.prompt.submit({ text: box, wait: false, origin: { kind: 'composer' } })
  await clock.settle()
  expect(sent[0]).toEqual([enChip.quote, '<selection_quote source="c.html" lines="9" ref="Ⓗ Selection 3">\nthird\n</selection_quote>'])
})

test('the band speaks Chinese when the editor is set to it', async ($, on) => {
  sessionState(on, {
    'righthtml/staged': { shape: 'staged-2', value: [{ ref: 'Ⓗ Selection', quote: 'q', at: Date.now(), source: 'a.html', lines: '7', text: 'x' }] },
    'righthtml/status': { shape: 'status-1', value: { up: true, root: '/', current: '', currentAbs: '', pending: 0, lang: 'zh' } },
  })
  on('process.hookEnv', () => ({ value: {} }))
  const row = await $.ui.mount(band('desktop'))
  expect(await row.find({ type: 'Button', text: '⌖ 定位' })).toBeTruthy()
  expect(await row.find({ type: 'Button', text: '✕ 移除' })).toBeTruthy()
  expect(await row.find({ type: 'Text', text: '第 7 行' })).toBeTruthy()
  await row.unmount()
})

// A session whose prompt box takes quotes from the editor: `add` makes one in the editor
// and lets a poll put it in the box, `drop` presses a chip's ✕ on the band, `send`
// submits the box and clears it, as the composer does.
function composer($: Engine, on: On, seed: Record<string, { shape: string; value: unknown }> = {}) {
  const clock = mock.clock(on)
  sessionState(on, seed)
  const io = { box: '', queue: [] as unknown[], sent: [] as (readonly string[])[], id: 100, lang: null as string | null }
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('tool.register', (_, e) => ({ value: { tool: e.name } }))
  mock.env(on, { HOME: '/mock-home', LANG: 'en_US.UTF-8' })
  on('process.hookEnv', () => ({ value: {} }))
  on('process.run', () => ran('test-token'))
  on('http.fetch', (_, e) => {
    const pathname = new URL(e.url).pathname
    let result: unknown = { ok: true }
    if (pathname === '/api/quotes') result = { quotes: io.queue }
    if (pathname === '/api/state') result = { root: '/', current: null, currentRel: null, lang: io.lang }
    if (pathname === '/api/quotes/ack') io.queue = []
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(result) } }
  })
  on('prompt.read', () => ({ value: { text: io.box, cursor: io.box.length } }))
  on('prompt.fill', (_, e) => {
    io.box = e.text
    return { isFilled: true }
  })
  on('prompt.submit', (_, e) => {
    io.sent.push(e.context ?? [])
    return { text: e.text, context: e.context }
  })
  return {
    io,
    start: async () => {
      await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
      await clock.settle()
    },
    add: async (text: string) => {
      io.queue = [{ id: ++io.id, source: 'a.html', text, prompt: '', lines: '1', mode: 'insert' }]
      await clock.advance(600)
    },
    drop: async (ref: string) => {
      const row = await $.ui.mount(band('desktop'))
      await row.press({ key: `drop-${ref}` })
      await row.unmount()
    },
    send: async () => {
      await $.prompt.submit({ text: io.box, wait: false, origin: { kind: 'composer' } })
      await clock.settle()
      io.box = ''
      return io.sent.at(-1)
    },
  }
}
const attached = (ref: string, text: string) => `<selection_quote source="a.html" lines="1" ref="${ref}">\n${text}\n</selection_quote>`

test('a chip removed with its ✕ gives its number back, and the reused number sends the new passage', async ($, on) => {
  const c = composer($, on)
  await c.start()
  await c.add('passage A')
  expect(c.io.box).toBe('Ⓗ Selection 1 ')
  await c.drop('Ⓗ Selection 1')
  expect(c.io.box).toBe('')
  await c.add('passage B')
  expect(c.io.box).toBe('Ⓗ Selection 1 ')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 1', 'passage B')])
})

test('removing the middle of three chips and adding one takes the middle number; the others keep their passages', async ($, on) => {
  const c = composer($, on)
  await c.start()
  for (const text of ['one', 'two', 'three']) await c.add(text)
  expect(c.io.box).toBe('Ⓗ Selection 1\nⒽ Selection 2\nⒽ Selection 3 ')
  await c.drop('Ⓗ Selection 2')
  await c.add('new two')
  expect(c.io.box).toBe('Ⓗ Selection 1\nⒽ Selection 3\nⒽ Selection 2 ')
  // a fourth takes 4: 1, 2 and 3 are all in the box
  await c.add('four')
  expect(c.io.box.endsWith('\nⒽ Selection 4 ')).toBe(true)
  expect(await c.send()).toEqual([
    attached('Ⓗ Selection 1', 'one'),
    attached('Ⓗ Selection 3', 'three'),
    attached('Ⓗ Selection 2', 'new two'),
    attached('Ⓗ Selection 4', 'four'),
  ])
})

test('a chip deleted by hand from the box gives its number back, and its old passage is not sent', async ($, on) => {
  const c = composer($, on)
  await c.start()
  await c.add('passage A')
  await c.add('passage B')
  expect(c.io.box).toBe('Ⓗ Selection 1\nⒽ Selection 2 ')
  // the person selects the first line and deletes it
  c.io.box = 'Ⓗ Selection 2 '
  await c.add('passage C')
  expect(c.io.box).toBe('Ⓗ Selection 2\nⒽ Selection 1 ')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 2', 'passage B'), attached('Ⓗ Selection 1', 'passage C')])
})

test('a number in use under either label is taken, and one freed under the other label is reused', async ($, on) => {
  const zh = { ref: 'Ⓗ 网页选区', quote: attached('Ⓗ 网页选区', 'from 0.2'), at: Date.now() - 1000, source: 'a.html', lines: '1', text: 'from 0.2' }
  const c = composer($, on, { 'righthtml/staged': { shape: 'staged-2', value: [zh] } })
  await c.start()
  c.io.box = 'Ⓗ 网页选区 '
  await c.add('english one')
  expect(c.io.box).toBe('Ⓗ 网页选区\nⒽ Selection 2 ')
  await c.drop('Ⓗ 网页选区')
  await c.add('english two')
  expect(c.io.box).toBe('Ⓗ Selection 2\nⒽ Selection 1 ')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 2', 'english one'), attached('Ⓗ Selection 1', 'english two')])
})

test('after a prompt is sent and the box is empty, numbering starts again from the first chip', async ($, on) => {
  const c = composer($, on)
  await c.start()
  await c.add('first')
  await c.add('second')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 1', 'first'), attached('Ⓗ Selection 2', 'second')])
  await c.add('third')
  expect(c.io.box).toBe('Ⓗ Selection 1 ')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 1', 'third')])
})

// ---- A chip is its number (v16) ----
const zhAttached = (ref: string, text: string) => attached(ref, text)
const legacy = (ref: string, text: string, at = Date.now() - 1000) => ({ ref, quote: attached(ref, text), at, source: 'a.html', lines: '1', text })

for (const retyped of ['Ⓗ Selection 1', 'Ⓗ Selection']) {
  test(`a reused number replaces the quote staged under it, whatever the language (${retyped} typed back)`, async ($, on) => {
    const c = composer($, on)
    await c.start()
    await c.add('old English passage')
    expect(c.io.box).toBe('Ⓗ Selection 1 ')
    // the label deleted by hand, the editor switched to Chinese, a new first chip
    c.io.box = ''
    c.io.lang = 'zh'
    await c.add('new Chinese passage')
    expect(c.io.box).toBe('Ⓗ 网页选区 1 ')
    // the old English label typed back by hand: still chip 1, the new quote
    c.io.box += `\n${retyped}`
    expect(await c.send()).toEqual([zhAttached('Ⓗ 网页选区 1', 'new Chinese passage')])
  })
}

test('removing chip 1 standing after chip 2 leaves chip 2 and its quote whole', async ($, on) => {
  const c = composer($, on)
  await c.start()
  await c.add('deleted first')
  await c.add('keep second')
  c.io.box = 'Ⓗ Selection 2 '
  await c.add('replacement first')
  expect(c.io.box).toBe('Ⓗ Selection 2\nⒽ Selection 1 ')
  await c.drop('Ⓗ Selection 1')
  expect(c.io.box).toBe('Ⓗ Selection 2')
  expect(await c.send()).toEqual([attached('Ⓗ Selection 2', 'keep second')])
})

for (const [box, after] of [
    ['Ⓗ Selection 2 two\nⒽ Selection one', 'Ⓗ Selection 2 two\none'],
    ['Ⓗ Selection one\nⒽ Selection 2 two', 'one\nⒽ Selection 2 two'],
    ['Ⓗ 网页选区 2 二 Ⓗ 网页选区 一', 'Ⓗ 网页选区 2 二 一'],
] as const) {
  test(`removing a bare chip 1 of an earlier build takes that chip alone: ${JSON.stringify(box)}`, async ($, on) => {
    const first = box.includes('网页') ? 'Ⓗ 网页选区' : 'Ⓗ Selection'
    const c = composer($, on, { 'righthtml/staged': { shape: 'staged-2', value: [legacy(first, 'one'), legacy(`${first} 2`, 'two')] } })
    await c.start()
    c.io.box = box
    await c.drop(first)
    expect(c.io.box).toBe(after)
    expect(await c.send()).toEqual([attached(`${first} 2`, 'two')])
  })
}

for (const label of ['Ⓗ Selection', 'Ⓗ 网页选区']) {
  test(`a chip number with no live quote attaches nothing, never another chip's quote (${label})`, async ($, on) => {
    const ttl = 24 * 3600 * 1000
    const c = composer($, on, { 'righthtml/staged': { shape: 'staged-2', value: [
      legacy(`${label} 1`, 'first'),
      legacy(`${label} 3`, 'expired third', Date.now() - ttl - 60_000),
    ] } })
    await c.start()
    for (const text of [`${label} 2`, `${label} 3`, `${label}XYZ`, `${label}9`, `${label} 1a`, `${label} 12`, `${label} 0`]) {
      c.io.box = text
      expect(await c.send()).toEqual([])
    }
    // and the real chip 1 still brings its own
    c.io.box = `${label} 1 改`
    expect(await c.send()).toEqual([attached(`${label} 1`, 'first')])
  })
}

test('both spellings of a number are one chip: it is sent once, named as the draft spells it', async ($, on) => {
  const c = composer($, on, { 'righthtml/staged': { shape: 'staged-2', value: [legacy('Ⓗ Selection 1', 'one'), legacy('Ⓗ 网页选区 2', 'two')] } })
  await c.start()
  c.io.box = 'Ⓗ 网页选区 1 and Ⓗ Selection 2 and Ⓗ Selection 1 again'
  expect(await c.send()).toEqual([attached('Ⓗ 网页选区 1', 'one'), attached('Ⓗ Selection 2', 'two')])
})

test('entries an earlier build staged under its label are read by number, the later of two winning', async ($, on) => {
  const c = composer($, on, { 'righthtml/staged': { shape: 'staged-2', value: [
    legacy('Ⓗ Selection', 'older English first', Date.now() - 5000),
    legacy('Ⓗ 网页选区', 'newer Chinese first', Date.now() - 1000),
    legacy('Ⓗ Selection 2', 'second', Date.now() - 3000),
  ] } })
  await c.start()
  // the box numbers past both, and the band shows one chip a number
  c.io.box = 'Ⓗ Selection 1 x\nⒽ Selection 2 '
  await c.add('third')
  expect(c.io.box).toBe('Ⓗ Selection 1 x\nⒽ Selection 2\nⒽ Selection 3 ')
  const row = await $.ui.mount(band('desktop'))
  expect(await row.find({ type: 'Text', text: ' Ⓗ 1 ' })).toBeTruthy()
  await row.unmount()
  expect(await c.send()).toEqual([attached('Ⓗ Selection 2', 'second'), attached('Ⓗ Selection 1', 'newer Chinese first'), attached('Ⓗ Selection 3', 'third')])
})

test('the slash commands are described in the editor\'s language from the start, and follow a switch', async ($, on) => {
  const { start, clock, bridge } = desktopMocks(on, { lang: 'zh', env: { LANG: 'en_US.UTF-8' }, commands: true })
  const registered: string[] = []
  on('command.register', (_, e) => {
    registered.push(`${e.name}: ${e.description}`)
    return { value: { command: e.name } }
  })
  await start($)
  expect(registered).toEqual([`html: ${STRINGS.zh.mdCommand}`, `html-locate: ${STRINGS.zh.locateCommand}`])
  await clock.advance(600)
  expect(registered).toHaveLength(2)
  bridge.lang = 'en'
  await clock.advance(600)
  expect(registered.slice(2)).toEqual([`html: ${STRINGS.en.mdCommand}`, `html-locate: ${STRINGS.en.locateCommand}`])
})

test('removing a chip never lets its neighbors run together into another chip', () => {
  const text = 'Ⓗ Selection 1Ⓗ Selection 2 0'
  const two = chipTokens(text).find((token) => token.n === 2)!
  const out = dropChip(text, two)
  expect(chipTokens(out.text).map((token) => token.n)).toEqual([1])
})
