// Composer integration: 1:1 Claude Code quote-to-chat experience via T3 Code's
// native Composer Draft Store (review-comment chips) + AbovePrompt Ⓗ chip bar
// with hover preview, Locate, and Remove. Coexists cleanly with RightMD's chip bar.

const MAX_FILE_PATH_CHARS = 2048
const MAX_SECTION_TITLE_CHARS = 180
const MAX_DIFF_UTF8_BYTES = 30_000 // strictly under T3 server's 32 KB limit
const MAX_ID_LEN = 80 // review-comment_<id> stays well below 128 chars

const encoder = new TextEncoder()

export function fnv1aHex(str) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 16777619)
    h2 = Math.imul(h2 ^ (c + i), 16777619)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

export function clampUtf8(str, maxBytes) {
  if (typeof str !== 'string') return ''
  if (maxBytes <= 0) return ''
  if (encoder.encode(str).length <= maxBytes) return str
  const suffix = '\n…'
  const suffixBytes = encoder.encode(suffix).length
  if (maxBytes <= suffixBytes) return ''
  const budget = maxBytes - suffixBytes
  let lo = 0
  let hi = str.length
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    let sliceEnd = mid
    if (sliceEnd > 0) {
      const code = str.charCodeAt(sliceEnd - 1)
      if (code >= 0xd800 && code <= 0xdbff) sliceEnd -= 1
    }
    if (encoder.encode(str.slice(0, sliceEnd)).length <= budget) lo = mid
    else hi = mid - 1
  }
  let end = lo
  if (end > 0) {
    const code = str.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end -= 1
  }
  return `${str.slice(0, end).trimEnd()}${suffix}`
}

export function parseLineRange(lines) {
  if (!lines) return { startLine: 1, endLine: 1 }
  const m = /^(\d+)(?:-(\d+))?$/.exec(String(lines).trim())
  if (!m) return { startLine: 1, endLine: 1 }
  const startLine = Math.max(1, Number(m[1]))
  const endLine = Math.max(startLine, Number(m[2] ?? m[1]))
  return { startLine, endLine }
}

function makeShortId() {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID().replace(/-/g, '').slice(0, 12)
    }
  } catch {}
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

// Builds a T3 Code review-comment record guaranteed to satisfy both client
// Schema and stricter backend provider bounds so it is never dropped.
export function buildReviewComment({ rel, text, heading, selector, lines, id }) {
  const safePath = String(rel || 'untitled.html').slice(0, MAX_FILE_PATH_CHARS)
  const { startLine, endLine } = parseLineRange(lines)
  const rawId = id ? String(id).replace(/[^a-z0-9_-]/gi, '').slice(0, MAX_ID_LEN) : `righthtml-${makeShortId()}`
  const safeId = rawId.startsWith('righthtml-') ? rawId : `righthtml-${rawId}`

  const titleParts = []
  if (heading && String(heading).trim()) titleParts.push(String(heading).trim())
  if (selector && String(selector).trim()) titleParts.push(String(selector).trim())
  const rawTitle = titleParts.join(' · ') || 'RightHTML selection'
  const safeTitle =
    rawTitle
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, MAX_SECTION_TITLE_CHARS) || 'RightHTML selection'

  return {
    id: safeId,
    sectionId: `righthtml:${fnv1aHex(safePath)}`,
    sectionTitle: safeTitle,
    filePath: safePath,
    startIndex: startLine - 1,
    endIndex: endLine - 1,
    rangeLabel: lines ? (startLine === endLine ? `L${startLine}` : `L${startLine} to L${endLine}`) : selector ? 'DOM' : 'L1',
    // Empty comment.text so instruction appears right after the pill in the composer & chat bubble
    text: '',
    diff: clampUtf8(String(text || '').trim(), MAX_DIFF_UTF8_BYTES),
    fenceLanguage: 'html',
  }
}

export function findMainComposerHost(host) {
  const fromHost = host?.dom?.composer?.()
  if (fromHost?.isConnected) return fromHost
  if (typeof document === 'undefined') return null
  return [...document.querySelectorAll('[data-slot="composer-host"]')].find((el) => !el.closest('[data-side-chat-pane]')) ?? null
}

