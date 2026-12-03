// A bridge started under an earlier product name (see LEGACY_PRODUCTS) can still
// hold the port after an upgrade. It answers only its own token header, so this
// bridge, the MCP adapter and the installers cannot use it. One that proves it is
// ours, by accepting the token from its own runtime folder, is stopped so the
// current bridge can take the port.
//
// What a server says about itself is not trusted. The pid it names is signaled only
// when the system reports that very process, owned by this user, listening on the
// loopback address the probe talked to, and it is still the same process (same
// start time) just before the signal. When the system cannot say, nothing is
// signaled.
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { constants } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { BRIDGE_CONFIG_DIR, BRIDGE_TOKEN_FILE_PREFIX, BRIDGE_TOKEN_HEADER, LEGACY_PRODUCTS } from './product.mjs'

const HOST = '127.0.0.1'
const TOKEN_MAX = 512

const health = (port, headers = {}, ms = 800) =>
  fetch(`http://${HOST}:${port}/api/health`, { headers, redirect: 'error', signal: AbortSignal.timeout(ms) }).catch(() => null)

// Whether anything accepts a connection on the loopback port. Only a refused
// connection says the port is free; a timeout or any other error counts as held.
export function portHeld(port, ms = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: HOST, port })
    const done = (held) => {
      socket.destroy()
      resolve(held)
    }
    socket.setTimeout(ms, () => done(true))
    socket.once('connect', () => done(true))
    socket.once('error', (error) => done(error.code !== 'ECONNREFUSED'))
  })
}

const run = (file, args) =>
  new Promise((resolve) => {
    execFile(file, args, { timeout: 3000 }, (error, stdout) => resolve(error ? '' : String(stdout)))
  })

const ownUid = () => (typeof process.getuid === 'function' ? process.getuid() : undefined)

// The user id that owns a process, from ps; undefined when ps cannot say.
async function processUid(pid) {
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    const out = (await run(ps, ['-o', 'uid=', '-p', String(pid)])).trim()
    if (/^\d+$/.test(out)) return Number(out)
  }
  return undefined
}

// When the process started, as ps prints it; '' when ps cannot say. Two reads that
// agree name the same process, not a new one that reused the pid.
export async function startTime(pid) {
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    const out = (await run(ps, ['-o', 'lstart=', '-p', String(pid)])).trim()
    if (out) return out
  }
  return ''
}

// The command line of a process, from ps; '' when ps cannot say.
export async function commandLine(pid) {
  for (const ps of ['ps', '/bin/ps', '/usr/bin/ps']) {
    const out = (await run(ps, ['-o', 'command=', '-p', String(pid)])).trim()
    if (out) return out
  }
  return ''
}

// Every earlier bridge was started as `node <checkout>/server/index.mjs`, or as
// `node index.mjs` from inside that folder.
const BRIDGE_COMMAND = /(?:^|[\s/\\])index\.mjs(?:\s|$)/
// ps prints a start time as "Sun Nov 29 10:15:59 2026"; anything else is no answer.
const START_TIME = /^[A-Za-z]{3} +[A-Za-z]{3} +\d{1,2} +\d\d:\d\d:\d\d +\d{4}$/

// The processes of this user that the system says listen on 127.0.0.1:<port>, the
// address the probe talks to. A wildcard or IPv6 listener, or another user's, does
// not count. Empty when no tool can answer.
export async function listeners(port, uid = ownUid()) {
  if (uid === undefined) return []
  const address = `${HOST}:${port}`
  // lsof lives in /usr/sbin on macOS, which a trimmed PATH leaves out
  for (const lsof of ['lsof', '/usr/sbin/lsof', '/usr/bin/lsof']) {
    const out = await run(lsof, ['-nP', '-a', '-u', String(uid), `-iTCP@${address}`, '-sTCP:LISTEN', '-Fpn'])
    const found = new Set()
    let pid = 0
    for (const line of out.split('\n')) {
      if (line.startsWith('p')) pid = /^p(\d+)$/.test(line) ? Number(line.slice(1)) : 0
      else if (line === `n${address}` && pid) found.add(pid)
    }
    if (found.size) return [...found]
  }
  // ss: State Recv-Q Send-Q Local Peer Process [uid:N ...]
  const found = []
  for (const row of (await run('ss', ['-H', '-ltnpe', `sport = :${port}`])).split('\n')) {
    const fields = row.trim().split(/\s+/)
    if (fields[3] !== address) continue
    const owner = row.match(/\buid:(\d+)/)?.[1]
    for (const [, pid] of row.matchAll(/pid=(\d+)/g)) {
      const owned = owner !== undefined ? Number(owner) : await processUid(Number(pid))
      if (owned === uid) found.push(Number(pid))
    }
  }
  return found
}

