#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE, CLAUDE_HOME_DIR, PRODUCT_SLUG, PRODUCT_VERSION } from '../server/product.mjs'
import { editAntigravityConfig } from './antigravity-config.mjs'
import { appRoot, appVersionOf, collectApps, durableNode, isEphemeral, stageApp, VERSION } from './app-home.mjs'
import { editCodexConfig } from './codex-config.mjs'
import { migrateLegacyRuntime } from './legacy-runtime.mjs'
import { readToml } from './toml.mjs'

// The package folder this runs from. The hosts are pointed at it, unless it sits in
// npm's cache (npx): then at a copy of it under ~/.righthtml/app (see app-home.mjs).
const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
let base = repo
// The node the hosts run it with: this one, unless it sits in npm's cache (see durableNode).
let node = process.execPath
const modInstaller = () => path.join(base, 'scripts', 'install-mod.mjs')
const entry = () => ({ command: node, args: [path.join(base, 'adapters', 'mcp', 'server.mjs')] })
const STAGED_ENV = 'RIGHTHTML_STAGED_FROM'
const harnesses = ['claude', 'codex', 'antigravity']
const usage = `Usage: ${PRODUCT_SLUG} install [--harness claude|codex|antigravity|all] [--dry-run] [--uninstall] [--home <dir>]`
const exists = (file, mode) => fs.access(file, mode).then(() => true, () => false)

function parseArgs(args) {
  const options = { home: process.env.HOME || os.homedir() }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--harness' || arg === '--home') {
      const value = args[++i]
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`)
      if (arg === '--home') {
        options.home = path.resolve(value)
        options.explicitHome = true
      } else {
        if (!harnesses.includes(value) && value !== 'all') throw new Error(`Unknown harness: ${value}`)
        options.harness = value
      }
    } else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--uninstall') options.uninstall = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown argument: ${arg}`)
  }
  return options
}

const claudeCommand = () => process.env.CLAUDE_BIN || 'claude'

async function commandExists(command) {
  if (command.includes(path.sep)) return exists(command, constants.X_OK)
  const candidates = (process.env.PATH || '').split(path.delimiter)
  return (await Promise.all(candidates.map((dir) => exists(path.join(dir, command), constants.X_OK)))).some(Boolean)
}

function harnessPaths({ home, explicitHome }) {
  const codexHome = (explicitHome ? '' : process.env.CODEX_HOME) || path.join(home, '.codex')
  const claudeHome = (explicitHome ? '' : process.env.CLAUDE_CONFIG_DIR) || path.join(home, CLAUDE_HOME_DIR)
  return {
    claude: claudeHome,
    codex: path.join(codexHome, 'config.toml'),
    antigravity: path.join(home, '.gemini', 'config', 'mcp_config.json'),
  }
}

async function detect(options, config) {
  const marker = {
    claude: config.claude,
    codex: path.dirname(config.codex),
    antigravity: config.antigravity,
  }
  const cli = { claude: claudeCommand(), codex: 'codex', antigravity: 'agy' }
  const app = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' }
  const found = await Promise.all(harnesses.map(async (name) => {
    if (await exists(marker[name])) return true
    if (options.explicitHome) return false
    return await commandExists(cli[name]) ||
      await exists(path.join('/Applications', app[name] + '.app')) ||
      await exists(path.join(options.home, 'Applications', app[name] + '.app'))
  }))
  return harnesses.filter((_name, index) => found[index])
}

async function readText(file) {
  return fs.readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return ''
    throw error
  })
}