export function findMainComposerEditor(host) {
  const composerHost = findMainComposerHost(host)
  if (!composerHost) return null
  return composerHost.querySelector('[data-testid="composer-editor"]')
}

export function findMainComposerForm(host) {
  const composerHost = findMainComposerHost(host)
  if (composerHost) {
    const inside = composerHost.querySelector('form[data-chat-composer-form="true"]') || composerHost.closest('form[data-chat-composer-form="true"]')
    if (inside) return inside
  }
  if (typeof document === 'undefined') return null
  return [...document.querySelectorAll('form[data-chat-composer-form="true"]')].find((el) => !el.closest('[data-side-chat-pane]')) ?? null
}

// Coexistence helper: RightMD requires its bar to sit immediately before composerHost.
// RightHTML sits immediately before any contiguous run of chip bars preceding composerHost
// so the two extensions never swap positions or cause DOM churn.
export function isChipBarAttached(barEl, composerHost) {
  if (!barEl || !composerHost || barEl.parentElement !== composerHost.parentElement) return false
  let cur = barEl.nextElementSibling
  while (cur && cur !== composerHost) {
    if (cur.hasAttribute?.('data-rightmd-chip-bar') || cur.hasAttribute?.('data-righthtml-chip-bar')) {
      cur = cur.nextElementSibling
    } else {
      return false
    }
  }
  return cur === composerHost
}

export function findChipBarAnchor(composerHost) {
  let anchor = composerHost
  while (anchor?.previousElementSibling?.hasAttribute?.('data-rightmd-chip-bar')) {
    anchor = anchor.previousElementSibling
  }
  return anchor
}