// A plain file of our own, opened once: a link could point the header at someone
// else's secret, and a check by name then a read by name could see two files.
export async function readToken(file) {
  const nofollow = constants.O_NOFOLLOW
  if (nofollow === undefined) {
    // no O_NOFOLLOW (Windows): the best this platform offers is a check by name
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile()) return ''
  }
  const handle = await fs.open(file, constants.O_RDONLY | (nofollow ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => null)
  if (!handle) return ''
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > TOKEN_MAX) return ''
    const uid = ownUid()
    if (uid !== undefined && stat.uid !== uid) return ''
    const buffer = Buffer.alloc(TOKEN_MAX + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return bytesRead > TOKEN_MAX ? '' : buffer.subarray(0, bytesRead).toString('utf8').trim()
  } catch {
    return ''
  } finally {
    await handle.close().catch(() => {})
  }
}

// Whether a bridge of the current name holds the port: it accepts the token from
// the current runtime folder. Then no earlier bridge can be there.
export async function currentBridgeHolds(port, home) {
  const token = await readToken(path.join(home, BRIDGE_CONFIG_DIR, `${BRIDGE_TOKEN_FILE_PREFIX}${port}`))
  if (!token) return false
  // a server that lets anyone in proves nothing by letting this token in
  const bare = await health(port)
  await bare?.body?.cancel()
  if (bare?.status !== 401) return false
  const res = await health(port, { [BRIDGE_TOKEN_HEADER]: token })
  const said = res?.ok ? await res.json().catch(() => null) : await res?.body?.cancel()
  return said?.ok === true
}

// An earlier bridge on the port, as { pid, started }, or null. It has to turn a
// request without its token away, accept the token from its own runtime folder, and
// name a pid that the system reports as the one listener on that port, running the
// bridge's own script.
async function legacyBridge(port, product, home, { find, started, command }) {
  const token = await readToken(path.join(home, product.runtimeDir, `${BRIDGE_TOKEN_FILE_PREFIX}${port}`))
  if (!token) return null
  const bare = await health(port)
  await bare?.body?.cancel()
  if (bare?.status !== 401) return null
  const res = await health(port, { [product.tokenHeader]: token })
  const said = res?.ok ? await res.json().catch(() => null) : await res?.body?.cancel()
  const pid = said?.ok === true ? said.pid : 0
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) return null
  if (!soleListener(await find(port), pid)) return null
  if (!BRIDGE_COMMAND.test(await command(pid))) return null
  const since = await started(pid)
  return START_TIME.test(since) ? { pid, started: since } : null
}

// A socket shared by several processes has no single owner to stop.
const soleListener = (pids, pid) => pids.length === 1 && pids[0] === pid

// Stops a bridge of one earlier product on that port; true once the port is free.
// `find`, `started` and `command` stand in for the system's answers in tests.
export async function stopLegacyBridge(port, home, products = LEGACY_PRODUCTS, probes = {}) {
  const { find = listeners, started = startTime, command = commandLine } = probes
  for (const product of products) {
    const found = await legacyBridge(port, product, home, { find, started, command })
    if (!found) continue
    // The same process, still the one listener, right before the signal.
    if (!soleListener(await find(port), found.pid)) continue
    if ((await started(found.pid)) !== found.started) continue
    try {
      process.kill(found.pid, 'SIGTERM')
    } catch (error) {
      // already gone is as good as stopped; anything else is not ours to stop
      if (error.code !== 'ESRCH') continue
    }
    const until = Date.now() + 4000
    while (Date.now() < until && (await portHeld(port, 300))) await delay(50)
    // free means the port refuses a connection, not that HTTP went quiet
    return !(await portHeld(port))
  }
  return false
}
