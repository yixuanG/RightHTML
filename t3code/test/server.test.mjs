import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { createServerCore, hashOf } from '../src/server/main.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIST_SERVER = path.resolve(HERE, '..', 'dist', 'server.mjs')

async function makeTempDir(prefix = 'righthtml-t3-srv-') {
  return fsp.mkdtemp(path.join(os.tmpdir(), prefix))
}

function rawGet(port, urlPath, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method: 'GET', headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('listFiles, readFile, writeFile, conflict check, force write, and mode preservation', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const fileA = path.join(dir, 'index.html')
    await fsp.writeFile(fileA, '<!doctype html><html><body><h1>Hello</h1></body></html>\n', { mode: 0o600 })
    await fsp.chmod(fileA, 0o600)
    await fsp.mkdir(path.join(dir, 'pages'))
    await fsp.writeFile(path.join(dir, 'pages', 'about.htm'), '<p>About</p>\n')
    await fsp.mkdir(path.join(dir, 'node_modules'))
    await fsp.writeFile(path.join(dir, 'node_modules', 'ignore.html'), '<p>skip</p>')
    await fsp.writeFile(path.join(dir, 'notes.md'), '# Ignore md')

    const listed = await core.handlers.listFiles({ root: dir })
    assert.deepEqual(
      listed.files.map((f) => f.rel).sort(),
      ['index.html', 'pages/about.htm'],
    )

    const read1 = await core.handlers.readFile({ root: dir, path: 'index.html' })
    assert.equal(read1.content, '<!doctype html><html><body><h1>Hello</h1></body></html>\n')
    assert.equal(read1.rel, 'index.html')
    assert.equal(read1.hash, hashOf(read1.content))

    // Valid write with matching baseHash preserves 0600 permissions
    const updated = '<!doctype html><html><body><h1>Updated</h1></body></html>\n'
    const w1 = await core.handlers.writeFile({
      root: dir,
      path: 'index.html',
      content: updated,
      baseHash: read1.hash,
    })
    assert.equal(w1.ok, true)
    assert.equal(w1.hash, hashOf(updated))
    assert.equal((await fsp.stat(fileA)).mode & 0o777, 0o600)

    // External edit -> stale baseHash triggers conflict
    const agentEdit = '<!doctype html><html><body><h1>Agent</h1></body></html>\n'
    await fsp.writeFile(fileA, agentEdit)
    const w2 = await core.handlers.writeFile({
      root: dir,
      path: 'index.html',
      content: '<!doctype html><html><body><h1>Mine</h1></body></html>\n',
      baseHash: w1.hash,
    })
    assert.equal(w2.ok, false)
    assert.equal(w2.conflict, true)
    assert.equal(w2.diskContent, agentEdit)
    assert.equal(w2.diskHash, hashOf(agentEdit))

    // Force overwrite succeeds
    const mine = '<!doctype html><html><body><h1>Mine</h1></body></html>\n'
    const w3 = await core.handlers.writeFile({
      root: dir,
      path: 'index.html',
      content: mine,
      baseHash: w1.hash,
      force: true,
    })
    assert.equal(w3.ok, true)
    assert.equal(await fsp.readFile(fileA, 'utf8'), mine)
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('symlink smuggling, dangling creates, and workspace escapes are refused; createFile writes starter HTML', async () => {
  const dir = await makeTempDir()
  const outside = await makeTempDir()
  const core = createServerCore()
  try {
    const secret = path.join(dir, 'secret.env')
    await fsp.writeFile(secret, 'TOKEN=1')
    await fsp.symlink(secret, path.join(dir, 'smuggle.html'))
    await fsp.symlink(path.join(dir, 'missing.html'), path.join(dir, 'dangling.html'))
    await fsp.symlink(outside, path.join(dir, 'sym-out'))

    await assert.rejects(() => core.handlers.readFile({ root: dir, path: 'smuggle.html' }), /invalid HTML/)
    await assert.rejects(() => core.handlers.createFile({ root: dir, path: 'dangling.html' }), /unresolved file symlink/)
    await assert.rejects(() => core.handlers.createFile({ root: dir, path: '../escape.html' }), /outside workspace root/)
    await assert.rejects(() => core.handlers.createFile({ root: dir, path: path.join(outside, 'abs.html') }), /outside workspace root/)
    await assert.rejects(() => core.handlers.createFile({ root: dir, path: 'sym-out/evil.html' }), /outside workspace root/)

    const created = await core.handlers.createFile({ root: dir, path: 'docs/new-page.html' })
    assert.equal(created.created, true)
    assert.equal(created.rel, 'docs/new-page.html')
    const starter = await fsp.readFile(path.join(dir, 'docs', 'new-page.html'), 'utf8')
    assert.match(starter, /<!doctype html>/i)
    assert.match(starter, /<h1>new-page<\/h1>/)
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
    await fsp.rm(outside, { recursive: true, force: true })
  }
})

test('non-UTF-8 HTML opens read-only and refuses writes', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    await fsp.writeFile(path.join(dir, 'gbk.html'), Buffer.from([0xff, 0xfe, 0x3c, 0x70, 0x3e]))
    const res = await core.handlers.readFile({ root: dir, path: 'gbk.html' })
    assert.equal(res.readOnly, 'encoding')
    const w = await core.handlers.writeFile({ root: dir, path: 'gbk.html', content: '<p>ok</p>', force: true })
    assert.equal(w.ok, false)
    assert.equal(w.readOnly, 'encoding')
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('chunked write (>150 KB) and chunked read (>2.4 MB) round-trip cleanly', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const target = path.join(dir, 'big.html')
    await fsp.writeFile(target, '<p>Start</p>\n')
    const r0 = await core.handlers.readFile({ root: dir, path: 'big.html' })

    const bigHtml = `<!doctype html><html><body>${'<p>The quick brown fox jumps over the lazy dog 1234567890.</p>\n'.repeat(45_000)}</body></html>\n`
    const chunkSize = 150_000
    const parts = []
    for (let i = 0; i < bigHtml.length; i += chunkSize) parts.push(bigHtml.slice(i, i + chunkSize))

    const { uploadId } = core.handlers.writeBegin({
      root: dir,
      path: 'big.html',
      baseHash: r0.hash,
      totalChunks: parts.length,
    })
    for (let i = 0; i < parts.length; i++) {
      const ack = core.handlers.writeChunk({ uploadId, index: i, data: parts[i] })
      assert.equal(ack.received, i + 1)
    }
    const committed = await core.handlers.writeCommit({ uploadId })
    assert.equal(committed.ok, true)
    assert.equal(committed.hash, hashOf(bigHtml))

    const r1 = await core.handlers.readFile({ root: dir, path: 'big.html' })
    assert.equal(r1.chunked, true)
    let assembled = ''
    let offset = 0
    while (true) {
      const piece = core.handlers.readChunk({ readId: r1.readId, offset, length: 900_000 })
      assembled += piece.chunk
      offset += piece.chunk.length
      if (piece.done) break
    }
    assert.equal(assembled, bigHtml)
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('on-demand preview starts lazily, isolates capabilities per site root, enforces fresh nonces & Host check, and closes when idle', async () => {
  const projA = await makeTempDir('rht-projA-')
  const projB = await makeTempDir('rht-projB-')
  const core = createServerCore({ leaseTtlMs: 2000, idleCloseMs: 120 })
  try {
    const htmlA = '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=evil.html"><link rel="stylesheet" href="/style.css"></head><body><h1>Project A</h1></body></html>'
    await fsp.writeFile(path.join(projA, 'index.html'), htmlA)
    await fsp.writeFile(path.join(projA, 'style.css'), 'body { background: url("/bg.png"); }')
    await fsp.writeFile(path.join(projB, 'secret.html'), '<!doctype html><body>Secret B</body>')
    await fsp.symlink(path.join(projB, 'secret.html'), path.join(projA, 'escape.html'))

    // Before acquiring any preview, NO TCP port is open
    const p0 = core.handlers.ping()
    assert.equal(p0.previewActive, false)
    assert.equal(p0.previewPort, 0)

    // Acquire preview for Project A
    const acqA = await core.handlers.previewAcquire({ root: projA, path: 'index.html' })
    assert.ok(acqA.port > 0)
    assert.ok(acqA.previewUrl.startsWith(`http://127.0.0.1:${acqA.port}/`))
    assert.ok(acqA.leaseId)

    const p1 = core.handlers.ping()
    assert.equal(p1.previewActive, true)
    assert.equal(p1.previewPort, acqA.port)

    // Top-level instrumented HTML with __rhns=1 has fresh per-response nonce, runtime tag, frame-ancestors t3code:, and neutralized meta refresh
    const u1 = new URL(acqA.previewUrl)
    u1.searchParams.set('__rh', 'load1')
    u1.searchParams.set('__rhns', '1')
    const r1 = await fetch(u1)
    assert.equal(r1.status, 200)
    const csp1 = r1.headers.get('content-security-policy') || ''
    assert.match(csp1, /frame-ancestors t3code: t3code-dev:/)
    const m1 = /script-src 'nonce-([^']+)'/.exec(csp1)
    assert.ok(m1, `missing script-src nonce in ${csp1}`)
    const body1 = await r1.text()
    assert.ok(body1.includes(`nonce="${m1[1]}"`))
    assert.ok(body1.includes('data-rh-noscript'))
    assert.ok(body1.includes('data-rh-load="load1"'))
    assert.ok(body1.includes('x-rh-refresh'))
    assert.ok(body1.includes(`href="${acqA.previewRoot}/style.css"`))

    // Second request produces a distinct cryptographic nonce (not cached!)
    const r2 = await fetch(u1)
    const m2 = /script-src 'nonce-([^']+)'/.exec(r2.headers.get('content-security-policy') || '')
    assert.ok(m2 && m2[1] !== m1[1], 'nonce must be fresh per response')

    // Embedded runtime.js is served under capability
    const cap = u1.pathname.split('/')[1]
    const rt = await fetch(`http://127.0.0.1:${acqA.port}/${cap}/__rh/runtime.js`)
    assert.equal(rt.status, 200)
    assert.ok((await rt.text()).includes('__rhRuntime'))

    // CSS root-relative URLs are rebased under capability
    const cssRes = await fetch(`http://127.0.0.1:${acqA.port}${acqA.previewRoot}/style.css`)
    assert.equal(cssRes.status, 200)
    assert.ok((await cssRes.text()).includes(`url("${acqA.previewRoot}/bg.png")`))

    // Project A's capability CANNOT read Project B (direct path OR symlink inside A!)
    const realB = await fsp.realpath(path.join(projB, 'secret.html'))
    const crossDirect = await fetch(`http://127.0.0.1:${acqA.port}/${cap}/f${realB}`)
    assert.equal(crossDirect.status, 404)
    const crossSym = await fetch(`http://127.0.0.1:${acqA.port}${acqA.previewRoot}/escape.html`)
    assert.equal(crossSym.status, 404)

    // Bad Host header is rejected with 403, POST rejected with 405
    const badHost = await rawGet(acqA.port, u1.pathname, { Host: 'evil.com' })
    assert.equal(badHost.status, 403)
    const postRes = await fetch(u1, { method: 'POST' })
    assert.equal(postRes.status, 405)

    // Release lease -> ephemeral listener shuts down automatically after idleCloseMs
    const rel = core.handlers.previewRelease({ leaseId: acqA.leaseId })
    assert.equal(rel.activeLeases, 0)
    await new Promise((r) => setTimeout(r, 220))
    const p2 = core.handlers.ping()
    assert.equal(p2.previewActive, false)
    assert.equal(p2.previewPort, 0)
    await assert.rejects(() => fetch(u1))

    // pollEvents with the expired leaseId wakes immediately (no 28s hang) and reports leaseValid: false, previewActive: false
    const t0 = Date.now()
    const expiredPoll = await core.handlers.pollEvents({ cursor: 0, leaseId: acqA.leaseId, timeoutMs: 10_000 })
    assert.ok(Date.now() - t0 < 500, 'expired lease pollEvents must return immediately')
    assert.equal(expiredPoll.leaseValid, false)
    assert.equal(expiredPoll.previewActive, false)

    // Re-acquiring restarts an ephemeral listener with a fresh live capability URL
    const acqA2 = await core.handlers.previewAcquire({ root: projA, path: 'index.html' })
    assert.ok(acqA2.port > 0)
    const u2 = new URL(acqA2.previewUrl)
    u2.searchParams.set('__rh', 'load2')
    const r3 = await fetch(u2)
    assert.equal(r3.status, 200)
  } finally {
    core.dispose()
    await fsp.rm(projA, { recursive: true, force: true })
    await fsp.rm(projB, { recursive: true, force: true })
  }
})

