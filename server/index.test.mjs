import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PORT = 4600 + Math.floor(Math.random() * 300)
const B = `http://127.0.0.1:${PORT}`
const TOKEN = 'test-token-' + Math.random().toString(36).slice(2)
const T = { 'x-righthtml-token': TOKEN }
const H = { 'content-type': 'application/json', 'x-righthtml': '1', ...T }
let dir, child

const j = async (p, init = {}) => {
  const r = await fetch(B + p, { ...init, headers: { ...T, ...(init.headers || {}) } })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const put = (body) => j('/api/file', { method: 'PUT', headers: H, body: JSON.stringify(body) })
const post = (p, body, headers = H) => j(p, { method: 'POST', headers, body: JSON.stringify(body) })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// fetch() can drop a custom Host header, so use node:http for raw requests.
const getStatus = (pathname, headers) => new Promise((resolve, reject) => {
  const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, headers }, (res) => {
    res.resume()
    resolve(res.statusCode)
  })
  req.on('error', reject)
})
const assertAssetHeaders = (res) => {
  assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; style-src 'unsafe-inline'; sandbox")
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
}

before(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-'))
  await fs.writeFile(path.join(dir, 'a.html'), '# Title\n\n* one\n* two\n')
  await fs.writeFile(path.join(dir, 'secret.txt'), 'plain text fixture\n')
  await fs.symlink('secret.txt', path.join(dir, 'a-link.html'))
  await fs.symlink('secret.txt', path.join(dir, 'a-link.png'))
  // A stand-in for T3 Code's CLI: it records what it was asked to send.
  await fs.mkdir(path.join(dir, 't3bin'))
  await fs.writeFile(
    path.join(dir, 't3bin', 't3'),
    '#!/bin/sh\nd=$(dirname "$0")\nif [ "$3" = "gone" ]; then echo "thread not found" >&2; exit 1; fi\nprintf "%s\\n" "$@" > "$d/args"\ncat > "$d/stdin"\n',
    { mode: 0o755 },
  )
  child = spawn(process.execPath, [path.join(HERE, 'index.mjs')], {
    env: { ...process.env, RIGHTHTML_PORT: String(PORT), RIGHTHTML_ROOT: dir, RIGHTHTML_TOKEN: TOKEN, HOME: dir, T3CODE_CLI_PATH: path.join(dir, 't3bin', 't3') },
  })
  await new Promise((res, rej) => {
    child.stdout.on('data', (d) => String(d).includes('RIGHTHTML_READY') && res())
    child.on('exit', rej)
  })
})
after(async () => {
  child.kill()
  await fs.rm(dir, { recursive: true, force: true })
})

test('read returns content and hash', async () => {
  const r = await j('/api/file?path=a.html')
  assert.equal(r.status, 200)
  assert.equal(r.body.content, '# Title\n\n* one\n* two\n')
  assert.match(r.body.hash, /^[0-9a-f]{16}$/)
})

test('write with matching baseHash succeeds; stale baseHash after external edit -> 409', async () => {
  const { body: f } = await j('/api/file?path=a.html')
  const w = await put({ path: 'a.html', content: '# Title\n\nmine\n', baseHash: f.hash })
  assert.equal(w.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'a.html'), 'utf8'), '# Title\n\nmine\n')
  await fs.writeFile(path.join(dir, 'a.html'), '# Title\n\nexternal\n')
  const stale = await put({ path: 'a.html', content: '# Title\n\nmine again\n', baseHash: w.body.hash })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.diskContent, '# Title\n\nexternal\n')
  const forced = await put({ path: 'a.html', content: '# Title\n\nforced\n', baseHash: w.body.hash, force: true })
  assert.equal(forced.status, 200)
})

test('mutations without the bridge header or with a foreign Host are refused', async () => {
  const noHeader = await post('/api/quote', { text: 'x' }, { 'content-type': 'application/json' })
  assert.equal(noHeader.status, 403)
  assert.equal(await getStatus('/api/health', { host: 'evil.example' }), 403)
})

test('static requests with a foreign Host are refused', async () => {
  assert.equal(await getStatus('/', { host: 'evil.example' }), 403)
})

test('static paths outside dist are refused even for a sibling with the same prefix', async () => {
  assert.equal(await getStatus('/..%2Fdist-evil/placeholder.html'), 403)
})

test('non-markdown paths are refused', async () => {
  const r = await j('/api/file?path=' + encodeURIComponent('/etc/passwd'))
  assert.equal(r.status, 400)
})

test('GET refuses an HTML symlink to a text file and the text path itself', async () => {
  assert.equal((await j('/api/file?path=a-link.html')).status, 400)
  assert.equal((await j('/api/file?path=secret.txt')).status, 400)
})

test('PUT refuses an HTML symlink to a text file', async () => {
  const r = await put({ path: 'a-link.html', content: '# Updated\n' })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'a-link.html')), 'secret.txt')
  assert.equal(await fs.readFile(path.join(dir, 'secret.txt'), 'utf8'), 'plain text fixture\n')
})

test('PUT refuses a dangling symlink when resolving a new file path', async () => {
  await fs.symlink('absent.txt', path.join(dir, 'dangling.html'))
  const r = await put({ path: 'dangling.html', content: '# New\n' })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'dangling.html')), 'absent.txt')
})

test('PUT saves to the resolved HTML target and preserves the symlink', async () => {
  await fs.writeFile(path.join(dir, 'target.htm'), '# Original\n')
  await fs.symlink('target.htm', path.join(dir, 'edit-link.html'))
  const r = await put({ path: 'edit-link.html', content: '# Updated\n' })
  assert.equal(r.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'target.htm'), 'utf8'), '# Updated\n')
  assert.equal(await fs.readlink(path.join(dir, 'edit-link.html')), 'target.htm')
})

test('asset requests refuse a symlink with a non-image target', async () => {
  const res = await fetch(B + '/api/asset?base=a.html&src=a-link.png', { headers: T })
  await res.arrayBuffer()
  assert.equal(res.status, 400)
  assertAssetHeaders(res)
})

test('asset responses are sandboxed and SVGs are served inline', async () => {
  await fs.writeFile(path.join(dir, 'image.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/f2sAAAAASUVORK5CYII=', 'base64')
  await fs.writeFile(path.join(dir, 'image.png'), png)
  for (const [name, type, disposition] of [
    ['image.svg', 'image/svg+xml', 'inline'],
    ['image.png', 'image/png', null],
  ]) {
    const res = await fetch(B + '/api/asset?base=a.html&src=' + name, { headers: T })
    await res.arrayBuffer()
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('content-type'), type)
    assertAssetHeaders(res)
    assert.equal(res.headers.get('content-disposition'), disposition)
  }
})

