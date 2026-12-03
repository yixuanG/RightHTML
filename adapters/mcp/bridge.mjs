import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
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

async function startBridge() {
  const child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: { ...process.env, [BRIDGE_ENV.port]: String(PORT), [BRIDGE_ENV.root]: ROOT },
    detached: true,
    stdio: 'ignore',
  })
  await once(child, 'spawn')
  child.unref()
}

export async function ensureBridge() {
  let launched = false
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
      await startBridge()
      launched = true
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
