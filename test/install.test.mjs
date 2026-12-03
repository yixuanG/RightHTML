import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { editCodexConfig } from '../scripts/codex-config.mjs'

const installer = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url))
const modInstaller = fileURLToPath(new URL('../scripts/install-mod.mjs', import.meta.url))
const adapter = fileURLToPath(new URL('../adapters/mcp/server.mjs', import.meta.url))
const marketplace = new URL('../.claude-plugin/marketplace.json', import.meta.url)
const command = { command: process.execPath, args: [adapter] }

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-home-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const codex = path.join(home, '.codex', 'config.toml')
  const antigravity = path.join(home, '.gemini', 'config', 'mcp_config.json')
  const write = async (file, content) => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, content)
  }
  const run = (...args) => execFileSync(process.execPath, [installer, '--home', home, ...args], { encoding: 'utf8' })
  const runFailure = (...args) => spawnSync(process.execPath, [installer, '--home', home, ...args], { encoding: 'utf8' })
  return { home, codex, antigravity, write, run, runFailure }
}

test('Codex appends a stdio table and keeps every existing byte', async (t) => {
  const f = await fixture(t)
  const before = '# Keep this comment\nmodel = "some-model"  # retain spacing\n\n[mcp_servers.other]\ncommand = "other"\n'
  await f.write(f.codex, before)
  f.run('--harness', 'codex')
  const after = await fs.readFile(f.codex, 'utf8')
  assert.ok(after.startsWith(before))
  assert.match(after, /\[mcp_servers\.righthtml\]\n/)
  assert.ok(after.includes(`command = ${JSON.stringify(command.command)}\nargs = ${JSON.stringify(command.args)}\n`))
  f.run('--harness', 'codex')
  assert.equal(await fs.readFile(f.codex, 'utf8'), after)
  f.run('--harness', 'codex', '--uninstall')
  assert.equal(await fs.readFile(f.codex, 'utf8'), before)
})

test('Codex updates quoted and nested target tables in place, keeping the person’s subtables, sibling bytes and multiline strings', async (t) => {
  const f = await fixture(t)
  const top = '# Prefix\r\nnote = """\r\n[mcp_servers.righthtml]\r\nThis is a multiline string.\r\n"""\r\n'
  const managed = '[mcp_servers . "righthtml"] # old\r\ncommand = "old"\r\nargs = [\r\n  "old.mjs",\r\n]\r\n'
  const sibling = '\r\n# Another server\r\n[mcp_servers.righthtml-extra]\r\ncommand = "keep this"\r\n'
  const nested = '[mcp_servers.righthtml.env]\r\nOLD = "kept"\r\n'
  const tail = '\r\n# Another comment\r\n[features]\r\nabc = true\r\n'
  await f.write(f.codex, top + managed + sibling + nested + tail)
  f.run('--harness', 'codex')
  const after = await fs.readFile(f.codex, 'utf8')
  // the header and the env subtable stay as written; only command and args are the installer's
  const table = `[mcp_servers . "righthtml"] # old\r\ncommand = ${JSON.stringify(command.command)}\r\nargs = ${JSON.stringify(command.args)}\r\n`
  assert.equal(after, top + table + sibling + nested + tail)
  f.run('--harness', 'codex')
  assert.equal(await fs.readFile(f.codex, 'utf8'), after)
  f.run('--harness', 'codex', '--uninstall')
  assert.equal(await fs.readFile(f.codex, 'utf8'), top + sibling + tail)
})

test('Antigravity uses its installed app’s JSON layout and preserves unrelated entries', async (t) => {
  const f = await fixture(t)
  const before = { unrelated: { keep: true }, mcpServers: { existing: { url: 'https://example.test' } } }
  await f.write(f.antigravity, JSON.stringify(before))
  f.run('--harness', 'antigravity')
  const after = await fs.readFile(f.antigravity, 'utf8')
  assert.deepEqual(JSON.parse(after), {
    ...before, mcpServers: { ...before.mcpServers, 'righthtml': command },
  })
  f.run('--harness', 'antigravity')
  assert.equal(await fs.readFile(f.antigravity, 'utf8'), after)
  f.run('--harness', 'antigravity', '--uninstall')
  assert.deepEqual(JSON.parse(await fs.readFile(f.antigravity, 'utf8')), before)
  await f.write(f.antigravity, '')
  f.run('--harness', 'antigravity')
  assert.deepEqual(JSON.parse(await fs.readFile(f.antigravity, 'utf8')).mcpServers['righthtml'], command)
})