test('editor state reports a recent composer poll and active SSE connections', async () => {
  assert.equal((await j('/api/state')).body.composer, false)
  await j('/api/quotes')
  assert.equal((await j('/api/state')).body.composer, false)
  const controller = new AbortController()
  try {
    const stream = await fetch(B + '/api/events', { headers: T, signal: controller.signal })
    assert.equal(stream.status, 200)
    await j('/api/quotes?mod=test')
    const { body } = await j('/api/state')
    assert.equal(body.composer, true)
    assert.equal(body.editors, 1)
  } finally {
    controller.abort()
  }
})

test('quote queue: enqueue, list, ack', async () => {
  const q = await post('/api/quote', { source: 'a.html', text: 'forced', prompt: '改成表格', lines: '3', heading: '# Title' })
  assert.equal(q.status, 200)
  const list = await j('/api/quotes')
  const mine = list.body.quotes.find((x) => x.id === q.body.id)
  assert.equal(mine.source, 'a.html')
  assert.equal(mine.prompt, '改成表格')
  assert.equal(mine.mode, 'insert')
  await post('/api/quotes/ack', { ids: [q.body.id] })
  const after = await j('/api/quotes')
  assert.equal(after.body.quotes.some((x) => x.id === q.body.id), false)
})

test('a quote for a T3 Code thread is sent to that thread and kept for lookup', async () => {
  const r = await post('/api/quote', { source: 'a.html', text: '<p>a ``` b</p>', prompt: '改成表格', lines: '3-5', selector: 'main > p', thread: 'mcp:abc-1', lang: 'zh' })
  assert.equal(r.status, 200)
  assert.equal(r.body.thread, 'mcp:abc-1')
  assert.equal(await fs.readFile(path.join(dir, 't3bin', 'args'), 'utf8'), 'thread\nsend\nmcp:abc-1\n-\n')
  assert.equal(
    await fs.readFile(path.join(dir, 't3bin', 'stdin'), 'utf8'),
    `Ⓗ 网页选区 ${r.body.ref} · \`main > p\`\n\`\`\`\`html\n<p>a \`\`\` b</p>\n\`\`\`\`\n\n改成表格`,
  )
  assert.equal((await j('/api/quotes')).body.quotes.length, 0)
  assert.equal((await j('/api/quote?' + new URLSearchParams({ ref: r.body.ref }))).body.quote.selector, 'main > p')
  assert.equal((await post('/api/quote', { source: 'a.html', text: 'x', thread: '-rf' })).status, 400)
  // sent already: no agent may take it as a pending selection, even when the send failed
  const pending = () => j('/api/quotes/pending?' + new URLSearchParams({ root: dir }))
  assert.equal((await pending()).body.quotes.some((q) => q.ref === r.body.ref), false)
  const gone = await post('/api/quote', { source: 'a.html', text: 'x', thread: 'gone' })
  assert.equal(gone.status, 502)
  assert.match(gone.body.error, /thread not found/)
  assert.equal((await pending()).body.quotes.length, 0)
  await post('/api/quotes/take', { root: dir })
})

test('clipboard quotes have distinct stable references and skip the composer queue', async () => {
  const select = (text) => post('/api/quote', { source: 'a.html', text, lines: '2-3', mode: 'clipboard' })
  const first = await select('first selection')
  const second = await select('replacement selection')
  assert.equal(first.status, 200)
  assert.equal(first.body.ref, '‹a.html:2-3›')
  assert.notEqual(first.body.ref, second.body.ref)
  assert.equal(first.body.queued, 0)
  assert.equal((await j('/api/quotes')).body.quotes.length, 0)
  const lookup = (ref) => '/api/quote?' + new URLSearchParams({ ref })
  assert.equal((await j(lookup(first.body.ref))).body.quote.text, 'first selection')
  assert.equal((await j(lookup(second.body.ref))).body.quote.text, 'replacement selection')
  assert.equal((await j(lookup('‹missing.html›'))).status, 404)
  assert.equal((await fetch(B + lookup(first.body.ref))).status, 401)
  assert.equal((await fetch(B + '/api/quotes/pending')).status, 401)
  assert.equal((await post('/api/quotes/take', {}, T)).status, 403)
  await post('/api/quotes/take', { root: dir })
})

test('taking MCP quotes leaves the composer queue intact and preserves lookup after either delivery', async () => {
  const create = (lines) => post('/api/quote', { source: 'a.html', text: 'deliver both ways', lines })
  const mcp = (await create('4')).body
  const composer = (await create('5')).body
  const pending = '/api/quotes/pending?' + new URLSearchParams({ root: dir })
  const peek = await j(pending)
  assert.equal(peek.status, 200)
  assert.deepEqual(peek.body.quotes.map((q) => q.id), [mcp.id, composer.id])
  await post('/api/quotes/ack', { ids: [composer.id] })
  const taken = await post('/api/quotes/take', { root: dir })
  assert.deepEqual(taken.body.quotes.map((q) => q.id), [mcp.id])
  assert.deepEqual((await j(pending)).body.quotes, [])
  assert.deepEqual((await j('/api/quotes')).body.quotes.map((q) => q.id), [mcp.id])
  for (const { ref } of [mcp, composer]) {
    assert.equal((await j('/api/quote?' + new URLSearchParams({ ref }))).body.quote.ref, ref)
  }
  await post('/api/quotes/ack', { ids: [mcp.id] })
})

test('selection lookup and take use the root where each quote was created', async () => {
  const one = await fs.mkdtemp(path.join(dir, 'workspace-one-'))
  const two = await fs.mkdtemp(path.join(dir, 'workspace-two-'))
  try {
    await post('/api/root', { root: one })
    const first = (await post('/api/quote', { source: 'a.html', text: 'root one' })).body
    await post('/api/root', { root: two })
    const second = (await post('/api/quote', { source: 'a.html', text: 'root two' })).body
    const legacy = await j('/api/quotes')
    assert.deepEqual(legacy.body.quotes.map((q) => q.root), [one, two])
    const ref = '/api/quote?' + new URLSearchParams({ ref: first.ref, root: two })
    assert.equal((await j(ref)).status, 404)
    assert.equal((await post('/api/quotes/take', { root: two })).body.quotes[0].ref, second.ref)
    assert.equal((await post('/api/quotes/take', { root: one })).body.quotes[0].ref, first.ref)
    await post('/api/quotes/ack', { ids: [first.id, second.id] })
  } finally {
    await post('/api/root', { root: dir })
  }
})

test('quote history retains the last 50 for 24 hours without evicting queued composer quotes', async (t) => {
  const store = await import('./store.mjs')
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  const composer = store.enqueueQuote({ source: 'history.html', mode: 'insert' })
  for (let n = 0; n < 50; n++) store.enqueueQuote({ source: `history-${n}.html`, mode: 'clipboard' })
  assert.equal(store.quoteByRef(composer.ref, store.getRoot()), undefined)
  assert.equal(store.pendingQuotes(store.getRoot()).length, 50)
  assert.deepEqual(store.state.quotes, [composer])
  clock.mock.mockImplementation(() => now + 24 * 60 * 60 * 1000)
  assert.deepEqual(store.pendingQuotes(store.getRoot()), [])
  assert.equal(store.quoteByRef('‹history-0.html›', store.getRoot()), undefined)
  assert.deepEqual(store.state.quotes, [composer])
  store.state.lastPollAt = Date.now() - 3000
  assert.equal(store.composerActive(), false)
})

