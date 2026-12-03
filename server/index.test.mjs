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
  await fs.writeFile(path.join(dir, 'a.md'), '# Title\n\n* one\n* two\n')
  await fs.writeFile(path.join(dir, 'secret.txt'), 'plain text fixture\n')
  await fs.symlink('secret.txt', path.join(dir, 'a-link.md'))
  await fs.symlink('secret.txt', path.join(dir, 'a-link.png'))
  child = spawn(process.execPath, [path.join(HERE, 'index.mjs')], { env: { ...process.env, RIGHTHTML_PORT: String(PORT), RIGHTHTML_ROOT: dir, RIGHTHTML_TOKEN: TOKEN, HOME: dir } })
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
  const r = await j('/api/file?path=a.md')
  assert.equal(r.status, 200)
  assert.equal(r.body.content, '# Title\n\n* one\n* two\n')
  assert.match(r.body.hash, /^[0-9a-f]{16}$/)
})

test('write with matching baseHash succeeds; stale baseHash after external edit -> 409', async () => {
  const { body: f } = await j('/api/file?path=a.md')
  const w = await put({ path: 'a.md', content: '# Title\n\nmine\n', baseHash: f.hash })
  assert.equal(w.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'a.md'), 'utf8'), '# Title\n\nmine\n')
  await fs.writeFile(path.join(dir, 'a.md'), '# Title\n\nexternal\n')
  const stale = await put({ path: 'a.md', content: '# Title\n\nmine again\n', baseHash: w.body.hash })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.diskContent, '# Title\n\nexternal\n')
  const forced = await put({ path: 'a.md', content: '# Title\n\nforced\n', baseHash: w.body.hash, force: true })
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

test('GET refuses a Markdown symlink to a text file and accepts the text path itself', async () => {
  assert.equal((await j('/api/file?path=a-link.md')).status, 400)
  const text = await j('/api/file?path=secret.txt')
  assert.equal(text.status, 200)
  assert.equal(text.body.content, 'plain text fixture\n')
})

test('PUT refuses a Markdown symlink to a text file', async () => {
  const r = await put({ path: 'a-link.md', content: '# Updated\n' })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'a-link.md')), 'secret.txt')
  assert.equal(await fs.readFile(path.join(dir, 'secret.txt'), 'utf8'), 'plain text fixture\n')
})

test('PUT refuses a dangling symlink when resolving a new file path', async () => {
  await fs.symlink('absent.txt', path.join(dir, 'dangling.md'))
  const r = await put({ path: 'dangling.md', content: '# New\n' })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'dangling.md')), 'absent.txt')
})

test('PUT saves to the resolved Markdown target and preserves the symlink', async () => {
  await fs.writeFile(path.join(dir, 'target.markdown'), '# Original\n')
  await fs.symlink('target.markdown', path.join(dir, 'edit-link.md'))
  const r = await put({ path: 'edit-link.md', content: '# Updated\n' })
  assert.equal(r.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'target.markdown'), 'utf8'), '# Updated\n')
  assert.equal(await fs.readlink(path.join(dir, 'edit-link.md')), 'target.markdown')
})

test('asset requests refuse a symlink with a non-image target', async () => {
  const res = await fetch(B + '/api/asset?base=a.md&src=a-link.png', { headers: T })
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
    const res = await fetch(B + '/api/asset?base=a.md&src=' + name, { headers: T })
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
  const q = await post('/api/quote', { source: 'a.md', text: 'forced', prompt: '改成表格', lines: '3', heading: '# Title' })
  assert.equal(q.status, 200)
  const list = await j('/api/quotes')
  const mine = list.body.quotes.find((x) => x.id === q.body.id)
  assert.equal(mine.source, 'a.md')
  assert.equal(mine.prompt, '改成表格')
  assert.equal(mine.mode, 'insert')
  await post('/api/quotes/ack', { ids: [q.body.id] })
  const after = await j('/api/quotes')
  assert.equal(after.body.quotes.some((x) => x.id === q.body.id), false)
})

