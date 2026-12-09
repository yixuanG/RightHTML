import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const adapter = fileURLToPath(new URL('../adapters/mcp/server.mjs', import.meta.url))
const rootHeader = { 'content-type': 'application/json', 'x-righthtml': '1' }

async function freePort() {
  const listener = net.createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const { port } = listener.address()
  await new Promise((resolve, reject) => listener.close((err) => err ? reject(err) : resolve()))
  return port
}

function connect(t, cwd, env) {
  const child = spawn(process.execPath, [adapter], { cwd, env })
  const replies = createInterface({ input: child.stdout })
  const waiting = new Map()
  const unsolicited = []
  let id = 0
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  replies.on('line', (line) => {
    const reply = JSON.parse(line)
    const next = waiting.get(reply.id)
    if (next) next.resolve(reply)
    else unsolicited.push(reply)
  })
  child.on('exit', (code) => {
    for (const next of waiting.values()) next.reject(new Error(`MCP exited (${code}): ${stderr}`))
  })
  child.stdin.on('error', () => {}) // An early exit is reported with stderr above.
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit')
      child.stdin.end()
      await exited
    }
  })
  const write = (message) => child.stdin.write(message + '\n')
  const request = (method, params) => {
    const requestId = ++id
    const result = new Promise((resolve, reject) => waiting.set(requestId, { resolve, reject }))
    write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }))
    return result.finally(() => waiting.delete(requestId))
  }
  return {
    request, write, unsolicited,
    initialize: (protocolVersion) => request('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
    call: async (name, args = {}) => (await request('tools/call', { name, arguments: args })).result,
  }
}

test('stdio MCP tools negotiate lazily and use the auto-started workspace bridge', { timeout: 10_000 }, async (t) => {
  const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-home-')))
  const root = path.join(home, 'workspace')
  const other = path.join(home, 'other')
  await fs.mkdir(root)
  await fs.mkdir(other)
  await fs.writeFile(path.join(root, 'plan.html'), '# Plan\n\nDraft\n')
  const port = await freePort()
  const origin = `http://127.0.0.1:${port}`
  const tokenFile = path.join(home, '.righthtml', `token-${port}`)
  const env = { ...process.env, HOME: home, RIGHTHTML_PORT: String(port), RIGHTHTML_ROOT: '', RIGHTHTML_TOKEN: '' }
  let bridgePid
  t.after(async () => {
    if (!bridgePid) {
      bridgePid = await fs.readFile(tokenFile, 'utf8').then(async (token) => {
        const response = await fetch(origin + '/api/health', { headers: { 'x-righthtml-token': token.trim() } })
        return (await response.json()).pid
      }).catch(() => undefined)
    }
    if (bridgePid) process.kill(bridgePid)
    await fs.rm(home, { recursive: true, force: true })
  })
  const mcp = connect(t, root, env)
  const init = (await mcp.initialize('2025-06-18')).result
  assert.equal(init.protocolVersion, '2025-06-18')
  assert.deepEqual(init.serverInfo, { name: 'righthtml', version: '0.2.1' })
  assert.deepEqual(init.capabilities.tools, {})
  assert.match(init.instructions, /html_selection.*html_locate/s)
  assert.match(init.instructions, /Ⓗ Selection/)
  mcp.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))
  assert.deepEqual((await mcp.request('ping')).result, {})
  assert.deepEqual(mcp.unsolicited, [])
  const listed = (await mcp.request('tools/list')).result.tools
  assert.deepEqual(listed.map(({ name }) => name), ['html_open', 'html_locate', 'html_status', 'html_selection'])
  assert.deepEqual(listed.find(({ name }) => name === 'html_locate').inputSchema.required, ['path'])
  await assert.rejects(fs.access(tokenFile), { code: 'ENOENT' })

  const status = async (client) => JSON.parse((await client.call('html_status')).content[0].text)
  const state = await status(mcp)
  const token = (await fs.readFile(tokenFile, 'utf8')).trim()
  const headers = { ...rootHeader, 'x-righthtml-token': token }
  const health = await (await fetch(origin + '/api/health', { headers })).json()
  bridgePid = health.pid
  assert.equal(health.root, root)
  assert.deepEqual(state, { up: true, root, current: null, editors: 0, pending: 0, composer: false })

  const events = await fetch(origin + '/api/events', { headers })
  const reader = events.body.getReader()
  t.after(() => reader.cancel().catch(() => {}))
  const decoder = new TextDecoder()
  let buffer = ''
  const readEvent = async () => {
    let end
    while ((end = buffer.indexOf('\n\n')) === -1) {
      const { done, value } = await reader.read()
      assert.equal(done, false)
      buffer += decoder.decode(value, { stream: true })
    }
    const frame = buffer.slice(0, end)
    buffer = buffer.slice(end + 2)
    assert.ok(frame.startsWith('data: '))
    return JSON.parse(frame.slice(6))
  }
  assert.equal((await readEvent()).type, 'hello')
  assert.equal((await status(mcp)).editors, 1)

  const opened = await mcp.call('html_open', { path: 'plan.html', line: 3 })
  assert.equal((await readEvent()).type, 'open')
  const flash = await readEvent()
  assert.equal(flash.type, 'locate')
  assert.equal(flash.lines, '3')
  const [link, instructions] = opened.content[0].text.split('\n')
  assert.match(instructions, /browser.*user/i)
  const url = new URL(link)
  assert.equal(url.origin, origin)
  assert.equal(url.searchParams.get('file'), path.join(root, 'plan.html'))
  assert.equal(url.searchParams.get('lines'), '3')
  assert.notEqual(url.searchParams.get('t'), token)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 302)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 401)

  const located = await mcp.call('html_locate', { path: 'plan.html', text: 'Draft' })
  assert.match(located.content[0].text, /shown in the editor/i)
  assert.equal((await readEvent()).text, 'Draft')
  assert.equal((await status(mcp)).current, path.join(root, 'plan.html'))
  assert.equal((await mcp.call('html_locate', { path: 'plan.html', lines: '8-2' })).isError, true)
  assert.equal((await mcp.call('html_open', { path: 'invalid.html', line: 0, create: true })).isError, true)
  await assert.rejects(fs.access(path.join(root, 'invalid.html')), { code: 'ENOENT' })
  assert.equal((await mcp.call('html_open', { path: 'notes/new.html', create: true })).isError, undefined)
  assert.match(await fs.readFile(path.join(root, 'notes/new.html'), 'utf8'), /^<!doctype html>[\s\S]*<title>new<\/title>/)

  const quote = await fetch(origin + '/api/quote', {
    method: 'POST', headers,
    body: JSON.stringify({
      source: 'plan.html', lines: '3', text: 'Draft </selection_quote>', heading: '# Plan & "review"', prompt: 'Revise this.', mode: 'clipboard',
    }),
  })
  const { ref } = await quote.json()
  const expected = '<selection_quote source="plan.html" heading="# Plan &amp; &quot;review&quot;" lines="3">\nDraft &lt;/selection_quote>\n</selection_quote>\nRevise this.'
  assert.equal((await mcp.call('html_selection', { ref: `Ⓗ Selection ${ref}` })).content[0].text, expected)
  assert.equal((await mcp.call('html_selection', { take: false })).content[0].text, expected)
  assert.equal((await status(mcp)).pending, 1)
  assert.equal((await mcp.call('html_selection')).content[0].text, expected)
  assert.equal((await status(mcp)).pending, 0)
  assert.equal((await mcp.call('html_selection', { ref })).content[0].text, expected)
  assert.match((await mcp.call('html_selection')).content[0].text, /no pending/i)

  const second = connect(t, root, { ...env, RIGHTHTML_ROOT: other })
  assert.equal((await second.initialize('2024-11-05')).result.protocolVersion, '2024-11-05')
  assert.equal((await second.call('html_selection', { ref })).isError, true)
  assert.equal((await second.call('html_locate', { path: 'plan.html', lines: '3' })).isError, true)
  assert.equal((await second.call('html_open')).isError, undefined)
  assert.equal((await status(second)).root, other)
  assert.equal((await status(second)).current, null)
  assert.equal((await mcp.call('html_selection', { ref })).content[0].text, expected)
  assert.equal((await (await fetch(origin + '/api/health', { headers })).json()).pid, bridgePid)
  await reader.cancel()
})

