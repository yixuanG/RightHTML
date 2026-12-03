// Read TOML without reserializing it. The installer needs table locations and, to
// edit values in place, where each key and each top-level value stands:
//   onKey(path, { line, col, end })      every key segment, `path` the full key so far
//                                        (inside inline tables too), on a 1-based line
//   onValue(path, startLine, endLine)    every key/value line of a table, its lines
const bareKey = /[A-Za-z0-9_-]+/y
const number = /^[+-]?(?:(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?|inf|nan)$/
const based = /^(?:0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/
const date = /^(\d{4})-(\d\d)-(\d\d)(?:[Tt ](.*))?$/
const time = /^(?:[01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?$/

function validDate(value) {
  const match = date.exec(value)
  if (!match) return time.test(value)
  const [, year, month, day, clock] = match
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (!(day >= 1 && day <= days[Number(month) - 1])) return false
  return clock === undefined || time.test(clock.replace(/(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/, ''))
}

export function readToml(source, onAssignment = () => {}, { onKey = () => {}, onValue = () => {} } = {}) {
  source = source.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  const headers = []
  const root = new Map()
  let current = root
  let parent = []
  let pos = 0
  let line = 1

  function take(re) {
    re.lastIndex = pos
    const token = re.exec(source)?.[0]
    if (token) {
      pos += token.length
      line += token.split('\n').length - 1
    }
    return token
  }
  const space = () => take(/[ \t]+/y)
  // Comments may hold tabs but no other control characters.
  const trivia = () => take(/(?:[ \t\n]+|#[^\n\x00-\x08\x0b-\x1f\x7f]*)+/y)
  const fail = (reason) => { throw new Error('line ' + line + ': ' + reason) }
  function eat(token) {
    if (!source.startsWith(token, pos)) return false
    pos += token.length
    return true
  }

  function string(multiline) {
    const quote = source[pos++]
    const triple = multiline && eat(quote.repeat(2))
    let result = ''
    while (pos < source.length) {
      if (eat(quote.repeat(triple ? 3 : 1))) {
        if (triple) for (let i = 0; i < 2 && eat(quote); i++) result += quote
        return result
      }
      if (quote === '"' && eat('\\')) {
        if (triple && take(/[ \t]*\n[ \t\n]*/y)) continue
        const unicode = take(/(?:u[\da-fA-F]{4}|U[\da-fA-F]{8})/y)
        if (unicode) {
          const code = parseInt(unicode.slice(1), 16)
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) fail('invalid Unicode escape')
          result += String.fromCodePoint(code)
        } else {
          const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' }
          const char = source[pos++]
          if (!Object.hasOwn(escapes, char)) fail('invalid string escape')
          result += escapes[char]
        }
      } else {
        const char = source[pos++]
        if (char === '\n' && !triple) fail('unterminated string')
        if (/[\x00-\x08\x0b-\x1f\x7f]/.test(char)) fail('invalid string character')
        if (char === '\n') line++
        result += char
      }
    }
    fail('unterminated string')
  }

  const column = (at) => at - (source.lastIndexOf('\n', at - 1) + 1)
  function keys(spans = []) {
    const names = []
    do {
      space()
      const from = pos
      const name = /["']/.test(source[pos] ?? '') ? string(false) : take(bareKey)
      if (name === undefined) fail('expected key')
      names.push(name)
      spans.push({ line, col: column(from), end: column(pos) })
      space()
    } while (eat('.'))
    return names
  }

  // An array header starts a fresh namespace. Child headers use its latest element.
  function define(scope, names, kind) {
    for (const [i, name] of names.entries()) {
      const last = i === names.length - 1
      const prior = scope.get(name)
      if (last) {
        const allowed = !prior || (kind === 'array' && prior.kind === 'array') ||
          (kind === 'table' && prior.kind === 'implicit')
        if (!allowed) fail('duplicate or conflicting key ' + name)
        const children = kind === 'table' && prior ? prior.children : new Map()
        scope.set(name, { kind, children })
        return children
      }
      // A dotted key may add to a table that only exists as the parent of a
      // deeper header, such as b after [a.b.c]. It may not reopen a declared one.
      const open = prior?.kind === 'dotted' || prior?.kind === 'implicit'
      if (prior?.kind === 'value' || (kind === 'value' && prior && !open)) fail('conflicting key ' + name)
      // From here on the table is closed to a header of its own.
      if (kind === 'value' && prior?.kind === 'implicit') prior.kind = 'dotted'
      if (!prior) scope.set(name, { kind: kind === 'value' ? 'dotted' : 'implicit', children: new Map() })
      scope = scope.get(name).children
    }
  }

  function assignment(scope, topLevel, prefix) {
    const startLine = line
    const spans = []
    const names = keys(spans)
    if (!eat('=')) fail('expected =')
    if (topLevel) onAssignment([...parent, ...names], line, parent.length)
    define(scope, names, 'value')
    const path = [...prefix, ...names]
    spans.forEach((span, i) => onKey(path.slice(0, prefix.length + i + 1), span))
    space()
    value(path)
    if (topLevel) onValue(path, startLine, line)
  }

  function value(path) {
    if (/["']/.test(source[pos] ?? '')) return string(true)
    if (eat('[')) {
      trivia()
      while (!eat(']')) {
        if (pos === source.length) fail('unterminated array')
        value(path)
        trivia()
        if (eat(']')) return
        if (!eat(',')) fail('expected comma or closing bracket')
        trivia()
      }
      return
    }
    if (eat('{')) {
      const fields = new Map()
      space()
      if (eat('}')) return
      do {
        space()
        assignment(fields, false, path)
        space()
      } while (eat(','))
      if (!eat('}')) fail('unterminated inline table')
      return
    }
    const atom = take(/(?:\d{4}-\d\d-\d\d (?=\d\d:))?[^ \t\n,#}\]]+/y)
    if (!atom || !(atom === 'true' || atom === 'false' || number.test(atom) || based.test(atom) || validDate(atom))) {
      fail('expected a TOML value')
    }
  }

  trivia()
  while (pos < source.length) {
    if (eat('[')) {
      const open = column(pos - 1)
      const array = eat('[')
      parent = keys()
      if (!eat(array ? ']]' : ']')) fail('not a valid table header')
      // open, close: columns of the header's first and past its last bracket
      headers.push({ start: line - 1, keys: parent, array, open, close: column(pos) })
      current = define(root, parent, array ? 'array' : 'table')
    } else {
      assignment(current, true, parent)
    }
    space()
    take(/#[^\n\x00-\x08\x0b-\x1f\x7f]*/y)
    if (pos < source.length && source[pos] !== '\n') fail('unexpected trailing content')
    trivia()
  }
  return headers
}