test('clipboard quotes have distinct stable references and skip the composer queue', async () => {
  const select = (text) => post('/api/quote', { source: 'a.md', text, lines: '2-3', mode: 'clipboard' })
  const first = await select('first selection')
  const second = await select('replacement selection')
  assert.equal(first.status, 200)
  assert.equal(first.body.ref, '‹a.md:2-3›')
  assert.notEqual(first.body.ref, second.body.ref)
  assert.equal(first.body.queued, 0)
  assert.equal((await j('/api/quotes')).body.quotes.length, 0)
  const lookup = (ref) => '/api/quote?' + new URLSearchParams({ ref })
  assert.equal((await j(lookup(first.body.ref))).body.quote.text, 'first selection')
  assert.equal((await j(lookup(second.body.ref))).body.quote.text, 'replacement selection')
  assert.equal((await j(lookup('‹missing.md›'))).status, 404)
  assert.equal((await fetch(B + lookup(first.body.ref))).status, 401)
  assert.equal((await fetch(B + '/api/quotes/pending')).status, 401)
  assert.equal((await post('/api/quotes/take', {}, T)).status, 403)
  await post('/api/quotes/take', { root: dir })
})

test('taking MCP quotes leaves the composer queue intact and preserves lookup after either delivery', async () => {
  const create = (lines) => post('/api/quote', { source: 'a.md', text: 'deliver both ways', lines })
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
    const first = (await post('/api/quote', { source: 'a.md', text: 'root one' })).body
    await post('/api/root', { root: two })
    const second = (await post('/api/quote', { source: 'a.md', text: 'root two' })).body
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
  const composer = store.enqueueQuote({ source: 'history.md', mode: 'insert' })
  for (let n = 0; n < 50; n++) store.enqueueQuote({ source: `history-${n}.md`, mode: 'clipboard' })
  assert.equal(store.quoteByRef(composer.ref, store.getRoot()), undefined)
  assert.equal(store.pendingQuotes(store.getRoot()).length, 50)
  assert.deepEqual(store.state.quotes, [composer])
  clock.mock.mockImplementation(() => now + 24 * 60 * 60 * 1000)
  assert.deepEqual(store.pendingQuotes(store.getRoot()), [])
  assert.equal(store.quoteByRef('‹history-0.md›', store.getRoot()), undefined)
  assert.deepEqual(store.state.quotes, [composer])
  store.state.lastPollAt = Date.now() - 3000
  assert.equal(store.composerActive(), false)
})

test('a reference is never handed to a second passage, even after its quote left the history', async () => {
  const store = await import('./store.mjs')
  const first = store.enqueueQuote({ source: 'reuse.md', lines: '1', text: 'old', mode: 'clipboard' })
  for (let n = 0; n < 50; n++) store.enqueueQuote({ source: `reuse-${n}.md`, mode: 'clipboard' })
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  const again = store.enqueueQuote({ source: 'reuse.md', lines: '1', text: 'new', mode: 'clipboard' })
  assert.notEqual(again.ref, first.ref)
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  assert.equal(store.quoteByRef(again.ref, store.getRoot()).text, 'new')
})

test('only our latest write is an echo, and only until someone else writes', async () => {
  const store = await import('./store.mjs')
  store.rememberSelfWrite('/tmp/self.md', 'hash-a')
  store.rememberSelfWrite('/tmp/self.md', 'hash-b')
  assert.equal(store.isSelfWrite('/tmp/self.md', 'hash-b'), true)
  assert.equal(store.isSelfWrite('/tmp/self.md', 'hash-a'), false) // an older save put back is not ours
  store.forgetSelfWrites('/tmp/self.md') // what the watcher does on an outside change
  assert.equal(store.isSelfWrite('/tmp/self.md', 'hash-b'), false)
})

test('a reference stays retired after thousands of other labels', async () => {
  const store = await import('./store.mjs')
  const first = store.enqueueQuote({ source: 'repeat.md', text: 'old', mode: 'clipboard' })
  const seen = new Set([first.ref])
  for (let n = 0; n < 5200; n++) {
    const { ref } = store.enqueueQuote({ source: `label-${n}.md`, mode: 'clipboard' })
    assert.equal(seen.has(ref), false)
    seen.add(ref)
  }
  const again = store.enqueueQuote({ source: 'repeat.md', text: 'new', mode: 'clipboard' })
  assert.equal(seen.has(again.ref), false)
  assert.equal(store.quoteByRef(first.ref, store.getRoot()), undefined)
  assert.equal(store.quoteByRef(again.ref, store.getRoot()).text, 'new')
})

