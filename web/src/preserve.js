// Block-level lossless writeback.
// Milkdown re-serializes the whole document with remark-stringify, which rewrites
// list markers, emphasis marks, blank lines, tables... To keep diffs minimal we map
// each top-level ProseMirror node to its original source slice (via the mdast
// positions of the same remark processor), and on save emit the original slice for
// every block whose serialization did not change. Only edited/new blocks are
// re-serialized. Unchanged documents round-trip byte-for-byte.

// The body part is optional so an empty block (`---` directly followed by `---`) closes at once.
const FM = /^(---\r?\n(?:[\s\S]*?\r?\n)??(?:---|\.\.\.)[ \t]*(?:\r?\n|$))/

// A leading BOM travels with the frontmatter prefix, so the body handed to the
// parser and the body we slice from share the same offsets.
export function splitFrontmatter(src) {
  const bom = src.charCodeAt(0) === 0xfeff ? '﻿' : ''
  const rest = bom ? src.slice(1) : src
  const m = rest.match(FM)
  const fm = bom + (m ? m[1] : '')
  return { fm, body: src.slice(fm.length) }
}

export function topNodes(doc) {
  const nodes = []
  doc.forEach((n) => nodes.push(n))
  while (nodes.length && nodes[nodes.length - 1].type.name === 'paragraph' && nodes[nodes.length - 1].content.size === 0)
    nodes.pop()
  return nodes
}

// Longest common subsequence over block strings -> Map(curIndex -> baseIndex)
export function lcsMatch(a, b) {
  const n = a.length
  const m = b.length
  const match = new Map()
  // trim common prefix / suffix first: the usual edit touches one block
  let p = 0
  while (p < n && p < m && a[p] === b[p]) match.set(p, p), p++
  let s = 0
  while (s < n - p && s < m - p && a[n - 1 - s] === b[m - 1 - s]) match.set(m - 1 - s, n - 1 - s), s++
  const A = a.slice(p, n - s)
  const B = b.slice(p, m - s)
  if (!A.length || !B.length) return match
  if (A.length * B.length > 4_000_000) return match
  const W = B.length + 1
  const dp = new Uint32Array((A.length + 1) * W)
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--)
      dp[i * W + j] = A[i] === B[j] ? dp[(i + 1) * W + j + 1] + 1 : Math.max(dp[(i + 1) * W + j], dp[i * W + j + 1])
  let i = 0
  let j = 0
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) match.set(j + p, i + p), i++, j++
    else if (dp[(i + 1) * W + j] >= dp[i * W + j + 1]) i++
    else j++
  }
  return match
}

export class Preserver {
  constructor({ serialize, schema, parse, parseRaw }) {
    this.serialize = serialize
    this.schema = schema
    this.parse = parse
    this.parseRaw = parseRaw
    this.rebase('', null)
  }

  serNode(node) {
    try {
      return this.serialize(this.schema.topNodeType.create(null, [node])).replace(/\s+$/, '')
    } catch {
      return node.textContent
    }
  }

  // `source` is the full file text the editor was loaded from; `doc` the PM doc it produced.
  rebase(source, doc) {
    this.source = source
    const { fm, body } = splitFrontmatter(source)
    this.fm = fm
    this.origFm = fm
    this.body = body
    this.base = doc ? topNodes(doc).map((n) => this.serNode(n)) : []
    this.ranges = null
    if (!doc) return
    try {
      // Candidates, best first: the transformed tree (what the editor was built
      // from), then the raw parse. Crepe's transforms create some blocks without a
      // source position (a standalone image becomes `image-block`), which the raw
      // tree still has. Definitions are never editor blocks; they live in gaps.
      const pick = (tree) => (tree?.children || []).filter((k) => k.position && k.type !== 'definition')
      const cands = [pick(this.parse(body))]
      if (this.parseRaw) cands.push(pick(this.parseRaw(body)))
      const kids = cands.find((c) => c.length === this.base.length)
      if (kids) this.ranges = kids.map((k) => [k.position.start.offset, k.position.end.offset])
      else
        this.unmappedReason = `block count mismatch: ${cands.map((c) => `mdast ${c.length} [${c.map((k) => k.type).join(',')}]`).join(' / ')} vs editor ${this.base.length}`
    } catch (err) {
      this.ranges = null
      this.unmappedReason = `parse failed: ${err?.message || err}`
    }
    if (!this.ranges) console.warn('[righthtml] block mapping off:', this.unmappedReason)
  }

