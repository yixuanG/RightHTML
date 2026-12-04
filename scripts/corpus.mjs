#!/usr/bin/env node
// Phase-0 check of html-core against real HTML files.
//   node scripts/corpus.mjs <dir|file>...
// For every file: instrumenting must not change the parsed tree (other than the
// added attribute and the root put in front of root-relative URLs); a no-op
// content edit of every element must give back the exact bytes; random text and
// attribute edits must only touch their element. Also: whether each page runs
// scripts (the rest the editor shows with scripts blocked), and that the
// scripts-blocked copy keeps no live meta refresh and changes nothing else.
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { applyEdit, hasScripts, indexElements, instrument, isContiguous, LOC_ATTR, parseSource } from '../html-core/index.mjs'

const args = process.argv.slice(2)
if (!args.length) {
  console.error('usage: node scripts/corpus.mjs <dir|file>...')
  process.exit(2)
}

function collect(p, out) {
  const st = fs.statSync(p)
  if (st.isFile()) {
    if (/\.html?$/i.test(p)) out.push(p)
    return out
  }
  for (const name of fs.readdirSync(p)) {
    if (name.startsWith('.') || name === 'node_modules' || name === 'dist') continue
    collect(path.join(p, name), out)
  }
  return out
}

let seed = 42
const rand = (n) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return seed % n
}

const kids = (n) => (n.tagName === 'template' && n.content ? n.content.childNodes : n.childNodes) || []

// Compare two parse trees, ignoring LOC_ATTR on the instrumented one, and with
// `root` taken out of its attribute values and text. An explicit stack: real
// pages nest deeper than the call stack allows.
function sameTree(rootA, rootB, root = '') {
  const unroot = (v) => (root && typeof v === 'string' ? v.split(root).join('') : v)
  const stack = [[rootA, rootB, 'doc']]
  while (stack.length) {
    const [a, b, where] = stack.pop()
    if (a.nodeName !== b.nodeName) return `${where}: ${a.nodeName} vs ${b.nodeName}`
    if (a.nodeName === '#text' || a.nodeName === '#comment') {
      const va = a.value ?? a.data
      const vb = unroot(b.value ?? b.data)
      if (va !== vb) return `${where}: text differs`
      continue
    }
    if (a.attrs) {
      const fa = a.attrs.map((x) => `${x.name}=${x.value}`).join('\u0001')
      const fb = b.attrs.filter((x) => x.name !== LOC_ATTR).map((x) => `${x.name}=${unroot(x.value)}`).join('\u0001')
      if (fa !== fb) return `${where}<${a.tagName}>: attrs differ`
    }
    const ka = kids(a)
    const kb = kids(b)
    if (ka.length !== kb.length) return `${where}<${a.tagName}>: ${ka.length} vs ${kb.length} children`
    // reversed, so the first difference in document order is the one reported
    for (let i = ka.length - 1; i >= 0; i--) stack.push([ka[i], kb[i], `${where}/${a.tagName || a.nodeName}[${i}]`])
  }
  return null
}

// Live <meta http-equiv=refresh> elements (template content is not in the page).
const refreshes = (doc) =>
  indexElements('', doc).list.filter(
    (e) => e.tag === 'meta' && e.node.namespaceURI === 'http://www.w3.org/1999/xhtml' && e.node.attrs.find((a) => a.name === 'http-equiv')?.value.trim().toLowerCase() === 'refresh',
  ).length

// What the editor would send if nothing changed.
const itemsFor = (index, entry) =>
  kids(entry.node).flatMap((n) => {
    if (n.nodeName === '#text') return [{ kind: 'text', value: n.value }]
    if (n.tagName) {
      const l = n.sourceCodeLocation?.startTag?.startOffset
      return l != null && index.byLoc.get(l)?.node === n ? [{ kind: 'el', loc: l }] : null
    }
    return [] // comments vanish in an edit; such elements are skipped below
  })

const files = args.flatMap((a) => collect(path.resolve(a), []))
const ROOT = '/__rh_cap__/f/__rh_root__' // stands for the preview's site root
const totals = { files: 0, failed: 0, elements: 0, noop: 0, text: 0, attr: 0 }
let slowest = { ms: 0, file: '' }