test('an authenticated open link exchanges a single-use ticket for the editor cookie', async () => {
  assert.equal((await post('/api/open-link', {}, T)).status, 403)
  const ticket = await post('/api/open-link', {})
  assert.equal(ticket.status, 200)
  assert.notEqual(ticket.body.ticket, TOKEN)
  const url = B + '/?' + new URLSearchParams({ t: ticket.body.ticket, file: 'a.md', lines: '2' })
  assert.equal((await fetch(url, { method: 'HEAD', redirect: 'manual' })).status, 401)
  const first = await fetch(url, { redirect: 'manual' })
  assert.equal(first.status, 302)
  assert.equal(first.headers.get('location'), '/?file=a.md&lines=2')
  const cookie = first.headers.getSetCookie()[0].split(';')[0]
  assert.equal((await fetch(B + '/api/state', { headers: { cookie } })).status, 200)
  assert.equal((await fetch(url, { redirect: 'manual' })).status, 401)
  // the page that is already in may reload with its spent ticket still in the address
  const reload = await fetch(url, { redirect: 'manual', headers: { cookie } })
  assert.equal(reload.status, 302)
  assert.equal(reload.headers.get('location'), '/?file=a.md&lines=2')
})

test('SSE reports external edits but not our own writes', async () => {
  const { body: f } = await j('/api/file?path=a.md')
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=a.md`, { signal: ctrl.signal, headers: T })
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
  await put({ path: 'a.md', content: '# Title\n\nself write\n', baseHash: f.hash })
  await sleep(700)
  assert.equal(events.filter((e) => e.type === 'file-changed').length, 0, 'own write must not echo')
  await fs.writeFile(path.join(dir, 'a.md'), '# Title\n\nfrom claude\n')
  await sleep(700)
  const changed = events.filter((e) => e.type === 'file-changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].content, '# Title\n\nfrom claude\n')
  ctrl.abort()
  await reader
})

test('open/current broadcasts and can create a new file', async () => {
  const r = await post('/api/current', { path: 'notes/new.md', create: true })
  assert.equal(r.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'notes/new.md'), 'utf8'), '')
  const st = await j('/api/state')
  assert.equal(st.body.current, path.join(dir, 'notes/new.md'))
})

test('open/current says how many open editors switched to the file', async () => {
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events`, { signal: ctrl.signal, headers: T })
  const drained = res.body.pipeTo(new WritableStream()).catch(() => {})
  await sleep(200)
  assert.equal((await post('/api/current', { path: 'a.md' })).body.editors, 1)
  ctrl.abort()
  await drained
  await sleep(200)
  assert.equal((await post('/api/current', { path: 'a.md' })).body.editors, 0)
})

test('a second window saving from a stale baseHash right after another window saved -> 409', async () => {
  await fs.writeFile(path.join(dir, 'w.md'), 'base\n')
  const { body: f } = await j('/api/file?path=w.md')
  const a = await put({ path: 'w.md', content: 'window A\n', baseHash: f.hash })
  assert.equal(a.status, 200)
  const b = await put({ path: 'w.md', content: 'window B\n', baseHash: f.hash })
  assert.equal(b.status, 409)
  assert.equal(b.body.diskContent, 'window A\n')
  assert.equal(await fs.readFile(path.join(dir, 'w.md'), 'utf8'), 'window A\n')
})

test('saving a file that was deleted while editing -> 409 missing; force recreates it', async () => {
  await fs.writeFile(path.join(dir, 'gone.md'), 'here\n')
  const { body: f } = await j('/api/file?path=gone.md')
  await fs.rm(path.join(dir, 'gone.md'))
  const r = await put({ path: 'gone.md', content: 'mine\n', baseHash: f.hash })
  assert.equal(r.status, 409)
  assert.equal(r.body.missing, true)
  await assert.rejects(fs.stat(path.join(dir, 'gone.md')))
  const forced = await put({ path: 'gone.md', content: 'mine\n', baseHash: f.hash, force: true })
  assert.equal(forced.status, 200)
  assert.equal(await fs.readFile(path.join(dir, 'gone.md'), 'utf8'), 'mine\n')
})

