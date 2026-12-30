// Line diff for the conflict view (LCS over lines, common prefix/suffix trimmed).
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

// What the conflict view shows: the changed lines with a little around them, and how
// many separate changes there are. Rows: { t: ' ' | '+' | '-' | 'gap', s }.
export function diffView(disk, mine, context = 2) {
  // within one change: what was there, then what is there now
  const rows = []
  for (const r of lineDiff(disk, mine)) {
    let at = rows.length
    if (r.t === '-') while (at > 0 && rows[at - 1].t === '+') at--
    rows.splice(at, 0, r)
  }
  const near = new Set()
  let hunks = 0
  rows.forEach((r, i) => {
    if (r.t === ' ') return
    if (!i || rows[i - 1].t === ' ') hunks++
    for (let k = i - context; k <= i + context; k++) near.add(k)
  })
  const out = []
  rows.forEach((r, i) => {
    if (near.has(i)) out.push(r)
    else if (out.at(-1)?.t !== 'gap') out.push({ t: 'gap', s: '' })
  })
  return { rows: out, hunks }
}

// What turns one text into the other, as editor changes [{ from, to, insert }] by whole
// lines: the source view follows an outside change without losing the cursor.
export function lineChanges(before, after) {
  const A = before.split('\n')
  const B = after.split('\n')
  const match = lcsMatch(A, B)
  const starts = [0]
  for (const line of A) starts.push(starts.at(-1) + line.length + 1)
  const out = []
  let i = 0
  let j = 0
  const change = (iEnd, jEnd) => {
    if (iEnd === i && jEnd === j) return
    // at the end of the text the line break before the change belongs to it
    const last = iEnd === A.length
    const lines = B.slice(j, jEnd)
    const from = last && i > 0 ? starts[i] - 1 : starts[i]
    const to = last ? before.length : starts[iEnd]
    const insert = last ? (i > 0 && lines.length ? '\n' : '') + lines.join('\n') : lines.map((l) => `${l}\n`).join('')
    out.push({ from, to, insert })
  }
  for (let k = 0; k < B.length; k++) {
    const m = match.get(k)
    if (m === undefined) continue
    change(m, k)
    i = m + 1
    j = k + 1
  }
  change(A.length, B.length)
  return out
}
