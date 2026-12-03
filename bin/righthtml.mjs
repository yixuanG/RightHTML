#!/usr/bin/env node
import { PRODUCT_SLUG, PRODUCT_VERSION } from '../server/product.mjs'

const [command] = process.argv.slice(2)
const usage = `Usage: ${PRODUCT_SLUG} <command>

  start      Start the local editor bridge
  mcp        Run the MCP adapter over stdio
  install    Set up RightHTML for the agent apps found here (see install --help)
  uninstall  Remove it from them (takes the same flags as install)
  --help     Show this help
  --version  Show the version`

switch (command) {
  case 'start': {
    const { start } = await import('../server/index.mjs')
    start()
    break
  }
  case 'mcp':
    await import('../adapters/mcp/server.mjs')
    break
  case 'install':
    process.argv.splice(2, 1)
    await import('../scripts/install.mjs')
    break
  case 'uninstall':
    process.argv.splice(2, 1, '--uninstall')
    await import('../scripts/install.mjs')
    break
  case '--version':
    console.log(PRODUCT_VERSION)
    break
  case undefined:
  case '--help':
  case '-h':
    console.log(usage)
    break
  default:
    console.error(`Unknown command: ${command}. Run ${PRODUCT_SLUG} --help.`)
    process.exitCode = 1
}
