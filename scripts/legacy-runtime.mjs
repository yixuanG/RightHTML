// Runtime folders of the earlier product names (see LEGACY_PRODUCTS):
//   - their config.json carries over to ~/.righthtml when that has none yet
//   - a bridge still running under an old name is stopped, and its token file goes;
//     while something else still holds that port the token stays, so a later run
//     can still take the port over
//   - the folder itself goes only when nothing else is left in it
// A folder that is the current one under another name (a link either way, or the
// same directory) is the current folder: it and its config.json stay.
import fs from 'node:fs/promises'
import path from 'node:path'

import { currentBridgeHolds, portHeld, stopLegacyBridge } from '../server/legacy-bridge.mjs'
import { BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE, BRIDGE_TOKEN_FILE_PREFIX, LEGACY_PRODUCTS } from '../server/product.mjs'

const ignoreMissing = (error) => {
  if (error.code !== 'ENOENT') throw error
}
const tokenPort = (name) => {
  const port = name.slice(BRIDGE_TOKEN_FILE_PREFIX.length)
  // a number that is not a port names no bridge; the file is left alone
  return name.startsWith(BRIDGE_TOKEN_FILE_PREFIX) && /^\d{1,5}$/.test(port) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : 0
}

async function readObject(file) {
  const stat = await fs.lstat(file).catch(ignoreMissing)
  if (!stat?.isFile()) return null
  try {
    const value = JSON.parse(await fs.readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

// The directory a path ends at, followed through links: its real path and dev/inode.
async function identity(dir) {
  const [real, stat] = await Promise.all([fs.realpath(dir).catch(() => null), fs.stat(dir).catch(() => null)])
  return real && stat?.isDirectory() ? { real, dev: stat.dev, ino: stat.ino } : null
}
const same = (a, b) => !!a && !!b && (a.real === b.real || (a.dev === b.dev && a.ino === b.ino))

async function carryConfig(home) {
  const target = path.join(home, BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE)
  if (await fs.lstat(target).then(() => true, () => false)) return
  const current = await identity(path.dirname(target))
  for (const product of LEGACY_PRODUCTS) {
    const dir = path.join(home, product.runtimeDir)
    if (same(current, await identity(dir))) continue
    const config = await readObject(path.join(dir, BRIDGE_CONFIG_FILE))
    if (!config) continue
    await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await fs.writeFile(target, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx' }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    return
  }
}

async function removeRuntime(home, product, currentDir, { log, ...probes }) {
  const dir = path.join(home, product.runtimeDir)
  // A link is not followed into, whatever it points at.
  const stat = await fs.lstat(dir).catch(ignoreMissing)
  if (!stat?.isDirectory()) return
  const aliased = same(currentDir, await identity(dir))

  let entries = await fs.readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const port = entry.isFile() ? tokenPort(entry.name) : 0
    if (!port) continue
    const stopped = await stopLegacyBridge(port, home, [product], probes)
    // The old token is the only key to a bridge still on that port. It goes when the
    // takeover worked, when the port is free, or (in a folder of its own) when the
    // current bridge is the one holding it.
    if (stopped || !(await portHeld(port))) {
      await fs.unlink(path.join(dir, entry.name)).catch(ignoreMissing)
      continue
    }
    // In the current folder under another name this file may be the current token.
    const current = await currentBridgeHolds(port, home)
    if (current && !aliased) {
      await fs.unlink(path.join(dir, entry.name)).catch(ignoreMissing)
      continue
    }
    if (!current) {
      log(`An earlier bridge on port ${port} could not be stopped; ${path.join(dir, entry.name)} is kept for the next try.`)
    }
  }
  if (aliased) return

  entries = await fs.readdir(dir, { withFileTypes: true })
  if (!entries.every((entry) => entry.isFile() && entry.name === BRIDGE_CONFIG_FILE)) return
  // A config that cannot be read was not carried over: leave it for its owner. A
  // readable one holds only paths the installer wrote, and goes with its folder.
  if (entries.length && !(await readObject(path.join(dir, BRIDGE_CONFIG_FILE)))) return
  for (const { name } of entries) await fs.unlink(path.join(dir, name)).catch(ignoreMissing)
  await fs.rmdir(dir).catch((error) => {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY') throw error
  })
}

// `find` and `started` stand in for the system's answers in tests (see stopLegacyBridge).
export async function migrateLegacyRuntime(home, { uninstall = false, log = console.log, ...probes } = {}) {
  if (!uninstall) await carryConfig(home)
  const current = await identity(path.join(home, BRIDGE_CONFIG_DIR))
  for (const product of LEGACY_PRODUCTS) await removeRuntime(home, product, current, { log, ...probes })
}
