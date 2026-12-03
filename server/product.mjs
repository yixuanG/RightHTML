// Shared identity for the bridge, MCP adapter and harness installers.
import pkg from '../package.json' with { type: 'json' }
import { legacyBridgeEnvs } from '../mod/hooks/bridge-env.mjs'

export const PRODUCT_SLUG = pkg.name
export const PRODUCT_VERSION = pkg.version
export const CLAUDE_HOME_DIR = '.claude'
export const BRIDGE_CONFIG_DIR = `.${PRODUCT_SLUG}`
export const BRIDGE_CONFIG_FILE = 'config.json'
export const BRIDGE_ENV_PREFIX = PRODUCT_SLUG.toUpperCase()
export const BRIDGE_ENV = {
  port: `${BRIDGE_ENV_PREFIX}_PORT`,
  root: `${BRIDGE_ENV_PREFIX}_ROOT`,
  token: `${BRIDGE_ENV_PREFIX}_TOKEN`,
  previewPort: `${BRIDGE_ENV_PREFIX}_PREVIEW_PORT`,
}
export const BRIDGE_WRITE_HEADER = `x-${PRODUCT_SLUG}`
export const BRIDGE_TOKEN_HEADER = `${BRIDGE_WRITE_HEADER}-token`
export const BRIDGE_TOKEN_FILE_PREFIX = 'token-'
export const bridgeCookie = (port) => `rh_${port}`

// RightHTML has no earlier product names. The list stays so the shared installer
// and bridge code (forked from RightMD) keep one shape.
export const LEGACY_PRODUCTS = []
export const LEGACY_PRODUCT_SLUGS = LEGACY_PRODUCTS.map(({ slug }) => slug)

export function readBridgeEnv(name, env = process.env) {
  return [name, ...legacyBridgeEnvs(name)].map((key) => env[key]).find((value) => value !== undefined)
}