test('a reference is never handed to a second passage, even after its quote left the history', async () => {
  const store = await import('./store.mjs')
  const first = store.enqueueQuote({ source: 'reuse.html', lines: '1', text: 'old', mode: 'clipboard' })
  for (let n = 0; n < 50; n++) store.enqueueQuote({ source: `reuse-${n}.html`, mode: 'clipboard' })
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  const again = store.enqueueQuote({ source: 'reuse.html', lines: '1', text: 'new', mode: 'clipboard' })
  assert.notEqual(again.ref, first.ref)
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  assert.equal(store.quoteByRef(again.ref, store.getRoot()).text, 'new')
})

test('only our latest write is an echo, and only until someone else writes', async () => {
  const store = await import('./store.mjs')
  store.rememberSelfWrite('/tmp/self.html', 'hash-a')
  store.rememberSelfWrite('/tmp/self.html', 'hash-b')
  assert.equal(store.isSelfWrite('/tmp/self.html', 'hash-b'), true)
  assert.equal(store.isSelfWrite('/tmp/self.html', 'hash-a'), false) // an older save put back is not ours
  store.forgetSelfWrites('/tmp/self.html') // what the watcher does on an outside change
  assert.equal(store.isSelfWrite('/tmp/self.html', 'hash-b'), false)
})

test('a reference stays retired after thousands of other labels', async () => {
  const store = await import('./store.mjs')
  const first = store.enqueueQuote({ source: 'repeat.html', text: 'old', mode: 'clipboard' })
  const seen = new Set([first.ref])
  for (let n = 0; n < 5200; n++) {
    const { ref } = store.enqueueQuote({ source: `label-${n}.html`, mode: 'clipboard' })
    assert.equal(seen.has(ref), false)
    seen.add(ref)
  }
  const again = store.enqueueQuote({ source: 'repeat.html', text: 'new', mode: 'clipboard' })
  assert.equal(seen.has(again.ref), false)
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  assert.equal(store.quoteByRef(again.ref, store.getRoot()).text, 'new')
})

test('an authenticated open link exchanges a single-use ticket for the editor cookie', async () => {
  assert.equal((await post('/api/open-link', {}, T)).status, 403)
  const ticket = await post('/api/open-link', {})
  assert.equal(ticket.status, 200)
  assert.notEqual(ticket.body.ticket, TOKEN)
  const url = B + '/?' + new URLSearchParams({ t: ticket.body.ticket, file: 'a.html', lines: '2' })
  assert.equal((await fetch(url, { method: 'HEAD', redirect: 'manual' })).status, 401)
  const first = await fetch(url, { redirect: 'manual' })
  assert.equal(first.status, 302)
  assert.equal(first.headers.get('location'), '/?file=a.html&lines=2')
  const cookie = first.headers.getSetCookie()[0].split(';')[0]
  assert.equal((await fetch(B + '/api/state', { headers: { cookie } })).status, 200)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 401)
  // the page that is already in may reload with its spent ticket still in the address
  const reload = await fetch(url, { redirect: 'manual', headers: { cookie } })
  assert.equal(reload.status, 302)
  assert.equal(reload.headers.get('location'), '/?file=a.html&lines=2')
})

test('SSE reports external edits but not our own writes', async () => {
  const { body: f } = await j('/api/file?path=a.html')
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=a.html`, { signal: ctrl.signal, headers: T })
  const events = []
  const reader = (async () => {
    const dec = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch {}
  })()
  await sleep(200)
  await put({ path: 'a.html', content: '# Title\n\nself write\n', baseHash: f.hash })
  await sleep(700)
  assert.equal(events.filter((e) => e.type === 'file-changed').length, 0, 'own write must not echo')
  await fs.writeFile(path.join(dir, 'a.html'), '# Title\n\nfrom claude\n')
  await sleep(700)
  const changed = events.filter((e) => e.type === 'file-changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].content, '# Title\n\nfrom claude\n')
  ctrl.abort()
  await reader
})

test('open/current broadcasts and can create a new file', async () => {
  const r = await post('/api/current', { path: 'notes/new.html', create: true })
  assert.equal(r.status, 200)
  const created = await fs.readFile(path.join(dir, 'notes/new.html'), 'utf8')
  assert.match(created, /^<!doctype html>/)
  assert.match(created, /<title>new<\/title>/)
  const st = await j('/api/state')
  assert.equal(st.body.current, path.join(dir, 'notes/new.html'))
})

test('open/current says how many open editors switched to the file', async () => {
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events`, { signal: ctrl.signal, headers: T })
  const drained = res.body.pipeTo(new WritableStream()).catch(() => {})
  await sleep(200)
  assert.equal((await post('/api/current', { path: 'a.html' })).body.editors, 1)
  ctrl.abort()
  await drained
  await sleep(200)
  assert.equal((await post('/api/current', { path: 'a.html' })).body.editors, 0)
})

test('a second window saving from a stale baseHash right after another window saved -> 409', async () => {
  await fs.writeFile(path.join(dir, 'w.html'), 'base\n')
  const { body: f } = await j('/api/file?path=w.html')
  const a = await put({ path: 'w.html', content: 'window A\n', baseHash: f.hash })
  assert.equal(a.status, 200)
  const b = await put({ path: 'w.html', content: 'window B\n', baseHash: f.hash })
  assert.equal(b.status, 409)
  assert.equal(b.body.diskContent, 'window A\n')
  assert.equal(await fs.readFile(path.join(dir, 'w.html'), 'utf8'), 'window A\n')
})

test('saving a file that was deleted while editing -> 409 missing; force recreates it', async () => {
  await fs.writeFile(path.join(dir, 'gone.html'), 'here\n')
  const { body: f } = await j('/api/file?path=gone.html')
  await fs.rm(path.join(dir, 'gone.html'))
  const r = await put({ path: 'gone.html', content: 'mine\n', baseHash: f.hash })
  assert.equal(r.status, 409)
  assert.equal(r.body.missing, true)
  await assert.rejects(fs.stat(path.join(dir, 'gone.html')))
  const forced = await put({ path: 'gone.html', content: 'mine\n', baseHash: f.hash, force: true })
  assert.equal(forced.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'gone.html'), 'utf8'), 'mine\n')
})