test('fs.watch + pollEvents wakes immediately on external edit and suppresses self writes', async () => {
  const dir = await makeTempDir()
  const core = createServerCore()
  try {
    const file = path.join(dir, 'live.html')
    await fsp.writeFile(file, '<p>Hello</p>\n')
    const r0 = await core.handlers.readFile({ root: dir, path: 'live.html' })

    const selfW = await core.handlers.writeFile({
      root: dir,
      path: 'live.html',
      content: '<p>Hello self</p>\n',
      baseHash: r0.hash,
    })
    assert.equal(selfW.ok, true)
    const selfPoll = await core.handlers.pollEvents({ cursor: 0, paths: [file], timeoutMs: 450 })
    assert.equal(selfPoll.events.length, 0)

    const pollPromise = core.handlers.pollEvents({ cursor: selfPoll.cursor, paths: [file], timeoutMs: 5000 })
    setTimeout(() => {
      fs.writeFileSync(file, '<p>Hello from AI</p>\n')
    }, 80)
    const res = await pollPromise
    assert.equal(res.events.length, 1)
    assert.equal(res.events[0].type, 'file-changed')
    assert.equal(res.events[0].content, '<p>Hello from AI</p>\n')
    assert.equal(res.events[0].hash, hashOf('<p>Hello from AI</p>\n'))

    // Writing after unwatch must NOT leak/re-register a directory watcher
    core.handlers.unwatch({ path: file })
    assert.equal(core.handlers.ping().watchedCount, 0)
    const afterUnwatch = await core.handlers.writeFile({
      root: dir,
      path: 'live.html',
      content: '<p>Flushed after close</p>\n',
      baseHash: res.events[0].hash,
    })
    assert.equal(afterUnwatch.ok, true)
    assert.equal(core.handlers.ping().watchedCount, 0)
  } finally {
    core.dispose()
    await fsp.rm(dir, { recursive: true, force: true })
  }
})

