import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import pkg from '../package.json' with { type: 'json' }
import { MARKER, appRoot, appState, collectApps, durableNode, isEphemeral, listApps, nodeOk, npmCaches, stageApp } from '../scripts/app-home.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const exists = (p) => fs.lstat(p).then(() => true, () => false)

test('a package under npx or an npm cache is ephemeral; a checkout or global install is not', () => {
  const home = '/home/u'
  const env = {}
  const at = (dir, extra = {}) => isEphemeral(dir, { home, env: { ...env, ...extra }, platform: 'linux' })
  assert.equal(at('/home/u/.npm/_npx/1a2b/node_modules/righthtml'), true)
  // npx under a cache moved elsewhere still unpacks into an _npx folder
  assert.equal(at('/var/cache/npm/_npx/1a2b/node_modules/righthtml'), true)
  assert.equal(at('/opt/npmcache/_cacache/tmp/righthtml', { npm_config_cache: '/opt/npmcache' }), true)
  assert.equal(at('/home/u/.npm/righthtml'), true)
  assert.equal(at('/home/u/.nvm/versions/node/v24.0.0/lib/node_modules/righthtml'), false)
  assert.equal(at('/usr/local/lib/node_modules/righthtml'), false)
  assert.equal(at('/home/u/src/righthtml'), false)
  // a name that only looks like one is not
  assert.equal(at('/home/u/src/my_npx_tools/righthtml'), false)
  assert.equal(at('/home/u/.npmrc-stuff/righthtml'), false)
  assert.deepEqual(npmCaches({ home: 'C:\\Users\\u', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, platform: 'win32' }).length, 1)
})

test('a cache child whose name starts with two dots is in the cache; paths are resolved first', () => {
  const options = { home: '/home/u', env: {}, platform: 'linux' }
  assert.equal(isEphemeral('/home/u/.npm/..named/righthtml', options), true)
  assert.equal(isEphemeral('/home/u/.npm/x/../..named', options), true)
  assert.equal(isEphemeral('/home/u/.npm/../src/righthtml', options), false)
  assert.equal(isEphemeral('/home/u/.npm/..', options), false)
})

async function tempDir(t) {
  // real path: node loads a module by its real path, and the installer writes that
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-app-')))
  t.after(() => fs.rm(dir, { recursive: true, force: true }))
  return dir
}

async function fakePackage(dir, version = '9.9.9') {
  const source = path.join(dir, `pkg-${version}`)
  await fs.mkdir(path.join(source, 'server'), { recursive: true })
  await fs.mkdir(path.join(source, 'node_modules', 'dev'), { recursive: true })
  await fs.writeFile(path.join(source, 'server', 'index.mjs'), `export const v = '${version}'`)
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify({ name: pkg.name, version }))
  return source
}

test('rule 1: a complete version folder is reused as it is, one without its marker is left alone', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const source = await fakePackage(dir)
  const first = await stageApp({ source, home, version: '9.9.9' })
  assert.deepEqual(first, { target: path.join(appRoot(home), '9.9.9'), reused: false })
  assert.deepEqual((await fs.readdir(first.target)).sort(), [MARKER, 'package.json', 'server'])
  assert.equal((await fs.readFile(path.join(first.target, MARKER), 'utf8')).trim(), '9.9.9')
  const inode = (await fs.stat(path.join(first.target, 'server', 'index.mjs'))).ino
  // the same version again: nothing copied, nothing moved
  await fs.writeFile(path.join(source, 'server', 'index.mjs'), 'changed')
  assert.equal((await stageApp({ source, home, version: '9.9.9' })).reused, true)
  assert.equal((await fs.stat(path.join(first.target, 'server', 'index.mjs'))).ino, inode)
  assert.equal(await fs.readFile(path.join(first.target, 'server', 'index.mjs'), 'utf8'), "export const v = '9.9.9'")
  // a folder of ours without its marker is not finished by this installer: it may be
  // registered or running, so it is left exactly as it is and the install stops
  await fs.rm(path.join(first.target, MARKER))
  assert.equal(await appState(first.target, '9.9.9'), 'foreign')
  await assert.rejects(stageApp({ source, home, version: '9.9.9' }), /in the way/)
  assert.equal(await fs.readFile(path.join(first.target, 'server', 'index.mjs'), 'utf8'), "export const v = '9.9.9'")
  // nothing else is left behind, and the existing folder's mode was not changed
  assert.deepEqual(await fs.readdir(appRoot(home)), ['9.9.9'])
})

