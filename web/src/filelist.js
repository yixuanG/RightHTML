// What the file picker lists for a query, shared by the web editor and the T3 Code panel.
export function fuzzy(q, s) {
  q = q.toLowerCase()
  s = s.toLowerCase()
  let i = 0
  let score = 0
  let last = -1
  for (const c of q) {
    const j = s.indexOf(c, i)
    if (j < 0) return -1
    score += j === last + 1 ? 3 : 1
    last = j
    i = j + 1
  }
  return score - s.length * 0.01
}

// `files`: { rel, path, recent }, recent ones first. Returns rows in the order shown:
// { file, group: 'recent' | 'project' | null } (groups only without a query), then
// { create } with the path a new file would get. "about" offers about.html.
export function pickRows(files, query, limit = 60) {
  const q = query.trim()
  const found = q
    ? files
        .map((f) => [fuzzy(q, f.rel), f])
        .filter(([score]) => score >= 0)
        .sort((a, b) => b[0] - a[0])
        .map(([, file]) => ({ file, group: null }))
    : files.map((file) => ({ file, group: file.recent ? 'recent' : 'project' }))
  const rows = found.slice(0, limit)
  const name = /\.html?$/i.test(q) ? q : /^[^\\:*?"<>|]*[^\\:*?"<>|/.\s]$/.test(q) && !/\.[A-Za-z0-9]{1,5}$/.test(q) ? `${q}.html` : null
  if (name && !files.some((f) => f.rel === name || f.path === name)) rows.push({ create: name })
  return rows
}