  get isMapped() {
    return !!this.ranges
  }

  // Does `body` still parse to `n` top-level blocks (counted the way rebase does)?
  sameShape(body, n) {
    try {
      const pick = (tree) => (tree?.children || []).filter((k) => k.position && k.type !== 'definition')
      if (pick(this.parse(body)).length === n) return true
      return !!this.parseRaw && pick(this.parseRaw(body)).length === n
    } catch {
      return true // can't check: keep the spliced output rather than rewrite everything
    }
  }

  // Whole-document serialization, blocks joined by a blank line.
  plain(fm, cur) {
    let out = ''
    const blocks = []
    cur.forEach((piece) => {
      // an empty paragraph serializes to '': keep its index, add no blank lines
      if (!piece) return blocks.push([fm.length + out.length, fm.length + out.length])
      if (out) out += '\n\n'
      blocks.push([fm.length + out.length, fm.length + out.length + piece.length])
      out += piece
    })
    if (out) out += '\n'
    return { text: fm + out, blocks, preserved: false }
  }

  setFrontmatter(fm) {
    this.fm = fm
  }

  // -> { text, blocks: [[start, end]] (offsets into text, one per top-level node), preserved }
  output(doc) {
    const cur = topNodes(doc).map((n) => this.serNode(n))
    const fm = this.fm
    const unchanged = cur.length === this.base.length && cur.every((s, i) => s === this.base[i])

    if (unchanged && fm === this.origFm) {
      const blocks = this.ranges
        ? this.ranges.map(([s, e]) => [s + fm.length, e + fm.length])
        : approxBlocks(this.source, fm.length, cur)
      return { text: this.source, blocks, preserved: true }
    }

    if (!this.ranges) return this.plain(fm, cur)

    const match = lcsMatch(this.base, cur)
    const pair = pairEdited(match, this.base.length, cur.length)
    const R = this.ranges
    const body = this.body
    let out = ''
    const blocks = []
    let prevBase = -2
    // Gap k is the source text before base block k (k = R.length: after the last).
    // Gaps can hold things the editor doesn't show as blocks (link reference
    // definitions, HTML comments); track which ones we emit so none are lost.
    const emitted = new Set()
    const gap = (k) => (k === 0 ? body.slice(0, R[0][0]) : k === R.length ? body.slice(R[k - 1][1]) : body.slice(R[k - 1][1], R[k][0]))
    for (let j = 0; j < cur.length; j++) {
      const i = match.has(j) ? match.get(j) : pair.get(j)
      let sep
      if (j === 0) sep = i === 0 ? (emitted.add(0), gap(0)) : ''
      else if (i !== undefined && prevBase === i - 1) sep = (emitted.add(i), gap(i))
      else sep = '\n\n'
      out += sep
      let piece
      if (i === undefined) piece = cur[j]
      else if (match.has(j)) piece = body.slice(R[i][0], R[i][1])
      else piece = mergeLines(body.slice(R[i][0], R[i][1]), this.base[i], cur[j])
      blocks.push([fm.length + out.length, fm.length + out.length + piece.length])
      out += piece
      prevBase = i === undefined ? -2 : i
    }
    if (cur.length) {
      const j = cur.length - 1
      const last = match.has(j) ? match.get(j) : pair.get(j)
      const keepTail = last !== undefined && last === this.base.length - 1
      if (keepTail) emitted.add(R.length)
      const lost = []
      if (R.length)
        for (let k = 0; k <= R.length; k++) {
          if (emitted.has(k)) continue
          const t = gap(k).trim()
          if (t) lost.push(t)
        }
      if (lost.length) out += '\n\n' + lost.join('\n\n')
      out += keepTail ? gap(R.length) : '\n'
    }
    // Splicing original slices next to fresh ones can change structure (an
    // unclosed fence swallowing a new table, an indented list absorbing a sibling).
    // If the result no longer parses to the editor's block count, write the plain
    // serialization instead of a file whose structure differs from what you see.
    if (!this.sameShape(out, cur.length)) return this.plain(fm, cur)
    return { text: fm + out, blocks, preserved: false }
  }
}

