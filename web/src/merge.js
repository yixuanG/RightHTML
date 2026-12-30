// Keeping both sides when a file changed on disk while it has edits here (the usual case:
// the agent rewrites one paragraph while the person types in another). Only when that is
// beyond doubt: the two sides' changes are apart, the element edited here was not
// touched by the other side at all, and the merged page has exactly the elements that
// both sides' changes leave. Anything else is for the person.
import { elementAtRange, indexElements, lineOf, lineStarts } from '../../html-core/index.mjs'
import { lcsMatch } from './diff.js'

// The parts of `to` that differ from `base`, as line ranges: base [from, end) became `lines`.
function changes(base, to) {
  const match = lcsMatch(base, to) // index in `to` -> index in `base`
  const out = []
  let i = 0
  let open = null
  const close = (end) => {
    if (!open) return
    open.end = end
    out.push(open)
    open = null
  }
  for (let j = 0; j < to.length; j++) {
    const k = match.get(j)
    if (k === undefined) (open ??= { from: i, end: i, lines: [] }).lines.push(to[j])
    else {
      if (k > i) open ??= { from: i, end: k, lines: [] }
      close(k)
      i = k + 1
    }
  }
  if (i < base.length) open ??= { from: i, end: base.length, lines: [] }
  close(base.length)
  return out
}

// The tags of a page in order, with their nesting: what an edit elsewhere cannot change.
const shape = (text) => indexElements(text).list.map((e) => `${e.depth}${e.tag}`)

// Is every element edited here, from its first line to its last, as the other side left
// it? (Two people changing two lines of one paragraph are not merged. What was only
// added here has no element of its own yet: the lines beside it are all it needs.)
function untouched(base, mine, theirs) {
  const index = indexElements(base)
  const starts = lineStarts(base)
  const at = (line) => starts[line] ?? base.length
  return mine.every(({ from, end }) => {
    const text = base.slice(at(from), at(end))
    if (!text.trim()) return true
    const a = at(from) + text.length - text.trimStart().length
    const e = elementAtRange(index, a, a + text.trim().length)
    if (!e) return true // the style sheet or a script, line by line
    const first = lineOf(starts, e.start) - 1
    const last = lineOf(starts, Math.max(e.start, e.end - 1)) // one past it, counted from 0
    return !theirs.some((y) => y.from < last && y.end > first)
  })
}

// `mine` and `disk` both come from `base`. Returns the text with both, or null.
export function mergeEdits(base, mine, disk) {
  if (disk === mine || mine === base) return disk
  if (disk === base) return mine
  const lines = base.split('\n')
  const a = changes(lines, mine.split('\n'))
  const b = changes(lines, disk.split('\n'))
  if (!a.length || !b.length) return null
  for (const x of a) for (const y of b) if (x.from <= y.end && y.from <= x.end) return null // touching counts
  if (!untouched(base, a, b)) return null
  const all = [...a, ...b].sort((x, y) => x.from - y.from)
  const out = []
  let at = 0
  for (const c of all) {
    for (; at < c.from; at++) out.push(lines[at])
    for (const line of c.lines) out.push(line)
    at = c.end
  }
  for (; at < lines.length; at++) out.push(lines[at])
  const merged = out.join('\n')
  // The elements each side added or took out must be exactly what the merge has.
  const count = (text) => {
    const n = new Map()
    for (const s of shape(text)) n.set(s, (n.get(s) || 0) + 1)
    return n
  }
  const [o, m, d, r] = [base, mine, disk, merged].map(count)
  for (const key of new Set([...o.keys(), ...m.keys(), ...d.keys(), ...r.keys()])) {
    const n = (c) => c.get(key) || 0
    if (n(r) !== n(m) + n(d) - n(o)) return null
  }
  return merged
}