test('saving after the parent directory was deleted still reports a missing file conflict', async () => {
  await fs.mkdir(path.join(dir, 'removed'))
  await fs.writeFile(path.join(dir, 'removed/a.html'), 'here\n')
  const { body: f } = await j('/api/file?path=removed/a.html')
  await fs.rm(path.join(dir, 'removed'), { recursive: true })
  const r = await put({ path: 'removed/a.html', content: 'mine\n', baseHash: f.hash })
  assert.equal(r.status, 409)
  assert.equal(r.body.missing, true)
})

test('concurrent PUTs on one path are serialized: one wins, the other gets 409, no temp files left', async () => {
  await fs.writeFile(path.join(dir, 'c.html'), 'start\n')
  const { body: f } = await j('/api/file?path=c.html')
  const rs = await Promise.all([1, 2, 3, 4].map((n) => put({ path: 'c.html', content: `writer ${n}\n`, baseHash: f.hash })))
  const ok = rs.filter((r) => r.status === 200)
  assert.equal(ok.length, 1)
  assert.equal(rs.filter((r) => r.status === 409).length, 3)
  const disk = await fs.readFile(path.join(dir, 'c.html'), 'utf8')
  const { body: after } = await j('/api/file?path=c.html')
  assert.equal(after.hash, ok[0].body.hash)
  assert.match(disk, /^writer [1-4]\n$/)
  const leftovers = (await fs.readdir(dir)).filter((n) => n.includes('.righthtml-'))
  assert.deepEqual(leftovers, [])
})

test('locate refuses an empty passage and accepts text or a line range', async () => {
  assert.equal((await post('/api/locate', { path: 'a.html', text: '   ' })).status, 400)
  assert.equal((await post('/api/locate', { path: 'a.html' })).status, 400)
  assert.equal((await post('/api/locate', { path: 'a.html', text: 'one' })).status, 200)
  assert.equal((await post('/api/locate', { path: 'a.html', text: '', lines: '3' })).status, 200)
})

test('api calls without the session token, or with a wrong one, are refused', async () => {
  const none = await fetch(B + '/api/state')
  assert.equal(none.status, 401)
  const wrong = await fetch(B + '/api/state', { headers: { 'x-righthtml-token': 'nope' } })
  assert.equal(wrong.status, 401)
  const sse = await fetch(B + '/api/events')
  assert.equal(sse.status, 401)
  const write = await fetch(B + '/api/quote', { method: 'POST', headers: { 'content-type': 'application/json', 'x-righthtml': '1' }, body: JSON.stringify({ text: 'x' }) })
  assert.equal(write.status, 401)
})

test('the /?t= link trades the token for a strict HttpOnly cookie that then authorizes /api', async () => {
  const bad = await fetch(B + '/?t=nope', { redirect: 'manual' })
  assert.equal(bad.status, 401)
  const r = await fetch(B + '/?t=' + TOKEN + '&file=a.html', { redirect: 'manual' })
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/?file=a.html')
  const cookie = r.headers.getSetCookie()[0]
  assert.ok(cookie.startsWith(`rh_${PORT}=`))
  assert.match(cookie, /HttpOnly/)
  assert.match(cookie, /SameSite=Strict/)
  const st = await fetch(B + '/api/state', { headers: { cookie: cookie.split(';')[0] } })
  assert.equal(st.status, 200)
})

test('the server writes its token to a 0600 file under HOME', async () => {
  const file = path.join(dir, '.righthtml', `token-${PORT}`)
  assert.equal((await fs.readFile(file, 'utf8')).trim(), TOKEN)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
})

test('locate refuses a missing file and a malformed line range', async () => {
  const missing = await post('/api/locate', { path: 'nope.html', text: 'x' })
  assert.equal(missing.status, 404)
  const bad = await post('/api/locate', { path: 'a.html', lines: '3; rm' })
  assert.equal(bad.status, 400)
})

test('locate in another file makes it current and accepts a line range alone', async () => {
  await fs.writeFile(path.join(dir, 'other.html'), '# Other\n\nline three\n')
  const r = await post('/api/locate', { path: 'other.html', lines: '3' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, path: path.join(dir, 'other.html'), rel: 'other.html', editors: 0 })
  const st = await j('/api/state')
  assert.equal(st.body.current, path.join(dir, 'other.html'))
})

test('preview-arm grants a single-use cookie to a same-origin claim and refuses cross-site requests', async () => {
  const raw = (pathname, headers = {}) => new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, headers }, (res) => {
      res.resume()
      resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] || '' })
    })
    req.on('error', reject)
  })
  assert.equal((await raw('/api/preview-claim', { 'sec-fetch-site': 'same-origin' })).status, 401)
  assert.equal((await post('/api/preview-arm', {})).status, 200)
  assert.equal((await raw('/api/preview-claim', { 'sec-fetch-site': 'cross-site' })).status, 403)
  const claimed = await raw('/api/preview-claim', { 'sec-fetch-site': 'same-origin' })
  assert.equal(claimed.status, 204)
  assert.match(claimed.cookie, /HttpOnly/)
  assert.match(claimed.cookie, /SameSite=Strict/)
  assert.equal((await raw('/api/preview-claim', { 'sec-fetch-site': 'same-origin' })).status, 401)
  const st = await fetch(B + '/api/state', { headers: { cookie: claimed.cookie.split(';')[0] } })
  assert.equal(st.status, 200)
})

test('HEAD /api/health answers like GET', async () => {
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/health', method: 'HEAD', headers: T }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 200)
})

