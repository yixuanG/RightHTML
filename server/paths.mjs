// Turning request paths into real files, safely.
// Only .md / .markdown / .mdx / .txt are exposed, symlinks are resolved and
// re-checked so a link cannot smuggle another file type in.
import fsp from 'node:fs/promises'
import path from 'node:path'

import { MD_EXT } from './config.mjs'
import { httpError } from './errors.mjs'
import { getRoot } from './store.mjs'

export function resolvePath(p) {
  if (!p || typeof p !== 'string') throw httpError(400, 'path required')
  const abs = path.resolve(getRoot(), p.replace(/^~(?=$|\/)/, process.env.HOME || '~'))
  if (!MD_EXT.has(path.extname(abs).toLowerCase())) throw httpError(400, 'only markdown/text files')
  return abs
}

async function realpathForWrite(abs) {
  try {
    return await fsp.realpath(abs)
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
    const parent = path.dirname(abs)
    if (parent === abs) throw e
    // Resolve existing ancestors even when the surrounding directory was deleted.
    const target = path.join(await realpathForWrite(parent), path.basename(abs))
    const entry = await fsp.lstat(target).catch((err) => {
      if (err.code !== 'ENOENT') throw err
      return null
    })
    if (entry?.isSymbolicLink()) throw httpError(400, 'unresolved file symlink')
    return target
  }
}

export async function resolveFilePath(abs, allowMissing = false) {
  const target = await (allowMissing ? realpathForWrite(abs) : fsp.realpath(abs))
  const ext = path.extname(target).toLowerCase()
  if (!MD_EXT.has(ext) || (ext === '.txt' && path.extname(abs).toLowerCase() !== '.txt')) {
    throw httpError(400, 'invalid markdown/text file target')
  }
  return target
}

export async function listMarkdown(dir, depth = 0, out = []) {
  if (depth > 4 || out.length > 500) return out
  let entries
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) await listMarkdown(p, depth + 1, out)
    else if (MD_EXT.has(path.extname(e.name).toLowerCase()) && e.name.toLowerCase() !== 'license.txt') out.push(p)
  }
  return out
}
