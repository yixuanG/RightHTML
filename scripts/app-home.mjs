// Where the installers register RightHTML from.
//
// The hosts keep absolute paths to server/index.mjs, adapters/mcp/server.mjs and the
// Claude marketplace folder. A git checkout or a global install stays where it is, so
// those paths hold. `npx righthtml install` runs the package from npm's cache (…/_npx/…),
// which npm may clean at any time; paths into it would stop working with no warning.
// So a package running from a cache is first copied to ~/.righthtml/app/<version>/ and
// registered from there.
//
// The copy is the package folder plus its runtime dependencies (package.json's
// `dependencies`, and theirs). Under npx those are not inside the package folder: npm
// hoists them next to it. So they are looked up the way Node.js would from where the
// package sits, and laid out in the copy's own node_modules so that Node.js finds the
// same ones from the copy (see copyDependencies). Build-time dependencies are left out:
// the editor ships prebuilt in web/dist.
//
// The rules for ~/.righthtml/app:
//
// 1. A version folder is immutable once complete. Complete means it holds MARKER (with
//    the version in it), written last. An install of a version already there reuses the
//    folder and copies nothing. A folder without the marker was not finished by this
//    installer: it is left as it is and the install stops (see rule 3).
// 2. A copy is staged under a name of this process's own (.staging-<version>-<pid>-<hex>)
//    and renamed into place. If another install put a complete folder there first, the
//    stage is discarded and that folder used. A complete folder is never moved or
//    deleted by an install of the same version, so nothing registered or running from
//    it loses its files. A stage left by a killed run is never cleaned up: a name is
//    no proof of what a folder holds.
// 3. Only entries that are real directories (not links) named exactly as a version and
//    holding our marker are ever removed. Anything else in the folder is never read
//    into, replaced or deleted. A version's path taken by anything that is not our
//    complete copy (a file, a link, a folder without our marker) stops the install.
// 4. An install never removes a version folder: an older one may be serving an open
//    editor, or be named by a host this run did not touch, and another install may be
//    registering it at that very moment. An uninstall removes them once no host names
//    any, and removes ~/.righthtml/app only if that leaves it empty.
// 5. The node registered must be durable as well: see durableNode.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { BRIDGE_CONFIG_DIR, PRODUCT_SLUG } from '../server/product.mjs'

export const APP_DIR = 'app'
export const MARKER = '.righthtml-complete'
export const appRoot = (home) => path.join(home, BRIDGE_CONFIG_DIR, APP_DIR)

// A version as a folder name: 1.2.3, 1.2.3-beta.1, 1.2.3+build
export const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

// What the copy leaves out: nothing in a published package, but a checkout run
// through `npx <folder>` would carry these.
const SKIP = new Set(['node_modules', '.git', '.scratch', MARKER])

// Whether `dir` is `parent` or inside it. A child named `..something` is inside.
const inside = (dir, parent) => {
  const rel = path.relative(parent, dir)
  return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`))
}
const real = (p) => {
  try {
    return fsSync.realpathSync(p)
  } catch {
    return p
  }
}

// npm's cache folders: the one this run was given (npm passes npm_config_cache to the
// scripts and binaries it starts), and the platform's default.
export function npmCaches({ env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const caches = []
  if (env.npm_config_cache) caches.push(path.resolve(env.npm_config_cache))
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    caches.push(path.join(local, 'npm-cache'))
  } else caches.push(path.join(home, '.npm'))
  return caches
}

// Whether a package folder (or a file) may be cleaned away under the hosts that point
// at it: a path with an `_npx` segment (npx and `npm exec` unpack there, whatever the
// cache's location), or one inside an npm cache folder. Paths are resolved first, and
// tested as written and as their real paths.
export function isEphemeral(dir, options = {}) {
  const resolved = path.resolve(dir)
  const forms = [...new Set([resolved, real(resolved)])]
  const caches = npmCaches(options).flatMap((cache) => [...new Set([path.resolve(cache), real(path.resolve(cache))])])
  return forms.some((p) => p.split(/[\\/]+/).includes('_npx') || caches.some((cache) => inside(p, cache)))
}

const MIN_NODE = [22, 12, 0]
export function nodeOk(version) {
  const v = String(version).trim().replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if ((v[i] || 0) !== MIN_NODE[i]) return (v[i] || 0) > MIN_NODE[i]
  }
  return true
}

// The node the hosts are given. The one running this, unless it sits in an npm cache
// (npm exec can put a node there): then the first node on PATH outside one that is new
// enough. With none, the install stops before changing anything.
export function durableNode({ execPath = process.execPath, env = process.env, home = os.homedir(), platform = process.platform } = {}) {
  const options = { env, home, platform }
  if (!isEphemeral(execPath, options)) return execPath
  const names = platform === 'win32' ? ['node.exe', 'node'] : ['node']
  for (const dir of (env.PATH || '').split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) continue
    for (const name of names) {
      const file = path.join(dir, name)
      try {
        fsSync.accessSync(file, fsSync.constants.X_OK)
        if (!fsSync.statSync(file).isFile()) continue
      } catch {
        continue
      }
      if (isEphemeral(file, options)) continue
      const r = spawnSync(file, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 10_000 })
      if (r.status === 0 && nodeOk(r.stdout)) return file
    }
  }
  throw new Error(
    `The Node.js running this install (${execPath}) is inside npm's cache, which npm may clean at any time, ` +
      'and there is no other Node.js 22.12 or newer on PATH to register instead. ' +
      'Install Node.js the regular way (nodejs.org, a package manager or nvm), then run the install again. Nothing was changed.',
  )
}