test('dry run touches no files and auto-detect stays inside the supplied home', async (t) => {
  const f = await fixture(t)
  assert.match(f.run('--harness', 'all', '--dry-run'), /install-mod\.mjs/)
  assert.match(f.run('--harness', 'claude', '--dry-run'), new RegExp(path.basename(modInstaller).replace('.', '\\.')))
  assert.deepEqual(await fs.readdir(f.home), [])
  await f.write(f.codex, '')
  f.run()
  assert.match(await fs.readFile(f.codex, 'utf8'), /righthtml/)
  await assert.rejects(fs.access(f.antigravity), { code: 'ENOENT' })
  assert.equal(f.runFailure('--harness', 'invalid').status, 1)
})

test('invalid Antigravity config remains intact', async (t) => {
  const f = await fixture(t)
  await f.write(f.antigravity, '{broken')
  const result = f.runFailure('--harness', 'antigravity')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /mcp_config\.json/)
  assert.equal(await fs.readFile(f.antigravity, 'utf8'), '{broken')
})

test('Codex leaves inline configurations intact when a new table would conflict', async (t) => {
  const f = await fixture(t)
  const before = 'mcp_servers = { other = { command = "other" } }\n'
  await f.write(f.codex, before)
  const result = f.runFailure('--harness', 'codex')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /inline MCP config/)
  assert.equal(await fs.readFile(f.codex, 'utf8'), before)
})

test('Claude uninstall delegates the installed user-scoped plugin to the CLI under the supplied home', async (t) => {
  const { home, write } = await fixture(t)
  const registry = path.join(home, '.claude', 'plugins', 'installed_plugins.json')
  const { name } = JSON.parse(await fs.readFile(marketplace, 'utf8'))
  const id = `righthtml@${name}`
  await write(registry, JSON.stringify({ plugins: { [id]: [{ scope: 'user' }] } }))
  const bin = path.join(home, 'fake-claude')
  await write(bin, '#!/bin/sh\nprintf "%s\\n" "$HOME" "$CLAUDE_CONFIG_DIR" "$@"\n')
  await fs.chmod(bin, 0o700)
  const env = { ...process.env, CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: path.join(home, 'unused') }
  const output = execFileSync(process.execPath, [installer, '--home', home, '--harness', 'claude', '--uninstall'], { env, encoding: 'utf8' })
  assert.deepEqual(output.trimEnd().split('\n'), [home, '', 'plugin', 'uninstall', id, '--scope', 'user', '--keep-data'])
})

test('a failed install of the new plugin leaves the earlier registration, copies and runtime folder in place', async (t) => {
  const { home, write } = await fixture(t)
  const plugins = path.join(home, '.claude', 'plugins')
  const id = 'markitright@markitright'
  await write(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { [id]: [{ scope: 'user' }] } }))
  await write(path.join(plugins, 'known_marketplaces.json'), JSON.stringify({ markitright: {} }))
  const copy = path.join(home, '.claude', 'dev-mods', 'a', 'markitright', 'placeholder')
  await write(copy, '')
  const oldRuntime = path.join(home, '.markitright')
  await write(path.join(oldRuntime, 'config.json'), '{"server":"/old/server/index.mjs"}')

  const bin = path.join(home, 'fake-claude')
  await write(bin, '#!/bin/sh\nprintf "claude %s\\n" "$*"\ncase "$2" in install) exit 3;; esac\n')
  await fs.chmod(bin, 0o700)
  const env = { ...process.env, CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: path.join(home, 'unused') }
  const result = spawnSync(process.execPath, [installer, '--home', home, '--harness', 'claude'], { encoding: 'utf8', env })
  assert.notEqual(result.status, 0)
  const ran = result.stdout.split('\n').filter((line) => line.startsWith('claude '))
  assert.equal(ran.length, 1)
  assert.match(ran[0], /^claude plugin install righthtml --marketplace /)
  await fs.access(copy)
  assert.equal(await fs.readFile(path.join(oldRuntime, 'config.json'), 'utf8'), '{"server":"/old/server/index.mjs"}')
})

