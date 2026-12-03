// Local bridge CLI entry point.
// Listens on 127.0.0.1 only. Serves the built editor, reads/writes HTML files
// with conflict detection, pushes external changes over SSE, and keeps a queue of
// selection quotes that the Claude Code mod drains into the main prompt box.
//
//   --keep-alive     attach to an existing bridge, or relay if Preview moves us
import fsSync from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { HOST, KEEP_ALIVE, PORT, PREVIEW_ARM_MS, tokenFile } from './config.mjs'
import { writeTokenFile } from './auth.mjs'
import { handle } from './app.mjs'
import { stopLegacyBridge } from './legacy-bridge.mjs'
import { send } from './http.mjs'
import { startRelay } from './relay.mjs'
import { startPreview } from './preview.mjs'
import { BRIDGE_ENV_PREFIX, BRIDGE_TOKEN_HEADER, BRIDGE_WRITE_HEADER } from './product.mjs'
import { getRoot, state } from './store.mjs'

// Already running (the mod owns the port): join it instead of exiting, so the
// Preview pane keeps a live process and gets a fresh preview-arm window.
async function attachExisting() {
  const tok = (await fsp.readFile(tokenFile(), 'utf8').catch(() => '')).trim()
  if (tok) {
    const headers = { 'content-type': 'application/json', [BRIDGE_WRITE_HEADER]: '1', [BRIDGE_TOKEN_HEADER]: tok }
    await fetch(`http://${HOST}:${PORT}/api/root`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ root: getRoot() }),
    }).catch(() => {})
    await fetch(`http://${HOST}:${PORT}/api/preview-arm`, { method: 'POST', headers, body: '{}' }).catch(() => {})
  }
  console.log(`${BRIDGE_ENV_PREFIX}_ATTACHED http://${HOST}:${PORT} root=${getRoot()}`)
  const timer = setInterval(async () => {
    const alive = await fetch(`http://${HOST}:${PORT}/`).then((r) => r.status < 500, () => false)
    if (!alive) {
      clearInterval(timer)
      start()
    }
  }, 3000)
}

export function start() {
  const assignedPort = Number(process.env.PORT || 0)
  if (KEEP_ALIVE && assignedPort && assignedPort !== PORT) return startRelay(assignedPort)
  const server = http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (!res.headersSent) send(res, e.status || 500, { error: e.message, ...(e.extra || {}) })
      else res.end()
    })
  })
  // A bridge under an earlier product name gets the port taken from it once; see
  // legacy-bridge.mjs. Any other holder is left alone.
  let triedLegacy = false
  const listen = () => server.listen(PORT, HOST)
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      if (!triedLegacy) {
        triedLegacy = true
        stopLegacyBridge(PORT, process.env.HOME || os.homedir()).then(
          (stopped) => (stopped ? listen() : server.emit('error', e)),
          () => server.emit('error', e),
        )
        return
      }
      if (KEEP_ALIVE) {
        void attachExisting()
        return
      }
      console.log(`${BRIDGE_ENV_PREFIX}_ALREADY_RUNNING http://${HOST}:${PORT}`)
      process.exit(0)
    }
    throw e
  })
  server.on('listening', async () => {
    await startPreview()
    if (KEEP_ALIVE) state.previewArmUntil = Date.now() + PREVIEW_ARM_MS
    // only the server that owns the port writes the token file
    writeTokenFile().then(
      () => console.log(`${BRIDGE_ENV_PREFIX}_READY http://${HOST}:${PORT} root=${getRoot()}`),
      (e) => {
        console.error(`${BRIDGE_ENV_PREFIX}_TOKEN_FAILED ${e.message}`)
        process.exit(1)
      },
    )
  })
  listen()
  return server
}

// Start only when run as a script. Compare real paths: a global install or a
// symlinked checkout reaches this file through a link.
function isEntryPoint() {
  const argv = process.argv[1]
  if (!argv) return false
  const self = fileURLToPath(import.meta.url)
  try {
    return fsSync.realpathSync(argv) === fsSync.realpathSync(self)
  } catch {
    return path.resolve(argv) === self
  }
}

if (isEntryPoint()) start()