const missing = (error) => (error.code === 'ENOENT' ? null : Promise.reject(error))

// What stands at a version's path: nothing, our complete copy, or something else.
export async function appState(dir, version) {
  const st = await fs.lstat(dir).catch(missing)
  if (!st) return 'missing'
  if (!st.isDirectory()) return 'foreign'
  const marker = await fs.lstat(path.join(dir, MARKER)).catch(missing)
  if (marker) {
    if (!marker.isFile()) return 'foreign'
    return (await fs.readFile(path.join(dir, MARKER), 'utf8')).trim() === version ? 'complete' : 'foreign'
  }
  // No marker: nothing this installer finished. A stage gets its marker before it is
  // renamed in, so such a folder is someone else's, or a copy from before the marker
  // existed. Either way it may be in use, and it is left exactly as it is.
  return 'foreign'
}

// The folder itself: created (0700) when missing, never changed when it is there.
async function ensureRoot(root) {
  const st = await fs.stat(root).catch(missing)
  if (st && !st.isDirectory()) throw new Error(`${root} is not a folder. Move it elsewhere and run the install again. Nothing was changed.`)
  if (!st) await fs.mkdir(root, { recursive: true, mode: 0o700 })
}

// Copies the package at `source` to <home>/.righthtml/app/<version>/, or reuses the
// complete copy already there. Returns { target, reused }.
export async function stageApp({ source, home, version, hooks = {} }) {
  if (!VERSION.test(version)) throw new Error(`Not a version: ${version}`)
  const root = appRoot(home)
  const target = path.join(root, version)
  await ensureRoot(root)
  const state = await appState(target, version)
  if (state === 'complete') {
    await markInstalled(target)
    return { target, reused: true }
  }
  if (state === 'foreign') throw occupied(target)
  const staged = path.join(root, `.staging-${version}-${process.pid}-${randomBytes(4).toString('hex')}`)
  try {
    await fs.mkdir(staged, { mode: 0o700 })
    await fs.cp(source, staged, {
      recursive: true,
      dereference: true,
      filter: (from) => !SKIP.has(path.basename(from)) || path.resolve(from) === path.resolve(source),
    })
    await copyDependencies(source, staged)
    // last: the folder is complete only with it
    await fs.writeFile(path.join(staged, MARKER), `${version}\n`)
    await hooks.beforePlace?.()
    return { target, reused: !(await place(staged, target, version)) }
  } finally {
    await fs.rm(staged, { recursive: true, force: true })
  }
}

// The folder of package `name` as Node.js resolves it from `from`: the first
// node_modules/<name> with a package.json, walking up.
async function findPackage(name, from) {
  for (let dir = path.resolve(from); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name)
    if (await fs.stat(path.join(candidate, 'package.json')).then((st) => st.isFile(), () => false)) return real(candidate)
    if (path.dirname(dir) === dir) return null
  }
}