test('a Codex config with a malformed table header is left untouched', async () => {
  const entry = { command: '/usr/bin/node', args: ['/x/server.mjs'] }
  const broken = '[mcp_servers.edit-in-claude]\ncommand = "node"\n\n[unrelated\nimportant = "keep me"\n'
  assert.throws(() => editCodexConfig(broken, entry, false), /not a valid table header/)
  assert.throws(() => editCodexConfig(broken, entry, true), /not a valid table header/)
  assert.throws(() => editCodexConfig('a = [1,\n', entry, false), /unterminated/)
  // arrays of arrays and array-of-tables headers still parse
  const fine = 'm = [\n  [1, 2],\n  [3],\n]\n[[bin]]\nname = "x"\n'
  assert.ok(editCodexConfig(fine, entry, false).startsWith(fine))
})

test('Codex refuses malformed TOML anywhere before install or uninstall', async (t) => {
  const f = await fixture(t)
  const malformed = [
    "[mcp_servers.righthtml]\ncommand = 'unterminated\n[other]\nkeep = 42\n",
    'a = "unfinished\nb = "also unfinished\n', 'a = """unfinished', "a = '''unfinished",
    'a = [1,\n', 'a = { x = 1\n', '[a\n', '[[x]\n',
  ]
  for (const invalid of ['command =', 'command = node', 'command = 1\ncommand = 2', '[other]']) {
    malformed.push(`[mcp_servers.righthtml]\n${invalid}\n[other]\nkeep = 42\n`)
  }
  malformed.push('a.b = 1\na."b" = 2', 'a = { b = 1, b = 2 }', 'a = [1 node]')
  for (const fragment of malformed) {
    for (const prefix of ['', '[unrelated]\nkeep = 1\n']) {
      for (const flags of [['codex'], ['codex', '--uninstall'], ['all', '--dry-run']]) {
        const before = Buffer.from(prefix + fragment)
        await f.write(f.codex, before)
        const result = f.runFailure('--harness', ...flags)
        assert.equal(result.status, 1, fragment)
        assert.ok(result.stderr.includes(f.codex))
        assert.match(result.stderr, /line \d+/)
        assert.deepEqual(await fs.readFile(f.codex), before)
      }
    }
  }
})

test('Codex accepts repeated arrays of tables and TOML value types', () => {
  const source = [
    '[[job]]', 'id = [0xF_F, 0o77, 0b10, -3_000, +1.2e-4, inf, -nan]',
    '[[job]]', 'id = { active = true, dates = [1979-05-27, 07:32:00, 1979-05-27 07:32:00Z] }',
    "note = '''literal", "text'''", 'other = """basic', 'text"""', '',
  ].join('\n')
  assert.equal(editCodexConfig(source, command, true), source)
})

test('one unreadable config stops an all-harness run before anything is changed', async (t) => {
  const f = await fixture(t)
  const settings = path.join(f.home, '.claude', 'settings.json')
  const codexBefore = '# mine\n[other]\nkeep = 42\n'
  await f.write(settings, '{broken')
  await f.write(f.codex, codexBefore)
  await f.write(f.antigravity, '{"env":{"QA":"keep"}}\n')
  for (const extra of [[], ['--dry-run']]) {
    const result = f.runFailure('--harness', 'all', ...extra)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /Nothing was changed/)
    assert.match(result.stderr, /settings\.json/)
    assert.equal(await fs.readFile(f.codex, 'utf8'), codexBefore)
    assert.equal(await fs.readFile(f.antigravity, 'utf8'), '{"env":{"QA":"keep"}}\n')
    assert.equal(await fs.readFile(settings, 'utf8'), '{broken')
  }
})

test('Antigravity bare uninstall keeps a pre-existing empty server table', async (t) => {
  const f = await fixture(t)
  const before = '{"mcpServers":{}}\n'
  await f.write(f.antigravity, before)
  const { ino } = await fs.stat(f.antigravity)
  f.run('--harness', 'antigravity', '--uninstall')
  assert.equal(await fs.readFile(f.antigravity, 'utf8'), before)
  assert.equal((await fs.stat(f.antigravity)).ino, ino)
})

