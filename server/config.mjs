// Every knob the server reads from the environment, in one place.
// Nothing else in the server should touch process.env directly.
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BRIDGE_CONFIG_DIR, BRIDGE_ENV, BRIDGE_TOKEN_FILE_PREFIX, bridgeCookie, readBridgeEnv } from './product.mjs'

export const HERE = path.dirname(fileURLToPath(import.meta.url))
export const DIST = path.resolve(HERE, '../web/dist')

export const HOST = '127.0.0.1'
export const PORT = Number(readBridgeEnv(BRIDGE_ENV.port) || 4527)
export const ROOT = path.resolve(readBridgeEnv(BRIDGE_ENV.root) || process.cwd())
export const TOKEN = readBridgeEnv(BRIDGE_ENV.token) || ''

// Desktop Preview may hand us its own PORT and pass --keep-alive; see relay.mjs.
export const KEEP_ALIVE = process.argv.includes('--keep-alive')

export const DOC_EXT = new Set(['.html', '.htm'])
export const PREVIEW_PORT = Number(readBridgeEnv(BRIDGE_ENV.previewPort) || PORT + 2)
export const MAX_BYTES = 8 * 1024 * 1024
// A write we made ourselves must not echo back as an external change.
export const SELF_WRITE_TTL = 15_000

// One cookie name per listening port, so the bridge (4527) and a relay (4528)
// never overwrite each other's session.
export const COOKIE = bridgeCookie(PORT)
export const PREVIEW_ARM_MS = 15_000
export const OPEN_TICKET_MS = 5 * 60_000
export const QUOTE_TTL = 24 * 60 * 60_000
export const QUOTE_LIMIT = 50
export const COMPOSER_POLL_TTL = 3_000

export const tokenFile = (port = PORT, home = process.env.HOME || os.homedir()) =>
  path.join(home, BRIDGE_CONFIG_DIR, `${BRIDGE_TOKEN_FILE_PREFIX}${port}`)