test('the copy carries the runtime dependencies npx hoisted next to the package, versions kept', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  // npx's layout: the package and its dependencies side by side in one node_modules
  const modules = path.join(dir, '_npx', 'abc', 'node_modules')
  const write = async (rel, text) => {
    await fs.mkdir(path.dirname(path.join(modules, rel)), { recursive: true })
    await fs.writeFile(path.join(modules, rel), text)
  }
  const manifest = (name, version, dependencies = {}) => JSON.stringify({ name, version, type: 'module', main: 'index.js', dependencies })
  await write('righthtml/package.json', manifest(pkg.name, '9.9.9', { entities: '^7', parse5: '^8' }))
  await write('righthtml/server/index.mjs', "import { v } from 'entities'\nimport { e } from 'parse5'\nconsole.log(v, e)")
  await write('entities/package.json', manifest('entities', '7.0.0'))
  await write('entities/index.js', "export const v = 'entities 7'")
  await write('parse5/package.json', manifest('parse5', '8.0.0', { entities: '^9' }))
  await write('parse5/index.js', "export { v as e } from 'entities'")
  // parse5 wants another entities: npm nests it under parse5
  await write('parse5/node_modules/entities/package.json', manifest('entities', '9.0.0'))
  await write('parse5/node_modules/entities/index.js', "export const v = 'entities 9'")
  // a build-time dependency next to it is not copied
  await write('vite/package.json', manifest('vite', '1.0.0'))
  const { target } = await stageApp({ source: path.join(modules, 'righthtml'), home, version: '9.9.9' })
  assert.deepEqual((await fs.readdir(path.join(target, 'node_modules'))).sort(), ['entities', 'parse5'])
  const out = execFileSync(process.execPath, [path.join(target, 'server', 'index.mjs')], { encoding: 'utf8' })
  assert.equal(out.trim(), 'entities 7 entities 9')
})

test('a runtime dependency that is not installed stops the install', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const source = await fakePackage(dir)
  await fs.writeFile(path.join(source, 'package.json'), JSON.stringify({ name: pkg.name, version: '9.9.9', dependencies: { nowhere: '1' } }))
  await assert.rejects(stageApp({ source, home, version: '9.9.9' }), /needs nowhere/)
  assert.deepEqual(await fs.readdir(appRoot(home)), [])
})

test('rule 2: two installs racing, of the same or of different versions, both end with a complete folder', async (t) => {
  const dir = await tempDir(t)
  for (const [a, b] of [['9.9.9', '9.9.9'], ['9.9.9', '9.10.0']]) {
    const home = path.join(dir, `home-${a}-${b}`)
    const sources = { [a]: await fakePackage(dir, a), [b]: await fakePackage(dir, b) }
    // the first has copied and is about to rename when the second runs whole
    let second
    const first = await stageApp({
      source: sources[a],
      home,
      version: a,
      hooks: { beforePlace: async () => { second = await stageApp({ source: sources[b], home, version: b }) } },
    })
    assert.equal(second.reused, false)
    assert.equal(first.reused, a === b, 'the same version: the first finds the second’s folder and uses it')
    for (const v of new Set([a, b])) assert.equal(await appState(path.join(appRoot(home), v), v), 'complete')
    // no stage is left over
    assert.deepEqual((await fs.readdir(appRoot(home))).filter((name) => name.startsWith('.')), [])
  }
})

test('rule 2: stages left in the folder are never cleaned up, whatever they hold or however old', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const source = await fakePackage(dir)
  const root = appRoot(home)
  const left = path.join(root, '.staging-9.9.8-123-12345678')
  await fs.mkdir(left, { recursive: true })
  await fs.writeFile(path.join(left, 'data.txt'), 'someone put this here')
  const past = new Date(Date.now() - 3 * 60 * 60 * 1000)
  await fs.utimes(left, past, past)
  await stageApp({ source, home, version: '9.9.9' })
  assert.equal(await fs.readFile(path.join(left, 'data.txt'), 'utf8'), 'someone put this here')
  // this run's own stage is gone
  assert.deepEqual((await fs.readdir(root)).sort(), ['.staging-9.9.8-123-12345678', '9.9.9'])
})