test('saving after the parent directory was deleted still reports a missing file conflict', async () => {
  await fs.mkdir(path.join(dir, 'removed'))
  await fs.writeFile(path.join(dir, 'removed/a.md'), 'here\n')
  const { body: f } = await j('/api/file?path=removed/a.md')
  await fs.rm(path.join(dir, 'removed'), { recursive: true })
  const r = await put({ path: 'removed/a.md', content: 'mine\n', baseHash: f.hash })
  assert.equal(r.status, 409)
  assert.equal(r.body.missing, true)
})

test('concurrent PUTs on one path are serialized: one wins, the other gets 409, no temp files left', async () => {
  await fs.writeFile(path.join(dir, 'c.md'), 'start\n')
  const { body: f } = await j('/api/file?path=c.md')
  const rs = await Promise.all([1, 2, 3, 4].map((n) => put({ path: 'c.md', content: `writer ${n}\n`, baseHash: f.hash })))
  const ok = rs.filter((r) => r.status === 200)
  assert.equal(ok.length, 1)
  assert.equal(rs.filter((r) => r.status === 409).length, 3)
  const disk = await fs.readFile(path.join(dir, 'c.md'), 'utf8')
  const { body: after } = await j('/api/file?path=c.md')
  assert.equal(after.hash, ok[0].body.hash)
  assert.match(disk, /^writer [1-4]\n$/)
  const leftovers = (await fs.readdir(dir)).filter((n) => n.includes('.righthtml-'))
  assert.deepEqual(leftovers, [])
})

test('locate refuses an empty passage and accepts text or a line range', async () => {
  assert.equal((await post('/api/locate', { path: 'a.md', text: '   ' })).status, 400)
  assert.equal((await post('/api/locate', { path: 'a.md' })).status, 400)
  assert.equal((await post('/api/locate', { path: 'a.md', text: 'one' })).status, 200)
  assert.equal((await post('/api/locate', { path: 'a.md', text: '', lines: '3' })).status, 200)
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
  const r = await fetch(B + '/?t=' + TOKEN + '&file=a.md', { redirect: 'manual' })
  assert.equal(r.status, 302)
  assert.equal(r.headers.get('location'), '/?file=a.md')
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
  const missing = await post('/api/locate', { path: 'nope.md', text: 'x' })
  assert.equal(missing.status, 404)
  const bad = await post('/api/locate', { path: 'a.md', lines: '3; rm' })
  assert.equal(bad.status, 400)
})

test('locate in another file makes it current and accepts a line range alone', async () => {
  await fs.writeFile(path.join(dir, 'other.md'), '# Other\n\nline three\n')
  const r = await post('/api/locate', { path: 'other.md', lines: '3' })
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, path: path.join(dir, 'other.md'), rel: 'other.md', editors: 0 })
  const st = await j('/api/state')
  assert.equal(st.body.current, path.join(dir, 'other.md'))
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
  assert.equal((await raw('/api/preview-claim', { 'sec-fetch-site': 'cross-site' })).status, 401)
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
  await fs.writeFile(path.join(dir, 'echo.md'), 'one\n')
  const { body: f } = await j('/api/file?path=echo.md')
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=echo.md`, { signal: ctrl.signal, headers: T })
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
  await fs.writeFile(path.join(dir, 'echo.md'), 'two\n')
  // Same content as disk, still inside the 250ms watcher debounce: the PUT
  // reports "unchanged" and must not mark the external change as seen.
  const same = await put({ path: 'echo.md', content: 'two\n', baseHash: f.hash })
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
  await fs.symlink('absent-create.txt', path.join(dir, 'dangling-create.md'))
  const r = await post('/api/current', { path: 'dangling-create.md', create: true })
  assert.equal(r.status, 400)
  assert.equal(await fs.readlink(path.join(dir, 'dangling-create.md')), 'absent-create.txt')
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
    const q = await fetch(`http://127.0.0.1:${relayPort}/api/quote`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-righthtml': '1', cookie },
      body: JSON.stringify({ source: 'a.md', text: 'relayed quote', prompt: 'via preview' }),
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
  const file = path.join(dir, 'private.md')
  await fs.writeFile(file, 'secret\n', { mode: 0o600 })
  await fs.chmod(file, 0o600)
  const { body: f } = await j('/api/file?path=private.md')
  const r = await put({ path: 'private.md', content: 'still secret\n', baseHash: f.hash })
  assert.equal(r.status, 200)
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600)
})