// Pair each edited block with the original block it replaced: inside every gap
// between LCS anchors, unmatched current blocks take the unmatched base blocks
// in order. -> Map(curIndex -> baseIndex) for edited (not identical) blocks.
export function pairEdited(match, nBase, nCur) {
  const pair = new Map()
  let pb = -1
  let pc = -1
  const flush = (bEnd, cEnd) => {
    const k = Math.min(bEnd - pb - 1, cEnd - pc - 1)
    for (let t = 1; t <= k; t++) pair.set(pc + t, pb + t)
  }
  for (let j = 0; j < nCur; j++) {
    if (!match.has(j)) continue
    const i = match.get(j)
    flush(i, j)
    pb = i
    pc = j
  }
  flush(nBase, nCur)
  return pair
}

const PREFIX = /^[ \t]*(?:(?:[*+-]|\d+[.)]|>)[ \t]+(?:\[[ xX]\][ \t]+)?)*/
const FENCE = /^[ \t>]*(?:```|~~~)/m
const CHECK = /\[[ xX]\]/
// prefix with the task checkbox state blanked, for matching
const normPrefix = (p) => p.replace(/\[[xX]\]/g, '[ ]')
// original prefix carrying the checkbox state of the serialized one
const withCheck = (op, cp) => {
  const c = cp.match(CHECK)
  return c && CHECK.test(op) ? op.replace(CHECK, c[0]) : op
}

// Re-serialize an edited block line by line: lines whose serialization did not
// change keep their original bytes, changed lines keep the original indent and
// list/quote marker. Falls back to the plain serialization when the original and
// its serialization don't line up 1:1.
export function mergeLines(orig, baseSer, curSer) {
  // Code blocks serialize their body verbatim: use the editor's exact text.
  if (FENCE.test(orig) || FENCE.test(curSer)) return curSer
  const O = orig.split('\n')
  const B = baseSer.split('\n')
  const C = curSer.split('\n')
  if (O.length !== B.length) return curSer
  const m = lcsMatch(B, C) // C index -> B index
  const pair = pairEdited(m, B.length, C.length)
  // serialized prefix -> original prefix, learned from every original line, so a
  // new list item gets the same bullet as its siblings (a different bullet char
  // would start a new list in CommonMark). Keys ignore the task checkbox state so
  // ticking an item keeps its bullet.
  const learned = new Map()
  B.forEach((b, i) => {
    const bp = b.match(PREFIX)[0]
    if (bp && !learned.has(normPrefix(bp))) learned.set(normPrefix(bp), O[i].match(PREFIX)[0])
  })
  return C.map((line, j) => {
    if (m.has(j)) return O[m.get(j)]
    const cp = line.match(PREFIX)[0]
    if (!cp) return line
    if (pair.has(j)) {
      const i = pair.get(j)
      const bp = B[i].match(PREFIX)[0]
      if (normPrefix(bp) === normPrefix(cp)) return withCheck(O[i].match(PREFIX)[0], cp) + line.slice(cp.length)
    }
    const op = learned.get(normPrefix(cp))
    return op === undefined ? line : withCheck(op, cp) + line.slice(cp.length)
  }).join('\n')
}

function approxBlocks(text, start, pieces) {
  const blocks = []
  let at = start
  for (const p of pieces) {
    const probe = p.split('\n').find((l) => l.trim()) || p
    const idx = text.indexOf(probe.trim().slice(0, 40), at)
    const s = idx >= 0 ? idx : at
    blocks.push([s, Math.min(text.length, s + p.length)])
    at = s + 1
  }
  return blocks
}

export function lineAt(text, offset) {
  let n = 1
  const end = Math.min(offset, text.length)
  for (let i = 0; i < end; i++) if (text.charCodeAt(i) === 10) n++
  return n
}

const MARKER = /^\s*(?:[#>]+|[*+-](?:\s+\[[ xX]\])?|\d+[.)]|\|)\s*/
export const normLine = (l) =>
  l
    .replace(MARKER, '')
    .replace(/[*_`~|\\]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()