test('an unchanged PUT does not swallow a pending external change', async () => {
  await fs.writeFile(path.join(dir, 'echo.html'), 'one\n')
  const { body: f } = await j('/api/file?path=echo.html')
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=echo.html`, { signal: ctrl.signal, headers: T })
  const events = []
  const reader = (async () => {
    const dec = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch {}
  })()
  await sleep(200)
  await fs.writeFile(path.join(dir, 'echo.html'), 'two\n')
  // Same content as disk, still inside the 250ms watcher debounce: the PUT
  // reports "unchanged" and must not mark the external change as seen.
  const same = await put({ path: 'echo.html', content: 'two\n', baseHash: f.hash })
  assert.equal(same.status, 200)
  assert.equal(same.body.unchanged, true)
  await sleep(700)
  const changed = events.filter((e) => e.type === 'file-changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].content, 'two\n')
  ctrl.abort()
  await reader
})

test('creating a file through a dangling symlink is refused and writes nothing', async () => {
  await fs.symlink('absent-create.txt', path.join(dir, 'dangling-create.html'))
  const r = await post('/api/current', { path: 'dangling-create.html', create: true })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'dangling-create.html')), 'absent-create.txt')
  await assert.rejects(fs.stat(path.join(dir, 'absent-create.txt')))
})

test('the CLI starts when the entry point is reached through a symlink', async () => {
  const link = path.join(dir, 'start-link.mjs')
  await fs.symlink(path.join(HERE, 'index.mjs'), link)
  const port = PORT + 4
  const child = spawn(process.execPath, [link], {
    env: { ...process.env, RIGHTHTML_PORT: String(port), RIGHTHTML_ROOT: dir, HOME: dir },
  })
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('no RIGHTHTML_READY')), 5000)
      child.stdout.on('data', (d) => {
        if (String(d).includes('RIGHTHTML_READY')) {
          clearTimeout(timer)
          resolve()
        }
      })
      child.on('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`exited ${code}`))
      })
    })
  } finally {
    child.kill()
  }
})

test('keep-alive relay on an assigned preview port gates access and forwards quotes to the primary bridge', async () => {
  const relayPort = PORT + 1
  const relay = spawn(process.execPath, [path.join(HERE, 'index.mjs'), '--keep-alive'], {
    env: { ...process.env, PORT: String(relayPort), RIGHTHTML_PORT: String(PORT), RIGHTHTML_ROOT: dir, HOME: dir },
  })
  try {
    await new Promise((res, rej) => {
      relay.stdout.on('data', (d) => String(d).includes('RIGHTHTML_RELAY') && res())
      relay.on('exit', rej)
    })
    assert.equal((await fetch(`http://127.0.0.1:${relayPort}/api/state`)).status, 401)
    const claim = await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port: relayPort, path: '/api/preview-claim', headers: { 'sec-fetch-site': 'same-origin' } }, (res) => {
        res.resume()
        resolve({ status: res.statusCode, cookie: res.headers['set-cookie']?.[0] || '' })
      })
      req.on('error', reject)
    })
    assert.equal(claim.status, 204)
    const cookie = claim.cookie.split(';')[0]
    for (const context of [{ origin: 'null' }, { 'sec-fetch-site': 'cross-site' }]) {
      const state = await fetch(`http://127.0.0.1:${relayPort}/api/state`, { headers: { cookie, ...context } })
      assert.equal(state.status, 403)
    }
    const q = await fetch(`http://127.0.0.1:${relayPort}/api/quote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-righthtml': '1', cookie },
      body: JSON.stringify({ source: 'a.html', text: 'relayed quote', prompt: 'via preview' }),
    })
    assert.equal(q.status, 200)
    const qBody = await q.json()
    const list = await j('/api/quotes')
    assert.equal(list.body.quotes.some((x) => x.id === qBody.id && x.prompt === 'via preview'), true)
    await post('/api/quotes/ack', { ids: [qBody.id] })
  } finally {
    relay.kill()
  }
})

test('saving keeps the original file permissions', async () => {
  const file = path.join(dir, 'private.html')
  await fs.writeFile(file, 'secret\n', { mode: 0o600 })
  await fs.chmod(file, 0o600)
  const { body: f } = await j('/api/file?path=private.html')
  const r = await put({ path: 'private.html', content: 'still secret\n', baseHash: f.hash })
  assert.equal(r.status, 200)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
})

test('SSE reports an edit made through the real path of a symlinked file', async () => {
  // Outside the root, so no watcher on the root directory can see it by accident.
  const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-target-'))
  await fs.writeFile(path.join(elsewhere, 'real.html'), 'one\n')
  await fs.symlink(path.join(elsewhere, 'real.html'), path.join(dir, 'via-link.html'))
  await j('/api/file?path=via-link.html')
  // macOS reports the link's own creation late; let it drain so it cannot
  // stand in for the edit below.
  await sleep(1200)
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=via-link.html`, { signal: ctrl.signal, headers: T })
  const events = []
  const reader = (async () => {
    const dec = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch {}
  })()
  await sleep(200)
  await fs.writeFile(path.join(elsewhere, 'real.html'), 'two\n')
  await sleep(700)
  const changed = events.filter((e) => e.type === 'file-changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].content, 'two\n')
  assert.equal(changed[0].path, path.join(dir, 'via-link.html'))
  ctrl.abort()
  await reader
  await fs.rm(elsewhere, { recursive: true, force: true })
})

test('/api/root refuses an empty or missing root', async () => {
  const before = (await j('/api/state')).body.root
  for (const body of [{}, { root: '' }, { root: '   ' }, { root: 42 }]) {
    const r = await post('/api/root', body)
    assert.equal(r.status, 400, JSON.stringify(body))
  }
  assert.equal((await j('/api/state')).body.root, before)
})

test('/api/locate refuses line 0 and reversed ranges', async () => {
  for (const lines of ['0', '0-3', '7-2']) {
    const r = await post('/api/locate', { path: 'a.html', lines })
    assert.equal(r.status, 400, lines)
  }
  assert.equal((await post('/api/locate', { path: 'a.html', lines: '1-2' })).status, 200)
})