test('rule 3: anything in the folder that is not our complete copy is never touched', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const root = appRoot(home)
  const source = await fakePackage(dir)
  const elsewhere = path.join(dir, 'elsewhere')
  await fs.mkdir(elsewhere)
  const keep = {
    'notes/notes.txt': 'user data',
    '.metadata/keep.txt': 'user data',
    'readme.txt': 'user data',
    '1.0.0/own.txt': 'a folder named as a version, without our marker',
    '2.0.0/.righthtml-complete': '3.0.0',
  }
  for (const [name, text] of Object.entries(keep)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await fs.writeFile(path.join(root, name), text)
  }
  await fs.symlink(elsewhere, path.join(root, '4.0.0'))
  const all = async () => Promise.all([...Object.keys(keep).map((name) => fs.readFile(path.join(root, name), 'utf8')), fs.readlink(path.join(root, '4.0.0'))])
  const before = await all()
  // a version's path taken by a file, a link or a folder of someone else's: refused
  for (const version of ['1.0.0', '2.0.0', '4.0.0']) {
    await assert.rejects(stageApp({ source, home, version }), /is in the way: it is not a copy this installer finished/)
  }
  await fs.writeFile(path.join(root, '5.0.0'), 'a file')
  await assert.rejects(stageApp({ source, home, version: '5.0.0' }), /is in the way/)
  assert.equal(await fs.readFile(path.join(root, '5.0.0'), 'utf8'), 'a file')
  // installs and collection, even of everything, leave them alone
  await stageApp({ source, home, version: '9.9.9' })
  assert.deepEqual((await listApps(home)).map((a) => a.version), ['9.9.9'])
  await collectApps(home, { everything: true })
  assert.deepEqual(await all(), before)
  assert.equal(await exists(path.join(root, '9.9.9')), false)
  assert.equal(await exists(root), true, 'not empty, so not removed')
})

test('rule 3: an app folder the person made read-only is not changed; the install stops', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const root = appRoot(home)
  await fs.mkdir(root, { recursive: true, mode: 0o700 })
  const source = await fakePackage(dir)
  await fs.chmod(root, 0o500)
  try {
    await assert.rejects(stageApp({ source, home, version: '9.9.9' }))
    assert.equal((await fs.stat(root)).mode & 0o777, 0o500)
  } finally {
    await fs.chmod(root, 0o700)
  }
})

test('rule 4: collection keeps the version installed, every registered one and the newest other', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const versions = ['1.0.0', '1.1.0', '1.2.0', '1.3.0']
  let time = Date.now() - 10_000
  for (const v of versions) {
    const { target } = await stageApp({ source: await fakePackage(dir, v), home, version: v })
    time += 1000
    await fs.utimes(path.join(target, MARKER), new Date(time), new Date(time))
  }
  // 1.3.0 just installed, 1.0.0 still registered, 1.2.0 the newest other: 1.1.0 goes
  const removed = await collectApps(home, { keep: '1.3.0', referenced: new Set(['1.0.0']) })
  assert.deepEqual(removed, [path.join(appRoot(home), '1.1.0')])
  assert.deepEqual((await listApps(home)).map((a) => a.version), ['1.3.0', '1.2.0', '1.0.0'])
  // reinstalling 1.0.0 makes it the newest; 1.3.0 is then the previous one and 1.2.0 goes
  assert.equal((await stageApp({ source: await fakePackage(dir, '1.0.0'), home, version: '1.0.0' })).reused, true)
  assert.deepEqual(await collectApps(home, { keep: '1.0.0' }), [path.join(appRoot(home), '1.2.0')])
  assert.deepEqual((await listApps(home)).map((a) => a.version), ['1.0.0', '1.3.0'])
  // an uninstall with nothing registered takes every copy, and the emptied folder
  assert.equal((await collectApps(home, { everything: true })).length, 2)
  assert.equal(await exists(appRoot(home)), false)
})

test('the registered node is one npm cannot clean away', async (t) => {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  const cache = path.join(dir, 'cache')
  const cached = path.join(cache, '_npx', 'abc', 'node')
  const regular = path.join(dir, 'bin', 'node')
  for (const file of [cached, regular]) {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.symlink(process.execPath, file)
  }
  const env = { npm_config_cache: cache, PATH: [path.dirname(cached), path.dirname(regular)].join(path.delimiter) }
  assert.equal(durableNode({ execPath: process.execPath, env, home }), process.execPath)
  assert.equal(durableNode({ execPath: cached, env, home }), regular)
  assert.throws(() => durableNode({ execPath: cached, env: { ...env, PATH: path.dirname(cached) }, home }), /Install Node\.js the regular way.*Nothing was changed/)
  assert.deepEqual([nodeOk('v22.12.0'), nodeOk('22.11.9'), nodeOk('24.1.0'), nodeOk('v21.99.0')], [true, false, true, false])
})

