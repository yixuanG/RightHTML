import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

import { HOST, PORT, ROOT, tokenFile } from '../../server/config.mjs'
import { stopLegacyBridge } from '../../server/legacy-bridge.mjs'
import { BRIDGE_ENV, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER } from '../../server/product.mjs'

export const origin = `http://${HOST}:${PORT}`
const entry = fileURLToPath(new URL('../../server/index.mjs', import.meta.url))
const healthPath = '/api/health'
const readToken = async () => (await fs.readFile(tokenFile(), 'utf8').catch((error) => {
  if (error.code !== 'ENOENT') throw error
  return ''
})).trim()

function send(path, token, body, timeout = 4000) {
  const headers = { [BRIDGE_TOKEN_HEADER]: token }
  if (body !== undefined) {
    headers[BRIDGE_WRITE_HEADER] = '1'
    headers['content-type'] = 'application/json'
  }
  return fetch(origin + path, {
    headers,
    method: body === undefined ? 'GET' : 'POST',
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  })
}

// The bridge's stderr goes to a file next to its token, so a bridge that dies while
// starting (a missing module, a bad Node.js) can say why instead of timing out.
const logFile = () => path.join(path.dirname(tokenFile()), `bridge-${PORT}.log`)

async function startBridge() {
  const log = logFile()
  await fs.mkdir(path.dirname(log), { recursive: true, mode: 0o700 })
  const fd = fsSync.openSync(log, 'w', 0o600)
  let child
  try {
    child = spawn(process.execPath, [entry], {
      cwd: ROOT,
      env: { ...process.env, [BRIDGE_ENV.port]: String(PORT), [BRIDGE_ENV.root]: ROOT },
      detached: true,
      stdio: ['ignore', 'ignore', fd],
    })
  } finally {
    fsSync.closeSync(fd)
  }
  await once(child, 'spawn')
  const exit = { code: undefined }
  child.once('exit', (code, signal) => { exit.code = code ?? signal })
  child.unref()
  return exit
}

async function startFailure(exit) {
  const text = await fs.readFile(logFile(), 'utf8').catch(() => '')
  // the thrown error's own line, not the stack under it; else the last lines
  const lines = text.trim().split('\n').filter(Boolean)
  const thrown = lines.find((line) => /^(?:\w+)?Error\b/.test(line))
  const why = thrown ?? lines.slice(-5).join('\n')
  return new Error(
    `The editor bridge (${entry}) exited with ${exit.code} before it was ready` +
      (why ? `:\n${why}` : '') +
      `\nIts log is ${logFile()}.`,
  )
}

export async function ensureBridge() {
  let launched = null
  let triedLegacy = false
  let deadline = Date.now() + 4000
  while (Date.now() < deadline) {
    const token = await readToken()
    const res = await send(healthPath, token, undefined, 800).catch((error) => {
      if (error.cause?.code === 'ECONNREFUSED') return null
      throw new Error(`Could not reach the editor bridge at ${origin}: ${error.cause?.message ?? error.message}`)
    })
    if (res) {
      const health = await res.json().catch(() => null)
      if (res.ok && health?.ok === true && Number.isInteger(health.pid) && typeof health.root === 'string') {
        return bridgeRequest(token)
      }
      if (res.status !== 401 || health?.error !== 'session token required') {
        throw new Error(`Another service answered at ${origin} (HTTP ${res.status})`)
      }
      // A bridge under an earlier product name takes none of this name's tokens.
      if (!triedLegacy) {
        triedLegacy = true
        if (await stopLegacyBridge(PORT, process.env.HOME || os.homedir())) {
          deadline = Date.now() + 4000
          continue
        }
      }
    } else if (!launched) {
      launched = await startBridge()
    } else if (launched.code !== undefined) {
      throw await startFailure(launched)
    }
    await delay(80)
  }
  throw new Error(`The editor bridge at ${origin} did not become ready with the token from ${tokenFile()}`)
}

function bridgeRequest(token) {
  return async (path, body) => {
    let res = await send(path, token, body)
    if (res.status === 401) {
      const refreshed = await readToken()
      if (refreshed && token !== refreshed) {
        await res.body?.cancel()
        token = refreshed
        res = await send(path, token, body)
      }
    }
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new Error(data?.error || `Editor bridge returned HTTP ${res.status}`)
    return data
  }
}