for (const file of files) {
  const source = fs.readFileSync(file, 'utf8')
  const problems = []
  totals.files++
  const t0 = performance.now()
  const index = indexElements(source)
  const inst = instrument(source, { inject: '<script src="/__rh/runtime.js"></script>', index, root: ROOT })
  totals.rebased = (totals.rebased || 0) + inst.split(ROOT).length - 1
  const ms = performance.now() - t0
  if (ms > slowest.ms) slowest = { ms, file, kb: Math.round(source.length / 1024) }

  // 1. instrumented tree == original tree (runtime script removed)
  const withoutRuntime = inst.replace('<script src="/__rh/runtime.js"></script>', '')
  const diff = sameTree(index.doc, parseSource(withoutRuntime), ROOT)
  if (diff) problems.push(`instrument changed the tree: ${diff}`)
  totals.elements += index.list.length
  totals.copies = (totals.copies || 0) + index.copies.length

  // 2. no-op content edit gives back identical bytes, for every closed element
  for (const e of index.list) {
    if (!isContiguous(e)) { totals.rearranged = (totals.rearranged || 0) + 1; continue }
    if (kids(e.node).some((n) => n.nodeName === '#comment')) continue
    if (['script', 'style', 'textarea', 'title', 'template'].includes(e.tag)) continue
    const items = itemsFor(index, e)
    if (items.includes(null)) continue
    const out = applyEdit(source, { type: 'content', loc: e.loc, tag: e.tag, items }, index)
    totals.noop++
    if (out !== source) {
      problems.push(`no-op edit of <${e.tag}> at ${e.loc} changed bytes`)
      break
    }
  }

  // 3. random text edits stay inside their element and parse back as typed
  const textual = index.list.filter((e) => isContiguous(e) && !['script', 'style', 'textarea', 'title', 'template'].includes(e.tag) && kids(e.node).some((n) => n.nodeName === '#text' && n.value.trim()) && !kids(e.node).some((n) => n.nodeName === '#comment') && !itemsFor(index, e).includes(null))
  for (let k = 0; k < Math.min(10, textual.length); k++) {
    const e = textual[rand(textual.length)]
    const items = itemsFor(index, e)
    const ti = items.findIndex((it) => it.kind === 'text' && it.value.trim())
    const typed = `${items[ti].value} 改 <b>&amp; x`
    items[ti] = { kind: 'text', value: typed }
    const out = applyEdit(source, { type: 'content', loc: e.loc, tag: e.tag, items }, index)
    totals.text++
    if (out.slice(0, e.innerStart) !== source.slice(0, e.innerStart) || out.slice(out.length - (source.length - e.innerEnd)) !== source.slice(e.innerEnd)) {
      problems.push(`text edit of <${e.tag}> at ${e.loc} touched bytes outside the element`)
      continue
    }
    const back = indexElements(out).byLoc.get(e.loc)
    const texts = kids(back.node).filter((n) => n.nodeName === '#text').map((n) => n.value)
    if (!texts.includes(typed)) problems.push(`text edit of <${e.tag}> at ${e.loc} did not parse back`)
  }

  // 4. attribute set/remove stays in the start tag
  const withTags = index.list.filter((e) => !['html', 'head', 'script', 'style'].includes(e.tag))
  for (let k = 0; k < Math.min(10, withTags.length); k++) {
    const e = withTags[rand(withTags.length)]
    const set = applyEdit(source, { type: 'attr', loc: e.loc, name: 'data-x', value: 'a"b&c' }, index)
    totals.attr++
    if (set.slice(0, e.start) !== source.slice(0, e.start) || set.slice(e.tagEnd + (set.length - source.length)) !== source.slice(e.tagEnd)) {
      problems.push(`attr set on <${e.tag}> at ${e.loc} touched bytes outside the start tag`)
      continue
    }
    const after = indexElements(set)
    const node = after.byLoc.get(e.loc)?.node
    const got = node?.attrs.find((a) => a.name === 'data-x')?.value
    if (got !== 'a"b&c') problems.push(`attr set on <${e.tag}> at ${e.loc} read back as ${got}`)
    if (sameTree(index.doc, parseSource(applyEdit(set, { type: 'attr', loc: e.loc, name: 'data-x', value: null }, after))))
      problems.push(`attr remove on <${e.tag}> at ${e.loc} did not restore the tree`)
  }

  // 5. scripts: the editor's call on this page, and the scripts-blocked copy
  if (hasScripts(source, index.doc)) totals.scripted = (totals.scripted || 0) + 1
  const live = refreshes(index.doc)
  if (live) {
    totals.refresh = (totals.refresh || 0) + live
    const blocked = instrument(source, { inject: '<script src="/__rh/runtime.js"></script>', index, root: ROOT, noRefresh: true })
    if (refreshes(parseSource(blocked)) || blocked.length !== inst.length + live * 'x-rh-'.length) {
      problems.push('the scripts-blocked copy keeps a meta refresh or changes more than its value')
    }
  }

  if (problems.length) {
    totals.failed++
    console.log(`✖ ${path.relative(process.cwd(), file)}`)
    for (const p of problems.slice(0, 5)) console.log(`    ${p}`)
  }
}

console.log(`\nfiles ${totals.files}, failed ${totals.failed}`)
console.log(`rearranged (quote-only) ${totals.rearranged || 0}, parser copies (quote-only) ${totals.copies || 0}`)
console.log(`elements ${totals.elements}, no-op edits ${totals.noop}, text edits ${totals.text}, attr edits ${totals.attr}, root-relative URLs rebased ${totals.rebased || 0}`)
console.log(`run scripts ${totals.scripted || 0} of ${totals.files} (the rest are shown with scripts blocked), meta refreshes made inert ${totals.refresh || 0}`)
console.log(`slowest instrument: ${slowest.ms.toFixed(1)} ms (${slowest.kb} KB) ${slowest.file}`)
process.exit(totals.failed ? 1 : 0)
