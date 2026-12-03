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