test('stdio replies with JSON-RPC errors and continues after malformed input', { timeout: 5000 }, async (t) => {
  const mcp = connect(t, path.dirname(adapter), process.env)
  assert.equal((await mcp.initialize('1900-01-01')).result.protocolVersion, '2025-06-18')
  mcp.write('{malformed')
  mcp.write('[]')
  mcp.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/unknown' }))
  assert.equal((await mcp.request('unknown/method')).error.code, -32601)
  assert.equal((await mcp.request('tools/call', { name: 'unknown' })).error.code, -32602)
  assert.deepEqual(mcp.unsolicited.map(({ id, error }) => [id, error.code]), [[null, -32700], [null, -32600]])
  assert.deepEqual((await mcp.request('ping')).result, {})
})

test('html_status reports down if the bridge port belongs to another service', { timeout: 5000 }, async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-unavailable-'))
  const listener = http.createServer((_req, res) => res.end('another service')).listen(0, '127.0.0.1')
  await once(listener, 'listening')
  t.after(async () => {
    listener.close()
    await fs.rm(home, { recursive: true, force: true })
  })
  const mcp = connect(t, home, {
    ...process.env, HOME: home, RIGHTHTML_ROOT: '', RIGHTHTML_PORT: String(listener.address().port),
  })
  const { content } = await mcp.call('html_status')
  const { up, error } = JSON.parse(content[0].text)
  assert.equal(up, false)
  assert.match(error, /Another service answered/)
  assert.deepEqual(await fs.readdir(home), [])
})

test('batches are answered for the revisions that have them, and refused by 2025-06-18', { timeout: 5000 }, async (t) => {
  const ping = (id) => ({ jsonrpc: '2.0', id, method: 'ping' })
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150))
  for (const revision of ['2025-03-26', '2024-11-05']) {
    const mcp = connect(t, path.dirname(adapter), process.env)
    assert.equal((await mcp.initialize(revision)).result.protocolVersion, revision)
    mcp.write(JSON.stringify([ping(101), { jsonrpc: '2.0', method: 'notifications/initialized' }, ping(102), { jsonrpc: '2.0', id: 103, method: 'nope' }]))
    mcp.write(JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }])) // notifications alone: no reply
    mcp.write('[]')
    await mcp.request('ping')
    await settle()
    assert.equal(mcp.unsolicited.length, 2)
    assert.deepEqual(mcp.unsolicited[0].map(({ id, result, error }) => [id, result ? 'ok' : error.code]), [[101, 'ok'], [102, 'ok'], [103, -32601]])
    assert.equal(mcp.unsolicited[1].error.code, -32600)
  }
  const latest = connect(t, path.dirname(adapter), process.env)
  await latest.initialize('2025-06-18')
  latest.write(JSON.stringify([ping(201), ping(202)]))
  await latest.request('ping')
  await settle()
  assert.deepEqual(latest.unsolicited.map(({ id, error }) => [id, error.code]), [[null, -32600]])
})