// ---- The installer, end to end, in a temporary home ----

// A package unpacked by npx at version `version`: the files the installer needs.
async function npxPackage(dir, version, name = 'one') {
  const folder = path.join(dir, 'cache', '_npx', name, 'node_modules', 'righthtml')
  for (const part of ['server', 'html-core', 'preview-runtime', 'adapters', 'scripts', 'bin', 'mod', '.claude-plugin', 'package.json', path.join('web', 'dist', 'index.html')]) {
    await fs.cp(path.join(repo, part), path.join(folder, part), { recursive: true })
  }
  // npx puts the runtime dependencies next to the package, not inside it
  for (const dep of Object.keys(pkg.dependencies)) {
    await fs.cp(path.join(repo, 'node_modules', dep), path.join(path.dirname(folder), dep), { recursive: true, dereference: true })
  }
  const manifest = path.join(folder, 'package.json')
  await fs.writeFile(manifest, (await fs.readFile(manifest, 'utf8')).replace(`"version": "${pkg.version}"`, `"version": "${version}"`))
  return folder
}

// The Claude CLI as far as the installer uses it, keeping its registry in the home.
const CLAUDE_STUB = `
import fs from 'node:fs'
import path from 'node:path'
const plugins = path.join(process.env.HOME, '.claude', 'plugins')
fs.mkdirSync(plugins, { recursive: true })
const marketFile = path.join(plugins, 'known_marketplaces.json')
const installedFile = path.join(plugins, 'installed_plugins.json')
const read = (file, empty) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : empty)
const markets = read(marketFile, {})
const installed = read(installedFile, { plugins: {} })
const args = process.argv.slice(2)
const verb = args[1] === 'marketplace' ? 'marketplace ' + args[2] : args[1]
fs.appendFileSync(path.join(process.env.HOME, 'claude.log'), args.join(' ') + '\\n')
const fail = process.env.STUB_FAIL ? process.env.STUB_FAIL.split(',') : []
const failing = fail.find((rule) => { const [v, n] = rule.split('@'); return v === verb && (!n || args.includes(n)) })
if (failing) process.exit(42)
const addMarket = (folder) => {
  const name = JSON.parse(fs.readFileSync(path.join(folder, '.claude-plugin', 'marketplace.json'), 'utf8')).name
  if (markets[name] && markets[name].source.path !== folder) process.exit(23)
  markets[name] = { source: { source: 'directory', path: folder }, installLocation: folder }
  return name
}
if (verb === 'install') installed.plugins[args[2] + '@' + addMarket(args[args.indexOf('--marketplace') + 1])] = [{ scope: 'user' }]
else if (verb === 'uninstall') delete installed.plugins[args[2]]
else if (verb === 'marketplace remove') delete markets[args[3]]
else if (verb === 'marketplace add') addMarket(args[3])
else process.exit(24)
fs.writeFileSync(marketFile, JSON.stringify(markets))
fs.writeFileSync(installedFile, JSON.stringify(installed))
`

async function installer(t) {
  const dir = await tempDir(t)
  const home = path.join(dir, 'home')
  await fs.mkdir(home)
  const stub = path.join(dir, 'claude-stub.mjs')
  await fs.writeFile(stub, `#!${process.execPath}\n${CLAUDE_STUB}`, { mode: 0o700 })
  const paths = {
    codex: path.join(home, '.codex', 'config.toml'),
    antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
    config: path.join(home, '.righthtml', 'config.json'),
    markets: path.join(home, '.claude', 'plugins', 'known_marketplaces.json'),
    installed: path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
  }
  const run = (folder, harness, command = 'install', env = {}) =>
    spawnSync(process.execPath, [path.join(folder, 'bin', 'righthtml.mjs'), command, '--home', home, '--harness', harness], {
      encoding: 'utf8',
      env: { ...process.env, HOME: home, CLAUDE_BIN: stub, npm_config_cache: path.join(dir, 'cache'), ...env },
    })
  const ok = (r) => assert.equal(r.status, 0, r.stderr + r.stdout)
  const copy = (version) => path.join(appRoot(home), version)
  const read = (file) => fs.readFile(file, 'utf8').catch(() => '')
  return { dir, home, run, ok, copy, read, paths }
}