test('bundled dist/server.mjs runs inside real t3code-extensions t3xCreateServerHost from an isolated dir with zero node_modules', async () => {
  const hostModPath = '/Users/mac/t3code-extensions/host/server.mjs'
  if (!fs.existsSync(hostModPath) || !fs.existsSync(DIST_SERVER)) return

  const { t3xCreateServerHost } = await import(hostModPath)
  const dir = await makeTempDir('righthtml-t3x-host-')
  const workDir = await makeTempDir('righthtml-t3x-work-')
  try {
    await fsp.writeFile(path.join(workDir, 'page.html'), '<!doctype html><html><body><h1>Via Socket</h1></body></html>\n')
    const code = await fsp.readFile(DIST_SERVER)
    const sha256 = crypto.createHash('sha256').update(code).digest('hex')
    await fsp.mkdir(path.join(dir, 'code', 'righthtml'), { recursive: true })
    await fsp.mkdir(path.join(dir, 'data', 'righthtml'), { recursive: true })
    const fileRel = `code/righthtml/${sha256}.mjs`
    await fsp.writeFile(path.join(dir, fileRel), code)
    await fsp.writeFile(
      path.join(dir, 'index.json'),
      JSON.stringify({ version: 1, lang: 'zh', extensions: [{ id: 'righthtml', version: '0.1.0', file: fileRel, sha256 }] }),
    )

    const host = t3xCreateServerHost({ dir, log: { info() {}, error() {} } })
    await host.start()
    const st = host.status()
    assert.equal(st.righthtml?.state, 'running', `server failed to start: ${JSON.stringify(st)}`)

    const rpcCall = (name, data) =>
      new Promise((resolve, reject) => {
        const sock = net.connect(path.join(dir, 'rpc.sock'))
        let buf = ''
        sock.setEncoding('utf8')
        sock.on('connect', () => sock.write(`${JSON.stringify({ ext: 'righthtml', name, data })}\n`))
        sock.on('data', (c) => {
          buf += c
          const nl = buf.indexOf('\n')
          if (nl >= 0) {
            sock.destroy()
            resolve(JSON.parse(buf.slice(0, nl)))
          }
        })
        sock.on('error', reject)
      })

    const ping = await rpcCall('ping', null)
    assert.equal(ping.ok, true)
    assert.equal(ping.result.lang, 'zh')
    assert.equal(ping.result.previewActive, false)

    const read = await rpcCall('readFile', { root: workDir, path: 'page.html' })
    assert.equal(read.ok, true)
    assert.ok(read.result.content.includes('Via Socket'))

    const prev = await rpcCall('previewAcquire', { root: workDir, path: 'page.html' })
    assert.equal(prev.ok, true)
    const u = new URL(prev.result.previewUrl)
    u.searchParams.set('__rh', 'sockload')
    u.searchParams.set('__rhns', '1')
    const htmlRes = await fetch(u)
    assert.equal(htmlRes.status, 200)
    const htmlBody = await htmlRes.text()
    assert.ok(htmlBody.includes('data-rh-loc='))
    assert.ok(htmlBody.includes('Via Socket'))

    const cap = u.pathname.split('/')[1]
    const rtRes = await fetch(`http://127.0.0.1:${prev.result.port}/${cap}/__rh/runtime.js`)
    assert.equal(rtRes.status, 200)
    assert.ok((await rtRes.text()).includes('__rhRuntime'))

    // Unload cleanly via empty index -> stops preview server too
    await fsp.writeFile(path.join(dir, 'index.json'), JSON.stringify({ version: 1, lang: 'zh', extensions: [] }))
    await host.reload()
    assert.deepEqual(host.status(), {})
    await assert.rejects(() => fetch(u))
  } finally {
    await fsp.rm(dir, { recursive: true, force: true })
    await fsp.rm(workDir, { recursive: true, force: true })
  }
})