test('Antigravity keeps the file’s own layout and takes back the table it added', async (t) => {
  const f = await fixture(t)
  for (const before of ['{\r\n    "env": { "QA": "keep" }\r\n}\r\n', '{ "env": { "QA": "keep" } }\n',
    '{ "mcpServers": { "other": {"args": ["}", "\\\""]} } }',
    '{"env":{"QA":"keep"}}\n', '{\n    "env": {\n        "QA": "keep"\n    }\n}', '{\n\t"env": {\n\t\t"QA": "keep"\n\t}\n}\n']) {
    await f.write(f.antigravity, before)
    f.run('--harness', 'antigravity')
    const installed = await fs.readFile(f.antigravity, 'utf8')
    assert.deepEqual(JSON.parse(installed).mcpServers.righthtml, command)
    assert.equal(installed.endsWith('\n'), before.endsWith('\n'))
    if (before.includes('\r\n')) assert.doesNotMatch(installed, /(?<!\r)\n/)
    f.run('--harness', 'antigravity', '--uninstall')
    assert.equal(await fs.readFile(f.antigravity, 'utf8'), before)
  }
})

test('Antigravity indents closing braces when installing into empty objects', async (t) => {
  const f = await fixture(t)
  const expected = JSON.stringify({ mcpServers: { righthtml: command } }, null, 2) + '\n'
  for (const before of ['{\n  "mcpServers": {}\n}\n', '{\n}\n', '{\n  "mcpServers": {\n  }\n}\n']) {
    await f.write(f.antigravity, before)
    f.run('--harness', 'antigravity')
    assert.equal(await fs.readFile(f.antigravity, 'utf8'), expected)
  }
})

test('Antigravity uninstalls a newly created config to an empty object', async (t) => {
  const f = await fixture(t)
  f.run('--harness', 'antigravity')
  const installed = await fs.readFile(f.antigravity, 'utf8')
  for (const ending of ['\n', '\r\n', '']) {
    const source = installed.trimEnd().replaceAll('\n', ending || '\n') + ending
    await f.write(f.antigravity, source)
    f.run('--harness', 'antigravity', '--uninstall')
    assert.equal(await fs.readFile(f.antigravity, 'utf8'), '{}' + ending)
  }
})

test('Codex accepts a dotted key that adds to the parent of a deeper table', () => {
  const entry = { command: 'node', args: ['x'] }
  for (const source of [
    '[a.b.c]\nx = 1\n[a]\nb.d = 2\n',
    '[[a.b.c]]\nx = 1\n[a]\nb.d = 2\n',
    '[projects."/r".mcp_servers.other]\nenabled = true\n\n[projects."/r"]\ntrust_level = "trusted"\nmcp_servers.another.enabled = false\n',
  ]) {
    assert.ok(editCodexConfig(source, entry, false).startsWith(source), source)
  }
  // a declared table still cannot be reopened with a dotted key
  assert.throws(() => editCodexConfig('[a.b]\nx = 1\n[a]\nb.d = 2\n', entry, false), /conflicting key/)
})

test('Codex refuses control characters in comments and an array of MCP servers', () => {
  const entry = { command: 'node', args: ['x'] }
  for (const bad of ['# a \u0000 b\na = 1\n', 'a = 1 # \u007f\n', '# a \r b\na = 1\n', '[[mcp_servers]]\nname = "x"\n']) {
    assert.throws(() => editCodexConfig(bad, entry, false), /line \d+/, JSON.stringify(bad))
  }
  assert.ok(editCodexConfig('# tab\there\na = 1\n', entry, false))
})

test('Codex uninstall takes the comments that end its own table at the end of the file', () => {
  const source = '[other]\nx = 1\n\n[mcp_servers.righthtml]\ncommand = "old"\n# trailing comment\n'
  assert.equal(editCodexConfig(source, { command: 'node', args: [] }, true), '[other]\nx = 1\n\n')
})

test('Antigravity refuses a config with duplicate keys', async () => {
  const { editAntigravityConfig } = await import('../scripts/antigravity-config.mjs')
  const entry = { command: 'node', args: [] }
  for (const source of [
    '{"mcpServers":{"righthtml":{"command":"old"}},"mcpServers":{}}',
    '{"mcpServers":{"righthtml":{"command":"a"},"righthtml":{"command":"b"}}}',
  ]) {
    for (const uninstall of [false, true]) assert.throws(() => editAntigravityConfig(source, entry, uninstall), /duplicate keys/)
  }
})