test('SSE reports an edit made through the real path of a symlinked file', async () => {
  // Outside the root, so no watcher on the root directory can see it by accident.
  const elsewhere = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-target-'))
  await fs.writeFile(path.join(elsewhere, 'real.md'), 'one\n')
  await fs.symlink(path.join(elsewhere, 'real.md'), path.join(dir, 'via-link.md'))
  await j('/api/file?path=via-link.md')
  // macOS reports the link's own creation late; let it drain so it cannot
  // stand in for the edit below.
  await sleep(1200)
  const ctrl = new AbortController()
  const res = await fetch(`${B}/api/events?path=via-link.md`, { signal: ctrl.signal, headers: T })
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
  await fs.writeFile(path.join(elsewhere, 'real.md'), 'two\n')
  await sleep(700)
  const changed = events.filter((e) => e.type === 'file-changed')
  assert.equal(changed.length, 1)
  assert.equal(changed[0].content, 'two\n')
  assert.equal(changed[0].path, path.join(dir, 'via-link.md'))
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
    const r = await post('/api/locate', { path: 'a.md', lines })
    assert.equal(r.status, 400, lines)
  }
  assert.equal((await post('/api/locate', { path: 'a.md', lines: '1-2' })).status, 200)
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
  await fs.writeFile(path.join(dir, 'restore.md'), 'start\n')
  const { body: f } = await j('/api/file?path=restore.md')
  const sse = await listen('restore.md')
  await sleep(200)
  const a = await put({ path: 'restore.md', content: 'save A\n', baseHash: f.hash })
  const b = await put({ path: 'restore.md', content: 'save B\n', baseHash: a.body.hash })
  assert.equal(b.status, 200)
  await fs.writeFile(path.join(dir, 'restore.md'), 'save A\n')
  await sleep(700)
  const changed = sse.events.filter((e) => e.type === 'file-changed')
  assert.deepEqual(changed.map((e) => e.content), ['save A\n'])
  await sse.stop()
})

test('a file that is not UTF-8 is shown read-only and saving leaves its bytes alone', async () => {
  const bytes = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a])
  await fs.writeFile(path.join(dir, 'legacy.md'), bytes)
  const { status, body } = await j('/api/file?path=legacy.md')
  assert.equal(status, 200)
  assert.equal(body.readOnly, 'encoding')
  for (const force of [false, true]) {
    const w = await put({ path: 'legacy.md', content: body.content + 'tail', baseHash: body.hash, force })
    assert.equal(w.status, 415)
  }
  assert.deepEqual(await fs.readFile(path.join(dir, 'legacy.md')), bytes)
  // a byte order mark is text, and goes back as it came
  await fs.writeFile(path.join(dir, 'bom.md'), '\uFEFF# Title\n')
  const bom = (await j('/api/file?path=bom.md')).body
  assert.equal(bom.readOnly, undefined)
  assert.equal((await put({ path: 'bom.md', content: bom.content + 'more\n', baseHash: bom.hash })).status, 200)
  assert.deepEqual([...(await fs.readFile(path.join(dir, 'bom.md'))).subarray(0, 3)], [0xef, 0xbb, 0xbf])
})

test('a file at the size limit can be saved, and one past it cannot', async () => {
  const limit = 8 * 1024 * 1024
  await fs.writeFile(path.join(dir, 'big.md'), 'a'.repeat(limit))
  const { body: big } = await j('/api/file?path=big.md')
  const edited = await put({ path: 'big.md', content: 'b' + '\n'.repeat(limit - 1), baseHash: big.hash })
  assert.equal(edited.status, 200)
  const over = await put({ path: 'big.md', content: 'c'.repeat(limit + 1), baseHash: edited.body.hash })
  assert.equal(over.status, 413)
})

test('the 51st selection waiting for the chat is refused, and none is dropped', async () => {
  const before = (await j('/api/state')).body
  const waiting = async () => (await post('/api/quote', { text: 'probe', mode: 'clipboard' })).body.queued
  const room = 50 - (await waiting())
  for (let n = 0; n < room; n++) assert.equal((await post('/api/quote', { text: `q${n}`, source: 'a.md' })).status, 200)
  const full = await post('/api/quote', { text: 'one too many', source: 'a.md' })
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