async function listen(file) {
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=${file}`, { signal: ctrl.signal, headers: T })
  const events = []
  const reader = (async () => {
    const dec = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of res.body) {
        buf += dec.decode(chunk, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 2)
          if (line.startsWith('data: ')) events.push(JSON.parse(line.slice(6)))
        }
      }
    } catch {}
  })()
  return { events, stop: () => (ctrl.abort(), reader) }
}


test('an older save put back by someone else reaches the editor', async () => {
  await fs.writeFile(path.join(dir, 'restore.html'), 'start\n')
  const { body: f } = await j('/api/file?path=restore.html')
  const sse = await listen('restore.html')
  await sleep(200)
  const a = await put({ path: 'restore.html', content: 'save A\n', baseHash: f.hash })
  const b = await put({ path: 'restore.html', content: 'save B\n', baseHash: a.body.hash })
  assert.equal(b.status, 200)
  await fs.writeFile(path.join(dir, 'restore.html'), 'save A\n')
  await sleep(700)
  const changed = sse.events.filter((e) => e.type === 'file-changed')
  assert.deepEqual(changed.map((e) => e.content), ['save A\n'])
  await sse.stop()
})

test('a save restored externally reaches the editor after a re-read of newer disk contents', async () => {
  const file = 'reread-restore.html'
  const abs = path.join(dir, file)
  await fs.writeFile(abs, '<p>Start</p>')
  const { body: initial } = await j(`/api/file?path=${file}`)
  const sse = await listen(file)
  try {
    const saved = '<p>Saved by RightHTML</p>'
    assert.equal((await put({ path: file, content: saved, baseHash: initial.hash })).status, 200)
    const newer = '<p>Written by another editor</p>'
    await fs.writeFile(abs, newer)
    assert.equal((await j(`/api/file?path=${file}`)).body.content, newer)
    await fs.writeFile(abs, saved)
    await sleep(700)
    assert.deepEqual(sse.events.filter((e) => e.type === 'file-changed').map((e) => e.content), [saved])
  } finally {
    await sse.stop()
  }
})

test('a file that is not UTF-8 is shown read-only and saving leaves its bytes alone', async () => {
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
  await fs.writeFile(path.join(dir, 'legacy.html'), bytes)
  const { status, body } = await j('/api/file?path=legacy.html')
  assert.equal(status, 200)
  assert.equal(body.readOnly, 'encoding')
  for (const force of [false, true]) {
    const w = await put({ path: 'legacy.html', content: body.content + 'tail', baseHash: body.hash, force })
    assert.equal(w.status, 415)
  }
  assert.deepEqual(await fs.readFile(path.join(dir, 'legacy.html')), bytes)
  // a byte order mark is text, and goes back as it came
  await fs.writeFile(path.join(dir, 'bom.html'), '\uFEFF# Title\n')
  const bom = (await j('/api/file?path=bom.html')).body
  assert.equal(bom.readOnly, undefined)
  assert.equal((await put({ path: 'bom.html', content: bom.content + 'more\n', baseHash: bom.hash })).status, 200)
  assert.deepEqual([...(await fs.readFile(path.join(dir, 'bom.html'))).subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('a file at the size limit can be saved, and one past it cannot', async () => {
  const limit = 8 * 1024 * 1024
  await fs.writeFile(path.join(dir, 'big.html'), 'a'.repeat(limit))
  const { body: big } = await j('/api/file?path=big.html')
  const edited = await put({ path: 'big.html', content: 'b' + '\n'.repeat(limit - 1), baseHash: big.hash })
  assert.equal(edited.status, 200)
  const over = await put({ path: 'big.html', content: 'c'.repeat(limit + 1), baseHash: edited.body.hash })
  assert.equal(over.status, 413)
})

test('the 51st selection waiting for the chat is refused, and none is dropped', async () => {
  const before = (await j('/api/state')).body
  const waiting = async () => (await post('/api/quote', { text: 'probe', mode: 'clipboard' })).body.queued
  const room = 50 - (await waiting())
  for (let n = 0; n < room; n++) assert.equal((await post('/api/quote', { text: `q${n}`, source: 'a.html' })).status, 200)
  const full = await post('/api/quote', { text: 'one too many', source: 'a.html' })
  assert.equal(full.status, 429)
  assert.equal(await waiting(), 50)
  // clipboard quotes do not use the queue
  assert.equal((await post('/api/quote', { text: 'copy', mode: 'clipboard' })).status, 200)
  assert.ok(before)
})

test('the editor page tells the bridge its language, and /api/state hands it on', async () => {
  assert.equal((await j('/api/state')).body.lang, null)
  assert.deepEqual((await post('/api/lang', { lang: 'zh' })).body, { lang: 'zh' })
  assert.equal((await j('/api/state')).body.lang, 'zh')
  assert.equal((await post('/api/lang', { lang: 'fr' })).status, 400)
  assert.equal((await j('/api/state')).body.lang, 'zh')
  assert.equal((await post('/api/lang', { lang: 'en' }, { 'content-type': 'application/json', ...T })).status, 403)
  await post('/api/lang', { lang: null })
  assert.equal((await j('/api/state')).body.lang, null)
  // the token is needed: a page of another site cannot set it
  assert.equal((await fetch(B + '/api/lang', { method: 'POST', headers: { 'content-type': 'application/json', 'x-righthtml': '1' }, body: '{"lang":"en"}' })).status, 401)
})

test('an expired editor link says so in the browser’s language', async () => {
  const en = await fetch(B + '/?t=spent', { redirect: 'manual', headers: { 'accept-language': 'en-US,en;q=0.9' } })
  assert.equal(en.status, 401)
  assert.match(await en.text(), /^Editor link expired/)
  const zh = await fetch(B + '/?t=spent', { redirect: 'manual', headers: { 'accept-language': 'zh-CN,zh;q=0.9' } })
  assert.match(await zh.text(), /^编辑器链接已失效/)
})

// ---------- preview origin ----------

const previewGet = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = http.get({ host: u.hostname, port: u.port, path: u.pathname + u.search, headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c) => (body += c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
    })
    req.on('error', reject)
  })
// The document the editor itself loads: only it gets the runtime.
const topUrl = (url) => {
  const u = new URL(url)
  u.searchParams.set('__rh', '1')
  return u.href
}
const servedRev = (body) => body.match(/<script [^>]*data-rh-runtime[^>]* data-rh-rev="([0-9a-f]+)"/)?.[1]

test('the file response names a preview URL on another port that serves the page instrumented', async () => {
  await fs.mkdir(path.join(dir, 'site'), { recursive: true })
  await fs.writeFile(path.join(dir, 'site', 'page.html'), '<!doctype html><html><head><link rel=stylesheet href=s.css></head><body><h1>Hi</h1></body></html>')
  await fs.writeFile(path.join(dir, 'site', 's.css'), 'h1{color:red}')
  const r = await j('/api/file?path=site/page.html')
  assert.equal(r.status, 200)
  const url = new URL(r.body.preview)
  assert.equal(url.hostname, '127.0.0.1')
  assert.notEqual(url.port, String(PORT))
  const page = await previewGet(topUrl(r.body.preview))
  assert.equal(page.status, 200)
  assert.match(page.headers['content-type'], /text\/html/)
  assert.match(page.headers['content-security-policy'], /frame-ancestors/)
  assert.equal(page.headers['set-cookie'], undefined)
  assert.match(page.body, /<h1 data-rh-loc="\d+">Hi<\/h1>/)
  assert.match(page.body, new RegExp(String.raw`<head data-rh-loc="\d+"><script src="\/[\w-]+\/__rh\/runtime\.js" data-rh-runtime data-rh-root="[^"]+" data-rh-rev="${r.body.hash}" data-rh-load="1"><\/script>`))
  const css = await previewGet(new URL('s.css', r.body.preview).href)
  assert.equal(css.status, 200)
  assert.equal(css.body, 'h1{color:red}')
  assert.equal(css.headers['access-control-allow-origin'], '*')
  const runtime = await previewGet(new URL(page.body.match(/src="([^"]+runtime\.js)"/)[1], r.body.preview).href)
  assert.equal(runtime.status, 200)
  assert.match(runtime.body, /__rhRuntime/)
})

test('the preview refuses a wrong capability, files outside the allowed folders, writes and foreign hosts', async () => {
  const r = await j('/api/file?path=site/page.html')
  const url = new URL(r.body.preview)
  const cap = url.pathname.split('/')[1]
  const base = `${url.protocol}//${url.host}`
  assert.equal((await previewGet(`${base}/wrong-cap/f${dir}/site/page.html`)).status, 404)
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-outside-'))
  await fs.writeFile(path.join(outside, 'secret.html'), '<p>secret</p>')
  assert.equal((await previewGet(`${base}/${cap}/f${outside}/secret.html`)).status, 404)
  // a symlink inside the workspace pointing out of it is refused too
  await fs.symlink(path.join(outside, 'secret.html'), path.join(dir, 'site', 'out.html'))
  assert.equal((await previewGet(`${base}/${cap}/f${dir}/site/out.html`)).status, 404)
  assert.equal((await previewGet(`${base}/${cap}/f${dir}/site/../../../../etc/passwd`)).status, 404)
  assert.equal((await previewGet(`${base}/${cap}/f${dir}/secret.txt`)).status, 200)
  assert.equal((await previewGet(`${base}/${cap}/f${dir}/site/page.html`, { host: `evil.example:${url.port}` })).status, 403)
  const post = await fetch(`${base}/${cap}/f${dir}/site/page.html`, { method: 'POST', body: 'x' })
  assert.equal(post.status, 405)
  await fs.rm(outside, { recursive: true, force: true })
})

