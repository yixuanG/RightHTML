import { LEGACY_PRODUCT_SLUGS, PRODUCT_SLUG } from '../server/product.mjs'

// JSON.parse validates the document first. Scan whole tokens so punctuation in
// quoted keys, command arguments and nested values cannot delimit a member.
function members(text, open) {
  const token = /"(?:\\.|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g
  token.lastIndex = open + 1
  const result = []
  while (true) {
    const key = token.exec(text)
    if (key[0] === '}') break
    token.exec(text) // colon
    const first = token.exec(text)
    let depth = Number(first[0] === '{' || first[0] === '[')
    while (depth) {
      const [next] = token.exec(text)
      if (next === '{' || next === '[') depth++
      if (next === '}' || next === ']') depth--
    }
    result.push({ key: JSON.parse(key[0]), start: key.index, value: first.index, end: token.lastIndex })
    if (token.exec(text)[0] === '}') break
  }
  return result
}

function remove(text, open, fields, field) {
  const i = fields.indexOf(field)
  const previous = fields[i - 1]
  const next = fields[i + 1]
  if (!previous && next) return text.slice(0, open + 1) + text.slice(text.indexOf(',', field.end) + 1)
  const start = previous ? text.indexOf(',', previous.end) : open + 1
  return text.slice(0, start) + text.slice(field.end)
}

const plain = value => !!value && typeof value === 'object' && !Array.isArray(value)
const envPrefix = slug => `${slug.toUpperCase().replaceAll('-', '_')}_`
const ENV_PREFIX = envPrefix(PRODUCT_SLUG)
const LEGACY_ENV_PREFIXES = LEGACY_PRODUCT_SLUGS.map(envPrefix)

// The kept entry with the installer's command and args, its other members as they
// were. From an earlier name, its env variables take the current prefix; a name the
// env already has under the current prefix keeps that value.
function carried(prior, entry, earlier) {
  if (!plain(prior)) return entry
  const value = { ...prior, command: entry.command, args: entry.args }
  if (earlier && plain(prior.env)) {
    // entries, not assignment: a name like __proto__ is a member like any other
    const env = []
    const taken = new Set(Object.keys(prior.env))
    for (const [name, setting] of Object.entries(prior.env)) {
      const old = LEGACY_ENV_PREFIXES.find(p => name.startsWith(p))
      const next = old ? ENV_PREFIX + name.slice(old.length) : name
      // a name already in use keeps its value; the old one stays beside it
      if (old && taken.has(next)) env.push([name, setting])
      else env.push([next, setting]), taken.add(next)
    }
    value.env = Object.fromEntries(env)
  }
  return value
}

const keyLength = (text, at) => /"(?:\\.|[^"\\])*"/y.exec(text.slice(at))[0].length

// The entry's object text with command and args set and earlier env names given the
// current prefix. Everything else is left byte for byte.
function inPlace(object, entry, earlier) {
  const fields = members(object, 0)
  const edits = []
  const owned = { command: JSON.stringify(entry.command), args: JSON.stringify(entry.args) }
  for (const name of Object.keys(owned)) {
    const field = fields.findLast(f => f.key === name)
    if (field) edits.push([field.value, field.end, owned[name]])
  }
  const missing = Object.keys(owned).filter(name => !fields.some(f => f.key === name))
  if (missing.length) {
    // in front of the first member, spaced as that member is
    const gap = fields.length ? object.slice(1, fields[0].start) : ''
    const colon = fields.length ? object.slice(fields[0].start + keyLength(object, fields[0].start), fields[0].value) : ': '
    const added = missing.map(name => `${JSON.stringify(name)}${colon}${owned[name]}`)
    edits.push([1, 1, fields.length ? added.map(member => `${gap}${member},`).join('') : added.join(', ')])
  }
  const env = fields.findLast(f => f.key === 'env')
  if (earlier && env && object[env.value] === '{') {
    const names = members(object, env.value)
    const taken = new Set(names.map(f => f.key))
    for (const field of names) {
      const old = LEGACY_ENV_PREFIXES.find(p => field.key.startsWith(p))
      const next = old && ENV_PREFIX + field.key.slice(old.length)
      if (!old || taken.has(next)) continue
      taken.add(next)
      edits.push([field.start, field.start + keyLength(object, field.start), JSON.stringify(next)])
    }
  }
  let text = object
  for (const [from, to, put] of edits.sort((a, b) => b[0] - a[0])) text = text.slice(0, from) + put + text.slice(to)
  return text
}

// A number JSON.parse would round (a large integer) is kept as it is written.
const exact = (_, value, context) =>
  typeof value === 'number' && JSON.rawJSON && context?.source && String(value) !== context.source ? JSON.rawJSON(context.source) : value