// Source lines of the `nth` fenced code block inside block `idx`, when its body
// is `code`: { open, first, close } (close is 0 for an unclosed fence). List and
// quote markers in front of a line, and indentation the parser strips, are allowed.
export function codeBlockLines(out, idx, code, nth = 0, total = undefined) {
  const range = out.blocks[idx]
  if (!range) return undefined
  const rows = out.text.slice(range[0], range[1]).replace(/\r\n/g, '\n').split('\n')
  const top = lineAt(out.text, range[0])
  const OPEN = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)*[\s>]*(`{3,}|~{3,})/
  const fences = []
  for (let i = 0; i < rows.length; i++) {
    const fence = OPEN.exec(rows[i])
    if (!fence) continue
    const closing = new RegExp('^[\\s>]*' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
    let j = i + 1
    while (j < rows.length && !closing.test(rows[j])) j++
    fences.push([i, j])
    i = j
  }
  // The caller counts every code block. One written without fences, or a line
  // that only looks like a fence, would shift the count: no exact answer then.
  if ((total !== undefined && fences.length !== total) || !fences[nth]) return undefined
  const [i, j] = fences[nth]
  const closed = j < rows.length
  const body = rows.slice(i + 1, j)
  if (!closed) while (body.length && !body[body.length - 1].trim()) body.pop()
  const want = code.replace(/\r\n/g, '\n').split('\n')
  const empty = code === '' && !body.length
  if (!empty && (body.length !== want.length || !body.every((row, n) => row.trimEnd().endsWith(want[n].trimEnd())))) return undefined
  return { open: top + i, first: top + i + 1, close: closed ? top + j : 0 }
}

// Source line of each row of the table that is block `idx`, or undefined when
// the block is not a table of `rows` rows.
export function tableRowLines(out, idx, rows) {
  const range = out.blocks[idx]
  if (!range) return undefined
  const top = lineAt(out.text, range[0])
  const lines = out.text.slice(range[0], range[1]).replace(/\r\n/g, '\n').replace(/\n+$/, '').split('\n')
  if (lines.length !== rows + 1 || !/^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[1] ?? '') || lines.some((line) => !line.includes('|'))) return undefined
  return lines.map((_, i) => top + i).filter((_, i) => i !== 1)
}

const TABLE_RULE = /^\s*\|[\s:|-]*-[\s:|-]*$/

// Narrow a block range to the lines that actually contain the quote. `exact`
// carries line numbers the caller already knows (an end inside a code block).
export function quoteLines(out, fromIdx, toIdx, quoteMd, includesClosingFence = true, exact = {}) {
  const b = out.blocks
  if (!b[fromIdx] || !b[toIdx]) return undefined
  let s = b[fromIdx][0]
  let e = Math.max(s, b[toIdx][1] - 1)
  const selected = quoteMd.split('\n')
  // Milkdown closes an open code block when serializing a partial selection.
  if (!includesClosingFence && /^\s*(?:`{3,}|~{3,})\s*$/.test(selected.at(-1))) selected.pop()
  // A selection inside a table is serialized with a delimiter row of its own.
  const qs = selected.filter((line) => !TABLE_RULE.test(line)).map(normLine).filter(Boolean)
  if (qs.length) {
    const first = qs[0].slice(0, 24)
    const last = qs[qs.length - 1].slice(-24)
    const region = out.text.slice(s, e + 1)
    let off = 0
    let a = -1
    let z = -1
    for (const line of region.split('\n')) {
      const n = normLine(line)
      if (a < 0 && n && n.includes(first)) a = off
      if (a >= 0 && n && n.includes(last)) z = off
      off += line.length + 1
    }
    if (a >= 0) s = s + a
    if (z >= 0 && z >= a) {
      e = b[fromIdx][0] + z
      // Lines of marks alone (a closing code fence) match no words, so the quote's own
      // trailing ones are counted and the range taken that many such lines further.
      const marks = (line) => line.trim() && !normLine(line)
      const raw = selected.filter((line) => line.trim())
      let owed = 0
      while (owed < raw.length && marks(raw[raw.length - 1 - owed])) owed++
      const rest = region.slice(z).split('\n')
      let at = z
      for (let i = 1; i < rest.length && owed > 0; i++) {
        at += rest[i - 1].length + 1
        if (!rest[i].trim()) continue
        if (!marks(rest[i])) break
        e = b[fromIdx][0] + at
        owed--
      }
    }
  }
  const l1 = exact.start ?? lineAt(out.text, s)
  const l2 = Math.max(l1, exact.end ?? lineAt(out.text, e))
  return l1 === l2 ? `${l1}` : `${l1}-${l2}`
}

// Plain line diff for the conflict dialog.
export function lineDiff(a, b) {
  const A = a.split('\n')
  const B = b.split('\n')
  const m = lcsMatch(A, B) // B index -> A index
  const rows = []
  let i = 0
  for (let j = 0; j < B.length; j++) {
    const k = m.get(j)
    if (k === undefined) {
      rows.push({ t: '+', s: B[j] })
      continue
    }
    while (i < k) rows.push({ t: '-', s: A[i++] })
    rows.push({ t: ' ', s: B[j] })
    i = k + 1
  }
  while (i < A.length) rows.push({ t: '-', s: A[i++] })
  return rows
}