async function atomicWrite(file, contents) {
  const target = await fs.realpath(file).catch((error) => {
    if (error.code === 'ENOENT') return file
    throw error
  })
  const mode = (await fs.stat(target).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  }))?.mode ?? 0o600
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = await fs.mkdtemp(path.join(path.dirname(target), '.mcp-config-'))
  try {
    const staged = path.join(temp, path.basename(target))
    await fs.writeFile(staged, contents, { mode })
    await fs.chmod(staged, mode & 0o777)
    await fs.rename(staged, target)
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

// What an install or uninstall would write, worked out before anything is changed.
async function planMcp(name, file, options) {
  const prior = await readText(file)
  try {
    const next = name === 'codex' ? editCodexConfig(prior, entry(), options.uninstall) : editAntigravityConfig(prior, entry(), options.uninstall)
    return { prior, next }
  } catch (error) {
    throw new Error(`${file}: ${error.message}`)
  }
}

// The Claude installer hands the work to the claude CLI, which stops on settings it
// cannot read; found here, that is known before any other harness is touched.
async function checkClaude(home) {
  const file = path.join(home, 'settings.json')
  const text = await readText(file)
  if (!text.trim()) return
  try {
    JSON.parse(text)
  } catch (error) {
    throw new Error(`${file}: not valid JSON (${error.message})`)
  }
}

async function updateMcp(name, file, options, { prior, next }) {
  if (next === prior) {
    console.log(`${name}: already up to date (${file})`)
    return
  }
  if (!options.dryRun) await atomicWrite(file, next)
  const actions = options.uninstall ? ['would remove', 'removed'] : ['would write', 'wrote']
  console.log(`${name}: ${actions[options.dryRun ? 0 : 1]} ${PRODUCT_SLUG} in ${file}`)
}

function updateClaude(options) {
  const args = [modInstaller()]
  if (options.uninstall) args.push('--uninstall')
  if (options.dryRun) {
    console.log(`claude: would run ${[node, ...args].join(' ')}`)
    return
  }
  const env = { ...process.env, HOME: options.home }
  if (options.explicitHome) delete env.CLAUDE_CONFIG_DIR
  // run with the durable node: install-mod registers the node it runs on
  const result = spawnSync(node, args, { env, stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) process.exitCode = result.status || 1
}

// The version folders under ~/.righthtml/app that a host's registration names: the
// [mcp_servers.righthtml] command and args in Codex, the righthtml entry in Antigravity,
// ~/.righthtml/config.json (the Claude plugin's launch file) and any Claude marketplace
// record. A file that cannot be read as expected is searched whole instead, so an
// unclear registration keeps a folder rather than losing it.
async function registeredVersions(options, config) {
  const home = options.home
  const found = new Set()
  const add = (value) => {
    const version = appVersionOf(home, value)
    if (version) found.add(version)
  }
  // Any spelling of a path into the app folder counts: absolute, relative to a
  // working directory, with either separator, JSON-escaped or not.
  const scan = (text) => {
    for (const m of text.matchAll(/\.righthtml(?:\\\\|[\\/])+app(?:\\\\|[\\/])+([^\\/"'\s,\]}]+)/g)) {
      if (VERSION.test(m[1])) found.add(m[1])
    }
  }
  const strings = (text) => [...text.matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'/g)].map((m) => (m[1] !== undefined ? JSON.parse(`"${m[1]}"`) : m[2]))
  const json = async (file, pick) => {
    const text = await readText(file)
    if (!text.trim()) return
    // The whole text is searched as well: a path the reader below does not look at
    // (another spelling of the entry, a field it does not know) still keeps its folder.
    scan(text)
    try {
      for (const value of pick(JSON.parse(text)) ?? []) add(value)
    } catch {}
  }

  const codex = await readText(config.codex)
  if (codex.trim()) {
    scan(codex)
    try {
      const lines = codex.replace(/^﻿/, '').replaceAll('\r\n', '\n').split('\n')
      readToml(codex, () => {}, {
        onValue: (key, start, end) => {
          if (key[0] !== 'mcp_servers' || key[1] !== PRODUCT_SLUG || !['command', 'args'].includes(key[2])) return
          for (const value of strings(lines.slice(start - 1, end).join('\n'))) add(value)
        },
      })
    } catch {
      scan(codex)
    }
  }
  await json(config.antigravity, (data) => {
    const server = data?.mcpServers?.[PRODUCT_SLUG]
    return [server?.command, ...(Array.isArray(server?.args) ? server.args : [])]
  })
  await json(path.join(home, BRIDGE_CONFIG_DIR, BRIDGE_CONFIG_FILE), (data) => [data?.server, data?.node, data?.repo])
  await json(path.join(config.claude, 'plugins', 'known_marketplaces.json'), (data) =>
    Object.values(data ?? {}).flatMap((record) => [record?.source?.path, record?.installLocation]),
  )
  return found
}

// Run from npm's cache: copy the package out of it, then run the copy's installer, so
// every path a host keeps (and install-mod's own) is the copy's.
async function installFromCopy(options) {
  if (options.dryRun) {
    base = path.join(appRoot(options.home), PRODUCT_VERSION)
    console.log(`would copy ${repo} to ${base} (npm may clean the folder this runs from)`)
    return false
  }
  const { target, reused } = await stageApp({ source: repo, home: options.home, version: PRODUCT_VERSION })
  if (reused) console.log(`using the copy of ${PRODUCT_SLUG} ${PRODUCT_VERSION} at ${target} (npm may clean the folder this runs from)`)
  else console.log(`copied ${PRODUCT_SLUG} ${PRODUCT_VERSION} to ${target} (npm may clean the folder this runs from)`)
  const result = spawnSync(node, [path.join(target, 'scripts', 'install.mjs'), ...process.argv.slice(2)], {
    env: { ...process.env, [STAGED_ENV]: repo },
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
  return true
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(usage)
    return
  }
  // Before anything is changed: a node the hosts can keep.
  try {
    node = durableNode()
  } catch (error) {
    if (!options.uninstall) throw error
  }
  if (!options.uninstall && !process.env[STAGED_ENV] && isEphemeral(repo, { home: os.homedir() })) {
    if (await installFromCopy(options)) return
  }
  const config = harnessPaths(options)
  const targets = options.harness === 'all' ? harnesses :
    options.harness ? [options.harness] : await detect(options, config)
  if (!targets.length) console.log('No supported harnesses detected. ' + usage)
  // Every selected harness is checked first: one unreadable config stops the run
  // before any is changed, so nothing is left half installed.
  const plans = {}
  const bad = []
  for (const name of targets) {
    try {
      if (name === 'claude') await checkClaude(config.claude)
      else plans[name] = await planMcp(name, config[name], options)
    } catch (error) {
      bad.push(error.message)
    }
  }
  if (bad.length) throw new Error(`Nothing was changed. Fix these first:\n${bad.map((line) => `  ${line}`).join('\n')}`)
  for (const name of targets) {
    if (name === 'claude') updateClaude(options)
    else await updateMcp(name, config[name], options, plans[name])
  }
  if (!options.dryRun && !process.exitCode && targets.some((name) => name !== 'claude')) {
    await migrateLegacyRuntime(options.home, { uninstall: options.uninstall })
  }
  // Copies under ~/.righthtml/app are never removed by an install: an older one may be
  // serving an open editor, or be named by a host this run did not touch. They go
  // with an uninstall, once no host names any (see app-home.mjs, rule 4).
  if (!options.dryRun && !process.exitCode && options.uninstall) {
    const referenced = await registeredVersions(options, config)
    const removed = referenced.size ? [] : await collectApps(options.home, { everything: true })
    for (const dir of removed) console.log(`removed ${dir}: no host uses it`)
  }
}

main().catch((error) => {
  console.error(error.message)
  process.exitCode = 1
})