export function editAntigravityConfig(prior, entry, uninstall) {
  const data = prior.trim() ? JSON.parse(prior, exact) : {}
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object in the Antigravity config')
  const servers = Object.hasOwn(data, 'mcpServers') ? data.mcpServers : {}
  if (!servers || typeof servers !== 'object' || Array.isArray(servers)) throw new Error('mcpServers must be a JSON object')
  // JSON.parse keeps the last of two members with one name, and the edit below
  // works on the text. Refuse the file when the two would disagree.
  if (prior.trim()) {
    const top = members(prior, prior.indexOf('{'))
    const tables = top.filter(field => field.key === 'mcpServers')
    const names = tables.length === 1 ? members(prior, tables[0].value).map(field => field.key) : []
    if (tables.length > 1 || new Set(names).size < names.length) {
      throw new Error('The Antigravity config has duplicate keys. Remove the duplicates first')
    }
  }
  const isLegacy = key => LEGACY_PRODUCT_SLUGS.includes(key)
  const managed = key => key === PRODUCT_SLUG || isLegacy(key)
  // The entry kept on install: the current name, else the newest earlier name. The
  // installer owns its command and args; every other member stays as the person set it.
  const kept = uninstall ? null : [PRODUCT_SLUG, ...LEGACY_PRODUCT_SLUGS].find(key => Object.hasOwn(servers, key)) ?? null
  if (kept && plain(servers[kept])) {
    for (const name of ['command', 'args']) {
      if (plain(servers[kept][name])) throw new Error(`${name} of the ${kept} entry must be a plain value, not an object`)
    }
  }
  const value = kept ? carried(servers[kept], entry, kept !== PRODUCT_SLUG) : entry
  const others = Object.keys(servers).some(key => managed(key) && key !== kept)
  const matches = kept === PRODUCT_SLUG && JSON.stringify(servers[PRODUCT_SLUG]) === JSON.stringify(value)
  if (uninstall ? !Object.keys(servers).some(managed) : matches && !others) return prior
  if (!prior.trim()) return JSON.stringify({ mcpServers: { [PRODUCT_SLUG]: entry } }, null, 2) + '\n'

  const root = prior.indexOf('{')
  const top = members(prior, root)
  const table = top.findLast(field => field.key === 'mcpServers')
  if (uninstall && Object.keys(servers).every(managed)) {
    if (top.length === 1) return '{}' + (prior.match(/\r?\n$/)?.[0] ?? '')
    return remove(prior, root, top, table)
  }

  const open = table?.value ?? root
  let text = prior
  let fields = members(text, open)
  // Re-scan after each removal since it also takes one neighboring comma. Without
  // an mcpServers table these are the file's own top-level members: not ours.
  let obsolete
  while (table && (obsolete = fields.find(field => managed(field.key) && field.key !== kept))) {
    text = remove(text, open, fields, obsolete)
    fields = members(text, open)
  }
  if (uninstall || matches) return text

  const newline = prior.includes('\r\n') ? '\r\n' : '\n'
  const unit = prior.trim().includes('\n') ? prior.match(/^([ \t]+)"/m)?.[1] ?? '  ' : ''
  const last = fields.at(-1)
  const indentAt = pos => text.slice(text.lastIndexOf('\n', pos) + 1, pos).match(/^[ \t]*/)[0]
  const indent = last ? indentAt(last.start) : indentAt(open) + unit
  const format = value => JSON.stringify(value, null, unit).replaceAll('\n', newline + indent)
  const existing = table && kept && fields.findLast(field => field.key === kept)
  if (existing) {
    // The key renamed where it stands (an earlier name). In an object, only the
    // installer's two values and the env names change; the rest keeps its bytes.
    const keyEnd = existing.start + keyLength(text, existing.start)
    const body = text[existing.value] === '{' ? inPlace(text.slice(existing.value, existing.end), entry, kept !== PRODUCT_SLUG) : format(value)
    return text.slice(0, existing.start) + JSON.stringify(PRODUCT_SLUG) + text.slice(keyEnd, existing.value) + body + text.slice(existing.end)
  }

  const at = last?.end ?? open + 1
  const key = table ? PRODUCT_SLUG : 'mcpServers'
  const added = table ? value : { [PRODUCT_SLUG]: value }
  const prefix = (last ? ',' : '') + (unit ? newline + indent : '')
  const rest = text.slice(at)
  const suffix = !last && unit && /^[ \t]*}/.test(rest) ? newline + indentAt(open) : ''
  return text.slice(0, at) + prefix + JSON.stringify(key) + (unit ? ': ' : ':') + format(added) + suffix + rest
}