test('npx install registers a copy that still serves after npm cleans its cache; uninstall takes it away', async (t) => {
  const f = await installer(t)
  const source = await npxPackage(f.dir, pkg.version)
  const out = f.run(source, 'codex')
  f.ok(out)
  assert.match(out.stdout, /copied righthtml/)
  const config = await f.read(f.paths.codex)
  assert.ok(config.includes(JSON.stringify([path.join(f.copy(pkg.version), 'adapters', 'mcp', 'server.mjs')])), config)
  assert.ok(!config.includes('_npx'))
  // the same version again: the copy is reused
  const again = f.run(source, 'codex')
  f.ok(again)
  assert.match(again.stdout, /using the copy of righthtml/)
  await fs.rm(path.join(f.dir, 'cache'), { recursive: true })
  assert.equal(execFileSync(process.execPath, [path.join(f.copy(pkg.version), 'bin', 'righthtml.mjs'), '--version'], { encoding: 'utf8' }).trim(), pkg.version)
  // the bridge's own modules load from the copy alone, runtime dependencies included
  const app = path.join(f.copy(pkg.version), 'server', 'app.mjs')
  execFileSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(app).href)})`], { cwd: f.dir })
  f.ok(f.run(f.copy(pkg.version), 'codex', 'uninstall'))
  assert.doesNotMatch(await f.read(f.paths.codex), /righthtml/)
  assert.equal(await exists(appRoot(f.home)), false)
})

test('an upgrade for one host leaves the version the other hosts still use', async (t) => {
  const f = await installer(t)
  const one = await npxPackage(f.dir, '0.3.0', 'one')
  const two = await npxPackage(f.dir, '0.3.1', 'two')
  f.ok(f.run(one, 'all'))
  f.ok(f.run(two, 'codex'))
  assert.ok((await f.read(f.paths.codex)).includes(f.copy('0.3.1')))
  assert.ok((await f.read(f.paths.antigravity)).includes(f.copy('0.3.0')))
  assert.equal(JSON.parse(await f.read(f.paths.config)).server, path.join(f.copy('0.3.0'), 'server', 'index.mjs'))
  for (const v of ['0.3.0', '0.3.1']) assert.equal(await exists(path.join(f.copy(v), 'adapters', 'mcp', 'server.mjs')), true, v)
  // then the rest: 0.3.0 is no longer registered, but it is the previous version, so it stays
  f.ok(f.run(two, 'all'))
  assert.equal(JSON.parse(await f.read(f.paths.markets)).righthtml.source.path, f.copy('0.3.1'))
  assert.equal(await exists(f.copy('0.3.0')), true)
  // a third version: an install removes no earlier copy, named by a host or not
  const three = await npxPackage(f.dir, '0.3.2', 'three')
  f.ok(f.run(three, 'all'))
  assert.deepEqual((await listApps(f.home)).map((a) => a.version).sort(), ['0.3.0', '0.3.1', '0.3.2'])
})

for (const order of [['claude', 'codex', 'antigravity'], ['antigravity', 'codex', 'claude']]) {
  test(`uninstall in the order ${order.join(', ')} keeps the copies until no host names one`, async (t) => {
    const f = await installer(t)
    const one = await npxPackage(f.dir, '0.3.0', 'one')
    const two = await npxPackage(f.dir, '0.3.1', 'two')
    f.ok(f.run(one, 'all'))
    f.ok(f.run(two, 'codex'))
    for (const harness of order.slice(0, -1)) {
      f.ok(f.run(two, harness, 'uninstall'))
      assert.equal(await exists(f.copy('0.3.0')), true)
      assert.equal(await exists(f.copy('0.3.1')), true)
    }
    f.ok(f.run(two, order.at(-1), 'uninstall'))
    assert.equal(await exists(appRoot(f.home)), false)
    assert.equal(await exists(f.paths.config), false)
  })
}

test('an install with the node in npm’s cache registers a node outside it, or stops with none', async (t) => {
  const f = await installer(t)
  const source = await npxPackage(f.dir, pkg.version)
  const cachedNode = path.join(f.dir, 'cache', '_npx', 'node', 'node')
  await fs.mkdir(path.dirname(cachedNode), { recursive: true })
  await fs.copyFile(process.execPath, cachedNode)
  const regular = path.join(f.dir, 'bin', 'node')
  await fs.mkdir(path.dirname(regular))
  await fs.symlink(process.execPath, regular)
  const run = (PATH) => spawnSync(cachedNode, [path.join(source, 'bin', 'righthtml.mjs'), 'install', '--home', f.home, '--harness', 'codex'], {
    encoding: 'utf8',
    env: { HOME: f.home, PATH, npm_config_cache: path.join(f.dir, 'cache') },
  })
  const none = run(path.dirname(cachedNode))
  assert.notEqual(none.status, 0)
  assert.match(none.stderr, /regular Node|regular way/)
  assert.equal(await exists(f.paths.codex), false)
  assert.equal(await exists(appRoot(f.home)), false)
  f.ok(run([path.dirname(cachedNode), path.dirname(regular), '/usr/bin', '/bin'].join(path.delimiter)))
  // the node found on PATH (node reports a linked binary by its real path)
  const command = JSON.parse((await f.read(f.paths.codex)).match(/^command = (.*)$/m)[1])
  assert.equal(command, await fs.realpath(regular))
  await fs.rm(path.join(f.dir, 'cache'), { recursive: true })
  assert.equal(await exists(command), true)
})

// The Claude plugin upgrade: the CLI refuses the same marketplace name from a second
// folder, so the old one is removed first; when a later step fails it is put back.
for (const [fail, what] of [
  ['uninstall', 'uninstalling the old plugin'],
  ['marketplace remove', 'removing the old marketplace'],
  ['install', 'installing the new plugin'],
]) {
  test(`a Claude upgrade that fails at ${what} restores the previous install`, async (t) => {
    const f = await installer(t)
    const one = await npxPackage(f.dir, '0.3.0', 'one')
    const two = await npxPackage(f.dir, '0.3.1', 'two')
    f.ok(f.run(one, 'claude'))
    const before = { config: await f.read(f.paths.config), markets: await f.read(f.paths.markets), installed: await f.read(f.paths.installed) }
    const rule = fail === 'install' ? `install@${f.copy('0.3.1')}` : fail
    const r = f.run(two, 'claude', 'install', { STUB_FAIL: rule })
    assert.equal(r.status, 42, r.stderr)
    assert.match(r.stderr, /The upgrade failed at: .*\n[\s\S]*The previous install was restored \(righthtml@righthtml from .*0\.3\.0\)/)
    assert.equal(await f.read(f.paths.config), before.config)
    assert.deepEqual(JSON.parse(await f.read(f.paths.markets)), JSON.parse(before.markets))
    assert.deepEqual(JSON.parse(await f.read(f.paths.installed)), JSON.parse(before.installed))
    assert.equal(await exists(path.join(f.copy('0.3.0'), 'server', 'index.mjs')), true)
  })
}

test('a Claude upgrade whose restore fails too says what is left and the command that fixes it', async (t) => {
  const f = await installer(t)
  const one = await npxPackage(f.dir, '0.3.0', 'one')
  const two = await npxPackage(f.dir, '0.3.1', 'two')
  f.ok(f.run(one, 'claude'))
  const config = await f.read(f.paths.config)
  const r = f.run(two, 'claude', 'install', { STUB_FAIL: 'install' })
  assert.equal(r.status, 42)
  assert.match(r.stderr, /Restoring the previous install failed too/)
  assert.match(r.stderr, /marketplace righthtml: not registered/)
  assert.match(r.stderr, /plugin righthtml@righthtml: not installed/)
  assert.match(r.stderr, /config\.json: as before the upgrade/)
  assert.ok(r.stderr.includes(`To fix it, run:\n  claude plugin install righthtml --marketplace ${f.copy('0.3.0')} --scope user`), r.stderr)
  assert.equal(await f.read(f.paths.config), config)
  // that command does fix it
  execFileSync(path.join(f.dir, 'claude-stub.mjs'), ['plugin', 'install', 'righthtml', '--marketplace', f.copy('0.3.0'), '--scope', 'user'], { env: { ...process.env, HOME: f.home } })
  assert.equal(JSON.parse(await f.read(f.paths.markets)).righthtml.source.path, f.copy('0.3.0'))
})

test('a first Claude install that fails leaves no config and no registration', async (t) => {
  const f = await installer(t)
  const one = await npxPackage(f.dir, '0.3.0', 'one')
  const r = f.run(one, 'claude', 'install', { STUB_FAIL: 'install' })
  assert.equal(r.status, 42)
  assert.match(r.stderr, /Nothing was installed before, and nothing is left of the attempt/)
  assert.equal(await exists(f.paths.config), false)
  assert.equal(await f.read(f.paths.markets).then((t) => (t ? Object.keys(JSON.parse(t)).length : 0)), 0)
})