const readManifest = async (dir) => JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'))

// Copies the runtime dependencies of the package at `source` into `target`/node_modules.
// Each package goes to the highest node_modules where the name is free; when another
// version took it, it goes under the package that needs it. Either way the copy
// resolves each name to the same package the source does.
export async function copyDependencies(source, target) {
  const placed = new Map() // folder in the copy -> folder it was copied from
  const queue = [{ from: real(source), at: target }]
  while (queue.length) {
    const { from, at } = queue.shift()
    const manifest = await readManifest(from)
    for (const name of Object.keys({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      const found = await findPackage(name, from)
      if (!found) {
        if (manifest.optionalDependencies?.[name]) continue
        throw new Error(`${manifest.name ?? from} needs ${name}, which is not installed next to it. Nothing was changed.`)
      }
      // what the copy already resolves `name` to from `at`
      let resolved = null
      for (let dir = at; ; dir = path.dirname(dir)) {
        const candidate = path.join(dir, 'node_modules', name)
        if (placed.has(candidate)) {
          resolved = candidate
          break
        }
        if (dir === target || !inside(dir, target)) break
      }
      if (resolved && placed.get(resolved) === found) continue
      const dest = resolved ? path.join(at, 'node_modules', name) : path.join(target, 'node_modules', name)
      placed.set(dest, found)
      await fs.mkdir(path.dirname(dest), { recursive: true })
      await fs.cp(found, dest, {
        recursive: true,
        dereference: true,
        filter: (file) => path.basename(file) !== 'node_modules' || path.resolve(file) === path.resolve(found),
      })
      queue.push({ from: found, at: dest })
    }
  }
}

const occupied = (target) =>
  new Error(`${target} is in the way: it is not a copy this installer finished. Move or delete it, then run the install again. Nothing was changed.`)

// Renames the stage in. False when another install put a complete copy there first.
async function place(staged, target, version) {
  const state = await appState(target, version)
  if (state === 'complete') return false
  if (state === 'foreign') throw occupied(target)
  return renameIn(staged, target, version)
}

async function renameIn(staged, target, version) {
  try {
    await fs.rename(staged, target)
    return true
  } catch (error) {
    if ((await appState(target, version)) === 'complete') return false
    throw error
  }
}

// The marker's time is when the version was last installed: it orders the versions
// kept (rule 4).
async function markInstalled(dir) {
  const now = new Date()
  await fs.utimes(path.join(dir, MARKER), now, now).catch(() => {})
}

// Our complete copies (rule 3), newest install first.
export async function listApps(home) {
  const root = appRoot(home)
  const entries = await fs.readdir(root).catch(() => [])
  const apps = []
  for (const name of entries) {
    if (!VERSION.test(name)) continue
    const dir = path.join(root, name)
    const st = await fs.lstat(dir).catch(() => null)
    if (!st?.isDirectory()) continue
    const marker = await fs.lstat(path.join(dir, MARKER)).catch(() => null)
    if (!marker?.isFile()) continue
    if ((await fs.readFile(path.join(dir, MARKER), 'utf8').catch(() => '')).trim() !== name) continue
    apps.push({ version: name, dir, at: marker.mtimeMs })
  }
  return apps.sort((a, b) => b.at - a.at)
}

// The version folder a registered path names, or null when it is not under the app
// folder.
export function appVersionOf(home, file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null
  const root = appRoot(home)
  const rel = path.relative(root, path.resolve(file))
  if (!rel || !inside(path.resolve(file), root)) return null
  return rel.split(path.sep)[0]
}

// After an uninstall, once no host names a copy: removes our complete copies (rule 3)
// and the folder itself if that leaves it empty. An install removes nothing.
export async function collectApps(home, { keep = null, referenced = new Set(), everything = false } = {}) {
  const apps = await listApps(home)
  const others = apps.filter((app) => app.version !== keep)
  const previous = everything ? null : others[0]?.version
  const removed = []
  for (const app of others) {
    if (app.version === previous || referenced.has(app.version)) continue
    await fs.rm(app.dir, { recursive: true, force: true })
    removed.push(app.dir)
  }
  if (everything) await fs.rmdir(appRoot(home)).catch(() => {})
  return removed
}