test('Codex closes a parent table once a dotted key has added to it', () => {
  const entry = { command: 'node', args: [] }
  assert.throws(() => editCodexConfig('[a.b.c]\nx = 1\n[a]\nb.d = 2\n[a.b]\ny = 3\n', entry, false), /conflicting key b/)
})

test('Codex uninstall takes the comment above a subtable it removes', () => {
  const source = '[other]\nx = 1\n\n[mcp_servers.righthtml]\ncommand = "old"\n# about env\n[mcp_servers.righthtml.env]\nFOO = "1"\n\n# keep\n[z]\n'
  assert.equal(editCodexConfig(source, { command: 'node', args: [] }, true), '[other]\nx = 1\n\n\n# keep\n[z]\n')
})

test('Antigravity leaves top-level members alone, keeps large numbers and odd env names', async () => {
  const { editAntigravityConfig } = await import('../scripts/antigravity-config.mjs')
  const entry = { command: 'node', args: [] }
  const top = '{\n  "righthtml": { "mine": true },\n  "other": 1\n}\n'
  const installed = editAntigravityConfig(top, entry, false)
  assert.deepEqual(JSON.parse(installed).righthtml, { mine: true })
  assert.equal(JSON.parse(installed).other, 1)
  assert.equal(editAntigravityConfig(installed, entry, true).includes('"mine": true'), true)

  const odd = '{"mcpServers":{"righthtml":{"command":"old","big":12345678901234567890,"env":{"__proto__":"x","RIGHTHTML_ROOT":"/r"}}}}'
  const out = editAntigravityConfig(odd, entry, false)
  assert.ok(out.includes('12345678901234567890'))
  assert.ok(out.includes('"__proto__":"x"') || out.includes('"__proto__": "x"'))
  assert.ok(out.includes('RIGHTHTML_ROOT'))
  assert.equal(editAntigravityConfig(out, entry, false), out)
})

test('Codex reads a quoted or escaped key when looking for an inline table', () => {
  const entry = { command: 'node', args: ['x'] }
  for (const line of ['"comm\\u0061nd" = { custom = "keep" }', '"\\u0061rgs" = { custom = "keep" }', "'command' = { a = 1 }"]) {
    assert.throws(() => editCodexConfig(`[mcp_servers.righthtml]\n${line}\n`, entry, false), /must be a plain value/, line)
  }
  // a key that is not a pattern, and a value that only looks like a table
  const odd = '[mcp_servers.righthtml]\ncommand = "a={"\n"(" = "keep"\n'
  assert.ok(editCodexConfig(odd, entry, false).includes('"(" = "keep"'))
})

test('an earlier marketplace registered for this same folder is removed before the install', async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'same-folder-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  const repo = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
  const plugins = path.join(home, '.claude', 'plugins')
  await fs.mkdir(plugins, { recursive: true })
  await fs.writeFile(path.join(plugins, 'installed_plugins.json'), JSON.stringify({ plugins: { 'markitright@markitright': [{ scope: 'user' }] } }))
  await fs.writeFile(
    path.join(plugins, 'known_marketplaces.json'),
    JSON.stringify({ markitright: { source: { source: 'directory', path: repo } }, elsewhere: { source: { source: 'directory', path: '/somewhere/else' } } }),
  )
  const bin = path.join(home, 'fake-claude')
  await fs.writeFile(bin, '#!/bin/sh\nprintf "claude %s\\n" "$*"\n')
  await fs.chmod(bin, 0o700)
  const env = { ...process.env, CLAUDE_BIN: bin, CLAUDE_CONFIG_DIR: path.join(home, 'unused') }
  const installer = fileURLToPath(new URL('../scripts/install.mjs', import.meta.url))
  const output = execFileSync(process.execPath, [installer, '--home', home, '--harness', 'claude'], { encoding: 'utf8', env })
  const ran = output.split('\n').filter((line) => line.startsWith('claude '))
  const installAt = ran.findIndex((line) => line.startsWith('claude plugin install righthtml '))
  assert.deepEqual(ran.slice(0, installAt), [
    'claude plugin uninstall markitright@markitright --scope user --keep-data',
    'claude plugin marketplace remove markitright --scope user',
  ])
  assert.ok(!output.includes('elsewhere'))
})