test('the bridge API refuses calls from a sandboxed page (Origin: null) and cross-site pages', async () => {
  assert.equal((await j('/api/state', { headers: { origin: 'null' } })).status, 403)
  assert.equal((await j('/api/state', { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await j('/api/state', { headers: { 'sec-fetch-site': 'same-origin' } })).status, 200)
  // a navigation to the editor from another app stays allowed
  assert.notEqual(await getStatus('/', { host: `127.0.0.1:${PORT}`, 'sec-fetch-site': 'cross-site' }), 403)
})

test('root-relative URLs in a preview page and its stylesheets resolve under the workspace root', async () => {
  await fs.mkdir(path.join(dir, 'rr', 'slides'), { recursive: true })
  await fs.mkdir(path.join(dir, 'img'), { recursive: true })
  await fs.writeFile(path.join(dir, 'app.js'), 'window.x = 1')
  await fs.writeFile(path.join(dir, 'img', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await fs.writeFile(path.join(dir, 'rr', 'site.css'), '@import "/rr/more.css"; body{background:url(/img/a.svg)} a{b:url(//cdn.example/x.png)}')
  await fs.writeFile(path.join(dir, 'rr', 'slides', 'one.png'), 'png')
  await fs.writeFile(path.join(dir, 'rr', 'index.html'), '<!doctype html><html><head><base href="/rr/slides/"><link rel=stylesheet href="/rr/site.css"><script src="/app.js"></script></head><body><img src="one.png"></body></html>')
  const r = await j('/api/file?path=rr/index.html')
  assert.equal(r.status, 200)
  const root = r.body.previewRoot
  assert.equal(root, `/${new URL(r.body.preview).pathname.split('/')[1]}/f${await fs.realpath(dir)}`)
  const page = await previewGet(topUrl(r.body.preview))
  const at = (u) => new URL(u, r.body.preview).href
  const base = page.body.match(/<base href="([^"]+)"/)[1]
  assert.equal(base, `${root}/rr/slides/`)
  assert.equal((await previewGet(at(page.body.match(/<script src="([^"]+\/app\.js)"/)[1]))).body, 'window.x = 1')
  assert.equal((await previewGet(at(`${base}one.png`))).status, 200)
  const css = await previewGet(at(page.body.match(/<link rel=stylesheet href="([^"]+)"/)[1]))
  assert.equal(css.body, `@import "${root}/rr/more.css"; body{background:url(${root}/img/a.svg)} a{b:url(//cdn.example/x.png)}`)
  assert.equal((await previewGet(at(`${root}/img/a.svg`))).status, 200)
  // the runtime tag names the root, so quotes can show the URLs as written
  assert.match(page.body, new RegExp(`data-rh-root="${root}"`))
})

test('a page opened outside the workspace resolves root-relative URLs in its own folder', async () => {
  const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-site-')))
  await fs.writeFile(path.join(outside, 'p.html'), '<script src="/x.js"></script>')
  await fs.writeFile(path.join(outside, 'x.js'), 'ok()')
  const r = await j(`/api/file?path=${encodeURIComponent(path.join(outside, 'p.html'))}`)
  assert.equal(r.status, 200)
  assert.match(r.body.previewRoot, new RegExp(`/f${outside}$`))
  const page = await previewGet(r.body.preview)
  const src = page.body.match(/<script src="([^"]+\/x\.js)"/)[1]
  assert.equal((await previewGet(new URL(src, r.body.preview).href)).body, 'ok()')
  await fs.rm(outside, { recursive: true, force: true })
})

test('only the document the editor loads gets the runtime; nested and navigated-to pages do not', async () => {
  await fs.writeFile(path.join(dir, 'site', 'child.html'), '<!doctype html><p>child <a href="/x">x</a></p>')
  const r = await j('/api/file?path=site/page.html')
  const child = new URL('child.html', r.body.preview).href
  const top = await previewGet(topUrl(child))
  assert.match(top.body, /data-rh-runtime/)
  assert.match(top.headers['content-security-policy'], /frame-ancestors http:\/\/127\.0\.0\.1:\*/)
  const nested = await previewGet(child)
  assert.equal(nested.status, 200)
  assert.doesNotMatch(nested.body, /data-rh-runtime/)
  assert.match(nested.body, /<a href="\/[\w-]+\/f\/[^"]+\/x"/, 'still rebased')
  // framed by the (opaque-origin) preview page, which no frame-ancestors source matches
  assert.doesNotMatch(nested.headers['content-security-policy'] || '', /frame-ancestors/)
})

test('preview pages carry a CSP that keeps pages working but submits no form', async () => {
  const r = await j('/api/file?path=site/page.html')
  const directives = (csp) => Object.fromEntries(csp.split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))
  for (const [url, top] of [[topUrl(r.body.preview), true], [new URL('child.html', r.body.preview).href, false]]) {
    const page = await previewGet(url)
    const csp = directives(page.headers['content-security-policy'] || '')
    assert.deepEqual(csp['form-action'], ["'none'"])
    for (const src of ["'self'", 'http://127.0.0.1:*', 'http://localhost:*', 'https:', 'data:', 'blob:', "'unsafe-inline'", "'unsafe-eval'"]) {
      assert.ok(csp['default-src']?.includes(src), `default-src ${src}`)
    }
    assert.ok(!csp['default-src'].includes('http:'), 'plain http from other hosts is not allowed')
    for (const src of ['https:', 'wss:', 'ws://127.0.0.1:*']) assert.ok(csp['connect-src']?.includes(src), `connect-src ${src}`)
    assert.equal('frame-ancestors' in csp, top)
  }
})

test('the preview URL names the revision /api/file read, and the page names the revision it served', async () => {
  await fs.mkdir(path.join(dir, 'site'), { recursive: true })
  const file = path.join(dir, 'site', 'rev.html')
  await fs.writeFile(file, '<!doctype html><p>one</p>')
  const r = await j('/api/file?path=site/rev.html')
  assert.equal(new URL(r.body.preview).searchParams.get('__rhrev'), r.body.hash)
  const page = await previewGet(topUrl(r.body.preview))
  assert.equal(servedRev(page.body), r.body.hash)
  // written between the API read and the preview fetch: the page names what it really served
  await fs.writeFile(file, '<!doctype html><p>two, and longer</p>')
  const raced = await previewGet(topUrl(r.body.preview))
  assert.match(raced.body, /two, and longer/)
  assert.notEqual(servedRev(raced.body), r.body.hash)
  assert.equal(servedRev(raced.body), (await j('/api/file?path=site/rev.html')).body.hash)
  // pages without the runtime name no revision
  assert.doesNotMatch((await previewGet(r.body.preview)).body, /data-rh-rev/)
})

test('the served revision is hashed exactly like /api/file: BOM, CRLF and bytes that are not UTF-8', async () => {
  const cases = [
    ['bom.html', Buffer.from('\ufeff<!doctype html>\r\n<p>bom</p>\r\n')],
    ['latin1.html', Buffer.from([...Buffer.from('<p>caf'), 0xe9, ...Buffer.from('</p>')])],
  ]
  await fs.mkdir(path.join(dir, 'site'), { recursive: true })
  for (const [name, bytes] of cases) {
    await fs.writeFile(path.join(dir, 'site', name), bytes)
    const r = await j(`/api/file?path=site/${name}`)
    assert.equal(r.status, 200)
    assert.equal(servedRev((await previewGet(topUrl(r.body.preview))).body), r.body.hash, name)
  }
})

test('the editor page frames only pages from this machine', async () => {
  const r = await fetch(`${B}/`)
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-security-policy'), 'frame-src http://127.0.0.1:* http://localhost:*')
})

// ---------- no-script mode ----------
const noScriptUrl = (url, load = 'L0ad-1_') => {
  const u = new URL(url)
  u.searchParams.set('__rh', load)
  u.searchParams.set('__rhns', '1')
  return u.href
}
const cspOf = (res) => Object.fromEntries((res.headers['content-security-policy'] || '').split(';').map((d) => d.trim().split(/\s+/)).map(([k, ...v]) => [k, v]))

test('no-script mode: only the runtime tag carries the per-request nonce the CSP allows', async () => {
  await fs.mkdir(path.join(dir, 'site'), { recursive: true })
  await fs.writeFile(path.join(dir, 'site', 'ns.html'), '<!doctype html><html><head><script>window.x = 1</script></head><body><p onclick="go()">Hi</p></body></html>')
  const r = await j('/api/file?path=site/ns.html')
  const a = await previewGet(noScriptUrl(r.body.preview))
  const b = await previewGet(noScriptUrl(r.body.preview))
  assert.equal(a.status, 200)
  const csp = cspOf(a)
  const nonce = csp['script-src']?.[0]?.match(/^'nonce-([A-Za-z0-9_-]{16,})'$/)?.[1]
  assert.ok(nonce, `script-src is a nonce: ${a.headers['content-security-policy']}`)
  assert.deepEqual(csp['script-src'], [`'nonce-${nonce}'`])
  assert.deepEqual(csp['script-src-attr'], ["'none'"])
  assert.deepEqual(csp['object-src'], ["'none'"])
  // the usual directives stay
  assert.deepEqual(csp['form-action'], ["'none'"])
  assert.ok(csp['default-src'].includes('https:'))
  assert.ok('frame-ancestors' in csp)
  // a fresh nonce per response
  assert.notEqual(cspOf(b)['script-src'][0], csp['script-src'][0])
  // only the runtime carries it; the page's own script does not
  const tags = [...a.body.matchAll(/<script\b[^>]*>/g)].map((m) => m[0])
  assert.equal(tags.filter((t) => t.includes(`nonce="${nonce}"`)).length, 1)
  assert.match(tags.find((t) => t.includes('nonce=')), /data-rh-runtime/)
  assert.match(tags.find((t) => t.includes('nonce=')), /data-rh-noscript/)
  assert.doesNotMatch(a.body.replace(/<script [^>]*data-rh-runtime[^>]*>/, ''), /nonce/)
})

test('no-script mode neutralizes a meta refresh; scripts-on pages keep theirs and get no script-src', async () => {
  await fs.writeFile(path.join(dir, 'site', 'refresh.html'), '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=other.html?__rh=1"></head><body><p>x</p></body></html>')
  const r = await j('/api/file?path=site/refresh.html')
  const off = await previewGet(noScriptUrl(r.body.preview))
  assert.match(off.body, /<meta http-equiv="x-rh-refresh"/)
  const on = await previewGet(topUrl(r.body.preview))
  assert.match(on.body, /<meta http-equiv="refresh"/)
  assert.equal('script-src' in cspOf(on), false)
  assert.doesNotMatch(on.body, /nonce=|data-rh-noscript/)
  // a nested page asked for without scripts gets none, and no runtime
  const nested = new URL(r.body.preview)
  nested.searchParams.set('__rhns', '1')
  const page = await previewGet(nested.href)
  assert.deepEqual(cspOf(page)['script-src'], ["'none'"])
  assert.doesNotMatch(page.body, /data-rh-runtime/)
})

test('a marked preview fails closed when the opened HTML grows past the edit limit', async () => {
  const file = path.join(dir, 'growing.html')
  await fs.writeFile(file, '<p>Small preview</p>')
  const r = await j('/api/file?path=growing.html')
  await fs.truncate(file, 8 * 1024 * 1024 + 1)
  const page = await previewGet(noScriptUrl(r.body.preview))
  assert.equal(page.status, 413)
  assert.match(page.headers['content-type'], /^text\/plain/)
})

test('a marked preview requires the opened path to still resolve to HTML', async () => {
  const file = path.join(dir, 'changing.html')
  const asset = path.join(dir, 'changing.svg')
  await fs.writeFile(file, '<p>HTML preview</p>')
  const r = await j('/api/file?path=changing.html')
  await fs.writeFile(asset, '<svg xmlns="http://www.w3.org/2000/svg"/>')
  await fs.unlink(file)
  await fs.symlink(asset, file)
  const page = await previewGet(noScriptUrl(r.body.preview))
  assert.equal(page.status, 415)
  assert.match(page.headers['content-type'], /^text\/plain/)
})

test('the runtime tag echoes the load id from the URL, and only a well-formed one', async () => {
  const r = await j('/api/file?path=site/page.html')
  const tag = async (load) => (await previewGet(topUrl(r.body.preview).replace(/__rh=1/, `__rh=${encodeURIComponent(load)}`))).body.match(/<script [^>]*data-rh-runtime[^>]*>/)[0]
  assert.match(await tag('Ab-9_xyz'), / data-rh-load="Ab-9_xyz"/)
  assert.doesNotMatch(await tag('"><b>x'), /data-rh-load/)
  assert.doesNotMatch(await tag('x'.repeat(200)), /data-rh-load/)
  assert.match((await previewGet(noScriptUrl(r.body.preview, 'nsLoad'))).body, / data-rh-load="nsLoad"/)
})
