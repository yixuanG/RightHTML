// Transport over t3code-extensions host.server.call <-> t3x.handle.
// Handles chunked writes (>150 KB JSON request limit), chunked reads (>2.4 MB),
// on-demand preview lease management (renewed on long-poll), and backend-restart resync.

const WRITE_CHUNK_BYTES = 150_000 // safely below t3x 256 KB UTF-8 JSON limit
const READ_CHUNK_CHARS = 900_000
const POLL_TIMEOUT_MS = 28_000 // safely below t3x 50 s RPC timeout

const utf8Bytes = (str) => new TextEncoder().encode(str).length

export function splitUtf8Chunks(text, maxBytes = WRITE_CHUNK_BYTES) {
  if (utf8Bytes(text) <= maxBytes) return [text]
  const chunks = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxBytes)
    if (end < text.length) {
      const code = text.charCodeAt(end - 1)
      if (code >= 0xd800 && code <= 0xdbff) end -= 1
    }
    while (end > start + 1 && utf8Bytes(text.slice(start, end)) > maxBytes) {
      end = start + Math.floor((end - start) * 0.75)
      if (end > start + 1) {
        const code = text.charCodeAt(end - 1)
        if (code >= 0xd800 && code <= 0xdbff) end -= 1
      }
    }
    chunks.push(text.slice(start, end))
    start = end
  }
  return chunks
}

export function createTransport(host) {
  let alive = true
  let sessionId = null
  let cursor = 0
  let polling = false
  let pollAbort = 0
  let activeLeaseId = null
  const watchedPaths = new Set()
  const listeners = new Set()

  async function call(name, data) {
    if (!alive) throw new Error('RightHTML extension disposed')
    if (!host.server?.call) throw new Error('Background server unavailable')
    return host.server.call(name, data)
  }

  async function ping() {
    const res = await call('ping', null)
    if (res?.sessionId) sessionId = res.sessionId
    return res
  }

  async function listFiles(root) {
    return call('listFiles', { root })
  }

  async function readFile(root, filePath) {
    const res = await call('readFile', { root, path: filePath })
    if (!res.chunked) return res
    let content = ''
    let offset = 0
    while (true) {
      const part = await call('readChunk', { readId: res.readId, offset, length: READ_CHUNK_CHARS })
      content += part.chunk
      offset += part.chunk.length
      if (part.done) break
    }
    const { chunked: _c, readId: _r, totalChars: _t, ...rest } = res
    return { ...rest, content }
  }

  async function writeFile(root, filePath, content, { baseHash, force = false } = {}) {
    const payload = { root, path: filePath, content, baseHash, force }
    if (utf8Bytes(JSON.stringify(payload)) <= WRITE_CHUNK_BYTES) {
      return call('writeFile', payload)
    }
    const chunks = splitUtf8Chunks(content, WRITE_CHUNK_BYTES)
    const { uploadId } = await call('writeBegin', {
      root,
      path: filePath,
      baseHash,
      force,
      totalChunks: chunks.length,
    })
    for (let i = 0; i < chunks.length; i++) {
      await call('writeChunk', { uploadId, index: i, data: chunks[i] })
    }
    return call('writeCommit', { uploadId })
  }

  async function createFile(root, filePath) {
    return call('createFile', { root, path: filePath })
  }

  async function acquirePreview(root, filePath) {
    const res = await call('previewAcquire', {
      root,
      path: filePath,
      ...(activeLeaseId ? { leaseId: activeLeaseId } : {}),
    })
    if (res?.leaseId) activeLeaseId = res.leaseId
    if (res?.sessionId) sessionId = res.sessionId
    return res
  }

  function releasePreview() {
    if (!activeLeaseId) return
    const id = activeLeaseId
    activeLeaseId = null
    void host.server?.call?.('previewRelease', { leaseId: id }).catch(() => {})
  }

  function setWatchedPaths(paths) {
    const next = new Set(paths.filter(Boolean))
    for (const p of watchedPaths) {
      if (!next.has(p)) {
        watchedPaths.delete(p)
        void call('unwatch', { path: p }).catch(() => {})
      }
    }
    for (const p of next) {
      if (!watchedPaths.has(p)) {
        watchedPaths.add(p)
        void call('watch', { path: p }).catch(() => {})
      }
    }
    if (watchedPaths.size > 0 && !polling) startPolling()
  }

  function onEvent(fn) {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function emit(ev) {
    for (const fn of [...listeners]) {
      try {
        fn(ev)
      } catch (err) {
        console.error('[righthtml] event listener error', err)
      }
    }
  }

  function startPolling() {
    if (polling || !alive) return
    polling = true
    const gen = ++pollAbort
    void (async () => {
      let backoff = 500
      while (alive && polling && gen === pollAbort) {
        if (watchedPaths.size === 0 && !activeLeaseId) {
          polling = false
          return
        }
        try {
          const res = await call('pollEvents', {
            cursor,
            timeoutMs: POLL_TIMEOUT_MS,
            ...(activeLeaseId ? { leaseId: activeLeaseId } : {}),
          })
          if (!alive || gen !== pollAbort) return
          backoff = 500
          if (res?.closing) {
            await new Promise((r) => setTimeout(r, 1000))
            continue
          }
          if (res?.sessionId && sessionId && res.sessionId !== sessionId) {
            sessionId = res.sessionId
            cursor = res.cursor ?? 0
            // Backend restarted: re-watch active files and tell editor to re-acquire preview
            for (const p of watchedPaths) void call('watch', { path: p }).catch(() => {})
            emit({ type: 'resync' })
            continue
          }
          if (res?.sessionId) sessionId = res.sessionId
          if (typeof res?.cursor === 'number') cursor = res.cursor
          if (activeLeaseId && (res?.leaseValid === false || res?.previewActive === false)) {
            activeLeaseId = null
            emit({ type: 'preview-expired' })
          }
          if (Array.isArray(res?.events)) {
            for (const ev of res.events) emit(ev)
          }
        } catch {
          if (!alive || gen !== pollAbort) return
          await new Promise((r) => setTimeout(r, backoff))
          backoff = Math.min(backoff * 2, 8000)
        }
      }
      polling = false
    })()
  }

  function dispose() {
    alive = false
    polling = false
    pollAbort += 1
    listeners.clear()
    for (const p of watchedPaths) void host.server?.call?.('unwatch', { path: p }).catch(() => {})
    watchedPaths.clear()
    releasePreview()
  }

  return {
    ping,
    listFiles,
    readFile,
    writeFile,
    createFile,
    acquirePreview,
    releasePreview,
    setWatchedPaths,
    onEvent,
    dispose,
  }
}
