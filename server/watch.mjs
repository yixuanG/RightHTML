// External-change detection.
// One fs.watch per directory; a debounce per file; every change is compared with
// the hash we last saw, and our own writes are ignored so they do not echo back.
// A symlinked file is watched at both the link and its real target, so an edit
// made through either path reaches the editor under the path it opened.
import fs from 'node:fs'
import path from 'node:path'

import { forgetSelfWrites, isSelfWrite, sseClients, state, withPathLock } from './store.mjs'
import { readFile } from './files.mjs'
import { resolveFilePath } from './paths.mjs'

const watchers = new Map() // dir -> {watcher, files: Map(watched -> {timer, opened: Set})}

// `abs` is the path the editor opened; `real` is what it resolves to on disk.
export function watchFile(abs, real = abs) {
  for (const p of new Set([abs, real])) watchPath(p, abs)
}

function watchPath(watched, opened) {
  const dir = path.dirname(watched)
  let w = watchers.get(dir)
  if (!w) {
    const files = new Map()
    let watcher
    try {
      watcher = fs.watch(dir, (_ev, name) => {
        if (!name) return
        const entry = files.get(path.join(dir, name.toString()))
        if (!entry) return
        clearTimeout(entry.timer)
        entry.timer = setTimeout(() => entry.opened.forEach(onFileMaybeChanged), 250)
      })
    } catch {
      return
    }
    w = { watcher, files }
    watchers.set(dir, w)
  }
  let entry = w.files.get(watched)
  if (!entry) w.files.set(watched, (entry = { timer: null, opened: new Set() }))
  entry.opened.add(opened)
}

async function onFileMaybeChanged(abs) {
  let target
  try {
    target = await resolveFilePath(abs)
  } catch {
    broadcast({ type: 'file-removed', path: abs }, abs)
    return
  }
  // Under the lock our saves take, so the disk and "our latest write" are read as a
  // pair: never the file of one save beside the record of the next.
  await withPathLock(target, async () => {
    let info
    try {
      info = await readFile(target)
    } catch {
      broadcast({ type: 'file-removed', path: abs }, abs)
      return
    }
    if (state.lastHash.get(abs) === info.hash) return
    state.lastHash.set(abs, info.hash)
    if (isSelfWrite(target, info.hash)) return
    // Someone else wrote the file: content equal to our last save is theirs from here on.
    forgetSelfWrites(target)
    broadcast({ type: 'file-changed', path: abs, ...info }, abs)
  })
}

// Returns how many open editors the event reached.
export function broadcast(event, onlyPath) {
  const data = `data: ${JSON.stringify(event)}\n\n`
  let reached = 0
  for (const c of sseClients) {
    if (onlyPath && c.path && c.path !== onlyPath) continue
    c.res.write(data)
    reached += 1
  }
  return reached
}
