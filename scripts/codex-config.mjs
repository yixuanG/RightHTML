import { LEGACY_PRODUCT_SLUGS, PRODUCT_SLUG } from '../server/product.mjs'

import { readToml } from './toml.mjs'

const trivia = /^\s*(?:#.*)?$/
// This name and every earlier one: an install leaves one table, an uninstall none.
const managed = new Set([PRODUCT_SLUG, ...LEGACY_PRODUCT_SLUGS])
// What the installer owns in the table; every other line in it is the person's.
const OWNED = ['command', 'args']
// Environment variable names of the earlier products, and the current prefix.
const ENV_PREFIX = `${PRODUCT_SLUG.toUpperCase().replaceAll('-', '_')}_`
const LEGACY_ENV_PREFIXES = LEGACY_PRODUCT_SLUGS.map((slug) => `${slug.toUpperCase().replaceAll('-', '_')}_`)

const bareKey = /^[A-Za-z0-9_-]+$/
const tomlKey = (key) => (bareKey.test(key) ? key : JSON.stringify(key))

// The key as written, with an earlier prefix swapped for the current one; null when
// the text does not spell the prefix plainly (an escape in a quoted key).
function renamedKey(text) {
  const quote = /^["']/.test(text) ? text[0] : ''
  const inner = text.slice(quote.length)
  const prefix = LEGACY_ENV_PREFIXES.find((p) => inner.startsWith(p))
  return prefix ? quote + ENV_PREFIX + inner.slice(prefix.length) : null
}

// Whether the value on an assignment line opens an inline table. The key may be
// quoted, with anything in it, so the line is walked to its first = outside quotes.
function inlineTable(line) {
  let quote = ''
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quote) {
      if (char === '\\' && quote === '"') i++
      else if (char === quote) quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '=') return /^\s*\{/.test(line.slice(i + 1))
  }
  return false
}

export function editCodexConfig(input, entry, uninstall) {
  const bom = input.startsWith('﻿') ? '﻿' : ''
  const source = input.slice(bom.length)
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const newline = source.match(/\r?\n/)?.[0] ?? '\n'
  const owned = {
    command: `command = ${JSON.stringify(entry.command)}`,
    args: `args = ${JSON.stringify(entry.args)}`,
  }
  const block = [`[mcp_servers.${PRODUCT_SLUG}]`, owned.command, owned.args, ''].join(newline)

  const keySpans = []
  const values = []
  const sections = readToml(
    source,
    ([scope, name], line, depth) => {
      if (scope === 'mcp_servers' && !name) throw new Error(`line ${line}: Use an [mcp_servers] table instead of an inline MCP config`)
      if (depth < 2 && scope === 'mcp_servers' && managed.has(name)) {
        throw new Error(`line ${line}: Define ${name} in its own [mcp_servers.${name}] table`)
      }
    },
    {
      onKey: (path, span) => {
        if (path[0] === 'mcp_servers' && managed.has(path[1])) keySpans.push({ path, ...span })
      },
      onValue: (path, startLine, endLine) => {
        if (path[0] === 'mcp_servers' && managed.has(path[1])) values.push({ path, startLine, endLine })
      },
    },
  )
  for (const { start, keys, array } of sections) {
    if (array && keys[0] === 'mcp_servers' && keys.length < 3) {
      throw new Error(`line ${start + 1}: Use [mcp_servers.<name>] tables instead of an array of MCP servers`)
    }
  }
  const generation = (section) => (section.keys[0] === 'mcp_servers' && managed.has(section.keys[1]) ? section.keys[1] : null)

  // The entry kept on install: the current name, else the newest earlier name present.
  const present = new Set(sections.map(generation).filter(Boolean))
  const kept = uninstall ? null : [PRODUCT_SLUG, ...LEGACY_PRODUCT_SLUGS].find((slug) => present.has(slug)) ?? null
  if (kept) {
    for (const section of sections) {
      if (generation(section) === kept && section.keys.length > 2 && OWNED.includes(section.keys[2])) {
        throw new Error(`line ${section.start + 1}: ${section.keys[2]} of [mcp_servers.${kept}] must be a plain value, not a table`)
      }
    }
    for (const { path, startLine } of values) {
      const inline = path.length === 3 && inlineTable(lines[startLine - 1])
      if (path[1] === kept && OWNED.includes(path[2]) && (path.length > 3 || inline)) {
        throw new Error(`line ${startLine}: ${path[2]} of [mcp_servers.${kept}] must be a plain value, not a table`)
      }
    }
  }

  // Edits to the kept entry, by 0-based line: the installer's values put in place of
  // the old ones (multi-line values are taken whole), values it lacked added after
  // the header, and table and env names renamed where they stand.
  const replaced = new Map()
  const appended = new Map()
  const renames = new Map()
  const rename = (line, col, end, text) => {
    if (!renames.has(line)) renames.set(line, [])
    renames.get(line).push({ col, end, text })
  }
  let main = null
  if (kept) {
    main = sections.find((section) => generation(section) === kept && section.keys.length === 2) ?? null
    if (main) {
      // where each owned value ends, as a 0-based line
      const at = {}
      for (const { path, startLine, endLine } of values) {
        if (path.length !== 3 || path[1] !== kept || !OWNED.includes(path[2])) continue
        replaced.set(startLine - 1, owned[path[2]] + newline)
        for (let i = startLine; i < endLine; i++) replaced.set(i, '')
        at[path[2]] = endLine - 1
      }
      // a missing command goes under the header, missing args under the command
      const add = (line, text) => appended.set(line, (appended.get(line) ?? '') + text + newline)
      if (at.command === undefined) add(main.start, owned.command)
      if (at.args === undefined) add(at.command ?? main.start, owned.args)
    }
    if (kept !== PRODUCT_SLUG) {
      for (const section of sections) {
        if (generation(section) !== kept) continue
        const header = ['mcp_servers', PRODUCT_SLUG, ...section.keys.slice(2)].map(tomlKey).join('.')
        rename(section.start, section.open, section.close, section.array ? `[[${header}]]` : `[${header}]`)
      }
      // A name the env already has, or that an earlier line just took, is not
      // given out twice: the old-prefixed line stays as it is, still readable.
      const env = keySpans.filter(({ path }) => path[1] === kept && path.length === 4 && path[2] === 'env')
      const taken = new Set(env.map(({ path }) => path[3]))
      for (const { path, line, col, end } of env) {
        const prefix = LEGACY_ENV_PREFIXES.find((p) => path[3].startsWith(p))
        if (!prefix || taken.has(ENV_PREFIX + path[3].slice(prefix.length))) continue
        const text = renamedKey(lines[line - 1].slice(col, end))
        if (text === null) continue
        taken.add(ENV_PREFIX + path[3].slice(prefix.length))
        rename(line - 1, col, end, text)
      }
    }
  }
  const edited = (index) => {
    let line = replaced.get(index) ?? lines[index]
    // right to left, so the columns of the earlier ones stay put
    for (const { col, end, text } of [...(renames.get(index) ?? [])].sort((a, b) => b.col - a.col)) {
      line = line.slice(0, col) + text + line.slice(end)
    }
    const more = appended.get(index)
    if (more) line += (line === '' || line.endsWith('\n') ? '' : newline) + more
    return line
  }

  let cursor = 0
  let updated = bom
  let inserted = false
  for (const [index, section] of sections.entries()) {
    const slug = generation(section)
    if (!slug) continue
    updated += lines.slice(cursor, section.start).join('')
    const next = sections[index + 1]
    let end = next?.start ?? lines.length
    if (slug === kept) {
      // the person's lines stay, with the installer's two values set in them
      if (!main && !inserted) updated += block
      inserted = true
      for (let i = section.start; i < end; i++) updated += edited(i)
      cursor = end
      continue
    }
    // Comments right above the next table belong to it, unless that table goes
    // too. At the end of the file they are ours.
    const nextGoes = next && generation(next) && generation(next) !== kept
    if (next && !nextGoes) while (end > section.start + 1 && trivia.test(lines[end - 1].trimEnd())) end--
    cursor = end
  }
  updated += lines.slice(cursor).join('')
  if (!uninstall && !kept) {
    if (updated.length > bom.length && !updated.endsWith('\n')) updated += newline
    updated += block
  }
  return updated
}