export function createComposerBridge(host, { getT3, getThread, onLocate, isActive = () => true, t }) {
  // Maps review-comment id -> { absPath, rel, lines, text, heading, selector }
  const registry = new Map()

  function getDraftStore() {
    return getT3()?.draftStore ?? null
  }

  function getDraft(draftTarget) {
    const store = getDraftStore()
    if (!store || !draftTarget) return null
    try {
      return store.getState().getComposerDraft(draftTarget) ?? null
    } catch {
      return null
    }
  }

  function hasUnrelatedDraft(draft) {
    if (!draft) return false
    // Strip our own review-comment reference tokens; RightMD chips and user text count as unrelated
    const cleanPrompt = String(draft.prompt || '')
      .replace(/\[[^\]]*\]\(t3-context:\/\/v1\/review-comment\/(?:review-comment_)?righthtml-[^)]+\)/g, '')
      .trim()
    const nonRightHtmlContexts =
      (draft.images?.length || 0) +
      (draft.files?.length || 0) +
      (draft.terminalContexts?.length || 0) +
      (draft.previewAnnotations?.length || 0) +
      (draft.threadContexts?.length || 0) +
      (draft.environmentContexts?.length || 0) +
      (draft.reviewComments?.filter((c) => !String(c.id).startsWith('righthtml-')).length || 0)
    return cleanPrompt.length > 0 || nonRightHtmlContexts > 0
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }

  function insertInstructionText(draftTarget, commentId, instruction) {
    const trimmed = String(instruction || '').trim()
    if (!trimmed) return
    const store = getDraftStore()
    if (!store) return
    const current = getDraft(draftTarget)?.prompt ?? ''
    const tokenRe = new RegExp(
      `\\[[^\\]]*\\]\\(t3-context:\\/\\/v1\\/review-comment\\/(?:review-comment_)?${escapeRegExp(commentId)}\\)[ \\t]?`,
    )
    const match = tokenRe.exec(current)
    if (match) {
      const insertAt = match.index + match[0].length
      const before = current.slice(0, insertAt)
      const after = current.slice(insertAt)
      const leadSpace = before && !/\s$/.test(before) ? ' ' : ''
      const trailSpace = after && !/^\s/.test(after) ? ' ' : after ? '' : ' '
      store.getState().setPrompt(draftTarget, `${before}${leadSpace}${trimmed}${trailSpace}${after}`)
      return
    }
    const sep = current && !/\s$/.test(current) ? ' ' : ''
    store.getState().setPrompt(draftTarget, `${current}${sep}${trimmed} `)
  }

  async function stageQuote({ absPath, rel, text, prompt, heading, selector, lines, mode = 'insert' }) {
    const store = getDraftStore()
    const thread = getThread()
    if (!store) throw new Error('T3 composer store unavailable')
    if (!thread?.draftTarget) throw new Error('No active thread')

    const draftTarget = thread.draftTarget
    const existingDraft = getDraft(draftTarget)
    const hadOtherDraft = mode === 'send' && hasUnrelatedDraft(existingDraft)

    const comment = buildReviewComment({ rel, text, heading, selector, lines })
    registry.set(comment.id, { absPath, rel, lines, text, heading, selector, comment })

    store.getState().addReviewComment(draftTarget, comment, {
      appendReference: true,
      insertAtCaret: true,
    })

    if (prompt && prompt.trim()) {
      insertInstructionText(draftTarget, comment.id, prompt)
    }

    if (mode !== 'send') {
      return { ok: true, mode: 'insert', id: comment.id }
    }

    if (hadOtherDraft) {
      return { ok: true, mode: 'staged-existing-draft', id: comment.id }
    }

    // Wait two frames + a macrotask tick so React's useLayoutEffect (TipTap sync)
    // AND useEffect ref updates commit before form.requestSubmit().
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))))
    const form = findMainComposerForm(host)
    if (!form || typeof form.requestSubmit !== 'function') {
      return { ok: true, mode: 'staged-no-form', id: comment.id }
    }
    form.requestSubmit()
    return { ok: true, mode: 'send', id: comment.id }
  }

  function removeChip(commentId) {
    const store = getDraftStore()
    const thread = getThread()
    if (!store || !thread?.draftTarget) return
    store.getState().removeReviewComment(thread.draftTarget, commentId)
    registry.delete(commentId)
  }

  function locateChip(comment) {
    const meta = registry.get(comment.id)
    const range =
      meta?.lines ||
      (comment.rangeLabel !== 'DOM' && typeof comment.startIndex === 'number'
        ? comment.endIndex > comment.startIndex
          ? `${comment.startIndex + 1}-${comment.endIndex + 1}`
          : String(comment.startIndex + 1)
        : undefined)
    onLocate?.({
      absPath: meta?.absPath || '',
      rel: meta?.rel || comment.filePath,
      text: meta?.text || comment.diff || '',
      selector: meta?.selector || '',
      lines: range,
    })
  }

  function resolveComposerChipContextId(editorEl, target) {
    const view = editorEl?.editor?.view
    if (!view) return null
    const chipEl = target.closest('[data-node-view-wrapper], [data-composer-context-reference], [data-context-chip], button')
    if (!chipEl || !editorEl.contains(chipEl)) return null
    const anchor = target.closest('[data-node-view-wrapper]') || chipEl
    const probes = anchor === target ? [anchor] : [anchor, target]
    const doc = view.state?.doc
    if (!doc) return null
    for (const el of probes) {
      try {
        const pos = view.posAtDOM(el, 0)
        const candidates = []
        const direct = doc.nodeAt(pos)
        if (direct) candidates.push({ node: direct, pos })
        const resolved = doc.resolve(pos)
        if (resolved?.nodeAfter && resolved.nodeAfter !== direct) {
          candidates.push({ node: resolved.nodeAfter, pos })
        }
        if (resolved?.nodeBefore) {
          candidates.push({ node: resolved.nodeBefore, pos: pos - resolved.nodeBefore.nodeSize })
        }
        for (const cand of candidates) {
          const ctxId = cand.node?.attrs?.contextId
          if (typeof ctxId !== 'string' || !ctxId) continue
          if (typeof view.nodeDOM === 'function') {
            const dom = view.nodeDOM(cand.pos)
            if (dom && typeof dom.contains === 'function' && !dom.contains(target) && !dom.contains(chipEl)) {
              continue
            }
          }
          return ctxId
        }
      } catch {}
    }
    return null
  }

  // Click (or Alt-click to skip T3's details popover) strictly on RightHTML
  // review-comment chips (righthtml-*) inside the composer or sent chat bubbles.
  function attachChipClickListener() {
    const onClick = (e) => {
      if (!isActive()) return
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return
      const target = e.target
      if (!(target instanceof Element)) return

      // 1. Inside composer editor: resolve TipTap composer-context-reference node
      const editorEl = target.closest('[data-testid="composer-editor"]')
      if (editorEl && !editorEl.closest('[data-side-chat-pane]') && editorEl.editor?.view) {
        const ctxId = resolveComposerChipContextId(editorEl, target)
        if (typeof ctxId === 'string' && ctxId.startsWith('review-comment_righthtml-')) {
          const id = ctxId.slice('review-comment_'.length)
          const draft = getDraft(getThread()?.draftTarget)
          const c = draft?.reviewComments?.find((x) => x.id === id)
          if (c) {
            if (e.altKey) {
              e.preventDefault()
              e.stopImmediatePropagation()
            }
            locateChip(c)
          }
        }
        return
      }

      // 2. Inside sent message bubble: match only RightHTML context records
      const msgEl = target.closest('[data-message-id]')
      if (!msgEl) return
      const chip = target.closest('[data-context-chip], [data-composer-context-reference], button')
      if (!chip) return
      const msgId = msgEl.getAttribute('data-message-id')
      const thread = getThread()
      if (!msgId || !thread?.ref || !host.t3?.atoms?.threadState) return
      try {
        const res = host.t3.get(host.t3.atoms.threadState(thread.ref.environmentId, thread.ref.threadId))
        const msgs = res?.value?.data?.value?.messages
        if (!Array.isArray(msgs)) return
        const msg = msgs.find((m) => m.id === msgId)
        const records = msg?.context?.records?.filter(
          (r) =>
            r.kind === 'review-comment' &&
            (String(r.id || '').startsWith('righthtml-') || String(r.sectionId || '').startsWith('righthtml:')),
        )
        if (!records?.length) return
        const text = (chip.textContent || '').trim()
        const hit =
          records.find((r) => {
            if (!text) return false
            const base = (r.filePath || '').split('/').pop()
            const matchesPath = (r.filePath && text.includes(r.filePath)) || (base && text.includes(base))
            const matchesRange = !r.rangeLabel || text.includes(r.rangeLabel)
            return matchesPath && matchesRange
          }) || (e.altKey && records.length === 1 ? records[0] : null)
        if (hit) {
          if (e.altKey) {
            e.preventDefault()
            e.stopImmediatePropagation()
          }
          onLocate?.({
            absPath: '',
            rel: hit.filePath,
            text: hit.diff || '',
            selector: '',
            lines:
              hit.rangeLabel !== 'DOM' && typeof hit.startIndex === 'number'
                ? hit.endIndex > hit.startIndex
                  ? `${hit.startIndex + 1}-${hit.endIndex + 1}`
                  : String(hit.startIndex + 1)
                : undefined,
          })
        }
      } catch {}
    }
    window.addEventListener('click', onClick, true)
    return () => window.removeEventListener('click', onClick, true)
  }

  // ---- AbovePrompt Chip Bar (1:1 Claude Code RightHTML Ⓗ hover card & actions) ----
  function createChipBarController({ isEnabled }) {
    let barEl = null
    let openCardId = null
    let closeTimer = null
    let unsubDraft = null
    let observer = null
    let rafId = null
    let lastSig = ''
    let alive = true

    function removeBar() {
      barEl?.remove()
      barEl = null
      lastSig = ''
    }

    function ensureMounted(forceRender = false) {
      if (!alive || !isEnabled()) return removeBar()
      const composerHost = findMainComposerHost(host)
      const thread = getThread()
      if (!composerHost || !thread?.draftTarget) return removeBar()
      const draft = getDraft(thread.draftTarget)
      const chips = (draft?.reviewComments ?? []).filter((c) => String(c.id).startsWith('righthtml-'))
      if (!chips.length) {
        openCardId = null
        return removeBar()
      }

      if (!barEl) {
        barEl = document.createElement('div')
        barEl.className = 'rht-chip-bar'
        barEl.setAttribute('data-righthtml-chip-bar', 'true')
        lastSig = ''
      }
      const needsAttach = !isChipBarAttached(barEl, composerHost)
      if (needsAttach) {
        const anchor = findChipBarAnchor(composerHost)
        composerHost.parentElement?.insertBefore(barEl, anchor)
      }
      const sig = `${chips.map((c) => `${c.id}:${c.filePath}:${c.rangeLabel}`).join('|')}||${openCardId || ''}||${t('t3.chipLocate')}`
      if (forceRender || needsAttach || sig !== lastSig) {
        lastSig = sig
        renderBar(chips)
      }
    }

    function scheduleEnsure() {
      if (!alive || rafId != null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        ensureMounted()
      })
    }

    function renderBar(chips) {
      if (!barEl) return
      const active = chips.find((c) => c.id === openCardId) || null
      barEl.replaceChildren()

      if (active) {
        const card = document.createElement('div')
        card.className = 'rht-chip-card'
        card.addEventListener('pointerenter', () => clearTimeout(closeTimer))
        card.addEventListener('pointerleave', () => {
          clearTimeout(closeTimer)
          closeTimer = setTimeout(() => {
            openCardId = null
            ensureMounted()
          }, 180)
        })

        const head = document.createElement('div')
        head.className = 'rht-chip-card-head'
        const name = (active.filePath || '').split('/').pop() || active.filePath
        const titleEl = document.createElement('strong')
        titleEl.textContent = `▤ ${name}`
        const rangeEl = document.createElement('span')
        rangeEl.className = 'rht-chip-card-range'
        rangeEl.textContent = active.rangeLabel || ''
        head.append(titleEl, rangeEl)

        const excerpt = document.createElement('div')
        excerpt.className = 'rht-chip-card-excerpt'
        excerpt.textContent = (active.diff || '').replace(/\s+/g, ' ').trim().slice(0, 240)

        const actions = document.createElement('div')
        actions.className = 'rht-chip-card-actions'
        const removeBtn = document.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'rht-chip-btn'
        removeBtn.textContent = `✕ ${t('t3.chipRemove')}`
        removeBtn.onclick = () => {
          openCardId = null
          removeChip(active.id)
        }
        const locateBtn = document.createElement('button')
        locateBtn.type = 'button'
        locateBtn.className = 'rht-chip-btn primary'
        locateBtn.textContent = `⌖ ${t('t3.chipLocate')}`
        locateBtn.onclick = () => locateChip(active)
        actions.append(removeBtn, locateBtn)

        card.append(head, excerpt, actions)
        barEl.append(card)
      }

      const row = document.createElement('div')
      row.className = 'rht-chip-row'
      chips.forEach((c, idx) => {
        const pill = document.createElement('button')
        pill.type = 'button'
        pill.className = `rht-chip-pill${c.id === openCardId ? ' on' : ''}`
        const name = (c.filePath || '').split('/').pop() || c.filePath
        pill.title = `${c.filePath}${c.rangeLabel ? ` (${c.rangeLabel})` : ''}`
        pill.textContent = `Ⓗ ${idx + 1} · ${name}${c.rangeLabel ? ` ${c.rangeLabel}` : ''}`
        pill.addEventListener('pointerenter', () => {
          clearTimeout(closeTimer)
          if (openCardId !== c.id) {
            openCardId = c.id
            renderBar(chips)
          }
        })
        pill.addEventListener('pointerleave', () => {
          clearTimeout(closeTimer)
          closeTimer = setTimeout(() => {
            openCardId = null
            ensureMounted()
          }, 220)
        })
        pill.addEventListener('click', () => locateChip(c))
        row.append(pill)
      })
      barEl.append(row)
    }

    function start() {
      const store = getDraftStore()
      if (store && !unsubDraft) {
        unsubDraft = store.subscribe(() => scheduleEnsure())
      }
      if (!observer && typeof MutationObserver !== 'undefined') {
        observer = new MutationObserver((records) => {
          for (const r of records) {
            const target = r.target
            if (target instanceof Element) {
              if (target.closest('.rht-chip-bar, .rht-overlay, .rmd-chip-bar, .rmd-overlay')) continue
            }
            scheduleEnsure()
            return
          }
        })
        observer.observe(document.body, { childList: true, subtree: true })
      }
      ensureMounted()
    }

    function refresh() {
      ensureMounted(true)
    }

    function dispose() {
      alive = false
      clearTimeout(closeTimer)
      if (rafId != null) cancelAnimationFrame(rafId)
      rafId = null
      unsubDraft?.()
      unsubDraft = null
      observer?.disconnect()
      observer = null
      removeBar()
    }

    return { start, refresh, dispose }
  }

  return {
    stageQuote,
    removeChip,
    locateChip,
    attachChipClickListener,
    createChipBarController,
    registry,
  }
}
