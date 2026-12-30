// Reading and writing one HTML file, with the conflict rules the editor
// depends on:
// - the caller's baseHash must still match what is on disk, otherwise 409
//   with the disk content, so the editor can show a diff
// - a missing file is a conflict too, unless the caller forces the write
// - the write goes through a temp file + rename, and the hash is re-checked
//   right before the swap
// - the replacement keeps the original file's permission bits, so saving a
//   0600 note does not widen it to the umask default
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'

import { MAX_BYTES } from './config.mjs'
import { httpError } from './errors.mjs'
import { PRODUCT_SLUG } from './product.mjs'
import { rememberSelfWrite, withPathLock } from './store.mjs'

// ignoreBOM keeps a leading byte order mark in the text, so it is written back.
const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

export const hashOf = (text) => crypto.createHash('sha1').update(text, 'utf8').digest('hex').slice(0, 16)

export async function readFile(abs) {
  const st = await fsp.stat(abs)
  if (st.size > MAX_BYTES) throw httpError(413, 'file too large')
  const bytes = await fsp.readFile(abs)
  // Saving goes through text, so a file that is not valid UTF-8 would come back with
  // its odd bytes replaced. It is shown, lossily, and marked as not editable here.
  let content, readOnly
  try {
    content = strict.decode(bytes)
  } catch {
    content = bytes.toString('utf8')
    readOnly = 'encoding'
  }
  return { content, hash: hashOf(content), mtimeMs: st.mtimeMs, ...(readOnly && { readOnly }) }
}

// Returns { status, body } instead of writing the response, so the route stays thin.
export function writeFile(abs, content, { baseHash, force = false } = {}) {
  return withPathLock(abs, async () => {
    const newHash = hashOf(content)
    // Only a missing file counts as absent; any other read error aborts the write.
    const readDisk = () => readFile(abs).catch((e) => (e.code === 'ENOENT' ? null : Promise.reject(e)))
    // (baseHash 'missing': the caller saw that the file is gone, and writes it again)
    const conflict = (disk) => {
      if (force || !baseHash) return null
      if (!disk && baseHash === 'missing') return null
      if (!disk) return { error: 'conflict', missing: true, diskContent: '', diskHash: null }
      if (disk.hash !== baseHash) return { error: 'conflict', diskContent: disk.content, diskHash: disk.hash }
      return null
    }
    const disk = await readDisk()
    if (disk?.readOnly) return { status: 415, body: { error: 'not utf-8', readOnly: disk.readOnly } }
    if (disk && disk.hash === newHash) return { status: 200, body: { hash: newHash, unchanged: true } }
    const c1 = conflict(disk)
    if (c1) return { status: 409, body: c1 }
    if (disk) await fsp.access(abs, fsp.constants.W_OK) // the swap below would get past a read-only file
    const tmp = `${abs}.${PRODUCT_SLUG}-${process.pid}-${crypto.randomUUID()}.tmp`
    const mode = await fsp.stat(abs).then((st) => st.mode & 0o7777, () => null)
    await fsp.writeFile(tmp, content, { encoding: 'utf8', flag: 'wx', mode: mode ?? 0o666 })
    try {
      // writeFile's mode is filtered by the umask; set the exact bits explicitly.
      if (mode !== null) await fsp.chmod(tmp, mode)
      // Re-check right before the swap to shrink the window for an external write.
      const again = await readDisk()
      const c2 = again?.readOnly ? { error: 'conflict', diskContent: again.content, diskHash: again.hash } : conflict(again)
      if (c2) {
        await fsp.rm(tmp, { force: true })
        return { status: 409, body: c2 }
      }
      rememberSelfWrite(abs, newHash)
      await fsp.rename(tmp, abs)
    } catch (e) {
      await fsp.rm(tmp, { force: true })
      throw e
    }
    return { status: 200, body: { hash: newHash } }
  })
}
