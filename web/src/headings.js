// The outline's headings, from the source: the list does not depend on what the page's
// scripts have drawn yet. Shared by the web editor and the T3 Code panel.
import { textOf } from '../../html-core/index.mjs'

export function headings(index) {
  const items = index.list
    .filter((e) => /^h[1-6]$/.test(e.tag))
    .map((e) => ({ level: Number(e.tag[1]), text: textOf(e.node).replace(/\s+/g, ' ').trim(), loc: e.loc }))
    .filter((i) => i.text)
  const min = Math.min(...items.map((i) => i.level))
  return items.map((i) => ({ ...i, depth: i.level - min }))
}

// The heading a place in the source falls under.
export const headingAt = (items, loc) => (loc == null ? null : (items.findLast((i) => i.loc <= loc)?.loc ?? null))
