// Composer integration: 1:1 Claude Code quote-to-chat experience via T3 Code's
// native Composer Draft Store (review-comment chips) + AbovePrompt Ⓗ chip bar
// with hover preview, Locate, and Remove. Coexists cleanly with RightMD's chip bar.
import { getThreadShell, makeThreadKey, toRelativePath } from './thread.js'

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

export function findSideChatPane(threadId) {
  if (!threadId || typeof document === 'undefined') return null
  for (const el of document.querySelectorAll('[data-side-chat-pane]')) {
    if (el.getAttribute('data-side-chat-pane') === threadId) return el
  }
  return null
}

export function findMountedSideChatPanes() {
  if (typeof document === 'undefined') return []
  const out = []
  for (const el of document.querySelectorAll('[data-side-chat-pane]')) {
    const threadId = el.getAttribute('data-side-chat-pane')
    if (threadId) out.push({ threadId, pane: el })
  }
  return out
}

export function findSideChatComposerHost(threadId) {
  const pane = findSideChatPane(threadId)
  if (!pane) return null
  return pane.querySelector('[data-slot="composer-host"]')
}

export function findSideChatComposerEditor(threadId) {
  const composerHost = findSideChatComposerHost(threadId)
  if (!composerHost) return null
  return composerHost.querySelector('[data-testid="composer-editor"]')
}

export function findSideChatComposerForm(threadId) {
  const pane = findSideChatPane(threadId)
  if (!pane) return null
  const composerHost = pane.querySelector('[data-slot="composer-host"]')
  if (composerHost) {
    const inside =
      composerHost.querySelector('form[data-chat-composer-form="true"]') ||
      composerHost.closest('form[data-chat-composer-form="true"]')
    if (inside && (!pane.contains || pane.contains(inside))) return inside
  }
  return pane.querySelector('form[data-chat-composer-form="true"]')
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

export function createComposerBridge(host, { getT3, getThread, getQuoteTarget, onLocate, isActive = () => true, t }) {
  // Maps review-comment id -> { absPath, rel, lines, text, heading, selector, targetRef }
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
      (draft.persistedAttachments?.length || 0) +
      (draft.nonPersistedImageIds?.length || 0) +
      (draft.terminalContexts?.length || 0) +
      (draft.previewAnnotations?.length || 0) +
      (draft.threadContexts?.length || 0) +
      (draft.environmentContexts?.length || 0) +
      (draft.replyTo ? 1 : 0) +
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

  function waitTwoFramesAndTick() {
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))))
  }

  function snapshotSendableDraft(draft) {
    if (!draft) return ''
    try {
      return JSON.stringify({
        prompt: String(draft.prompt || '').trim(),
        reviewComments: (draft.reviewComments || []).map((c) => `${c.id}:${c.filePath}:${c.rangeLabel}:${c.diff || ''}`),
        images: (draft.images || []).map((x) => x?.id || x?.name || String(x)),
        files: (draft.files || []).map((x) => x?.id || x?.path || x?.name || String(x)),
        nonPersistedImageIds: draft.nonPersistedImageIds || [],
        persistedAttachments: (draft.persistedAttachments || []).map((x) => x?.id || x?.name || String(x)),
        terminalContexts: (draft.terminalContexts || []).map((x) => x?.id || x?.contextId || String(x)),
        previewAnnotations: (draft.previewAnnotations || []).map((x) => x?.id || x?.contextId || String(x)),
        threadContexts: (draft.threadContexts || []).map((x) => x?.id || x?.contextId || String(x)),
        environmentContexts: (draft.environmentContexts || []).map((x) => x?.id || x?.contextId || String(x)),
        replyTo: draft.replyTo ?? null,
      })
    } catch {
      return String(Date.now())
    }
  }

  function draftTargetKeyOf(dt) {
    if (!dt) return null
    return typeof dt === 'string' ? dt : makeThreadKey(dt)
  }

  async function waitForSideChatForm(target, isStillValid, timeoutMs = 1500) {
    const findReady = () => {
      const form = findSideChatComposerForm(target.threadId)
      if (!form || typeof form.requestSubmit !== 'function') return null
      if (form.isConnected === false) return null
      const editor = findSideChatComposerEditor(target.threadId)
      if (!editor || editor.isConnected === false) return null
      return form
    }

    let form = findReady()
    if (!form) {
      const rightPanelStore = getT3()?.rightPanelStore
      if (rightPanelStore && target.parentRef && target.sideSurfaceId) {
        try {
          rightPanelStore.getState().activateSurface?.(target.parentRef, target.sideSurfaceId)
        } catch {}
      }
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline && isStillValid()) {
        await new Promise((r) => requestAnimationFrame(r))
        form = findReady()
        if (form) break
      }
    }
    if (!form || !isStillValid()) return null
    await waitTwoFramesAndTick()
    if (!isStillValid()) return null
    const latest = findReady()
    return latest && latest.isConnected !== false ? latest : null
  }

  function getSideChatUnavailableReason(target) {
    if (!target?.isSideChat) return null
    const shell = getThreadShell(host, target.ref)
    if (shell?.deletedAt != null) return 'deleted'
    if (shell?.lineage?.relationshipToParent === 'subagent' && shell?.creationSource === 'provider') {
      return 'read-only'
    }
    const rightPanelStore = getT3()?.rightPanelStore
    const parentKey = target.parentThreadKey || makeThreadKey(target.parentRef) || getThread()?.threadKey || null
    if (rightPanelStore && parentKey && target.threadId) {
      const byThreadKey = rightPanelStore.getState?.()?.byThreadKey
      if (byThreadKey && typeof byThreadKey === 'object') {
        const ps = byThreadKey[parentKey]
        const hasTab =
          !!ps &&
          Array.isArray(ps.surfaces) &&
          ps.surfaces.some((s) => s.kind === 'thread' && s.threadId === target.threadId)
        if (!hasTab) return 'closed'
      }
    }
    return null
  }

  async function stageQuote({ absPath, rel, sourceRoot, text, prompt, heading, selector, lines, mode = 'insert', targetThread } = {}) {
    const store = getDraftStore()
    const target = targetThread || getQuoteTarget?.() || getThread()
    if (!store) throw new Error('T3 composer store unavailable')
    if (!target) throw new Error('No active thread')

    const isSideChat = !!target.isSideChat
    const targetTitle = target.title || ''
    const preUnavail =
      target.canStage === false || target.unavailableReason
        ? target.unavailableReason || 'closed'
        : getSideChatUnavailableReason(target)
    if (preUnavail) {
      return {
        ok: false,
        mode: 'target-unavailable',
        reason: preUnavail,
        isSideChat,
        targetTitle,
      }
    }
    if (!target.draftTarget) throw new Error('No active thread')

    const draftTarget = target.draftTarget
    const existingDraft = getDraft(draftTarget)
    const hadOtherDraft = mode === 'send' && hasUnrelatedDraft(existingDraft)

    const sameRoot =
      !sourceRoot || !target.cwd || sourceRoot.replace(/\/+$/, '') === target.cwd.replace(/\/+$/, '')
    const chipRel = sameRoot ? (target.cwd && absPath ? toRelativePath(target.cwd, absPath) : rel) : absPath || rel
    const comment = buildReviewComment({ rel: chipRel, text, heading, selector, lines })
    registry.set(comment.id, {
      absPath,
      rel: chipRel,
      sourceRoot: sourceRoot || '',
      lines,
      text,
      heading,
      selector,
      comment,
      targetRef: target.ref || null,
    })

    store.getState().addReviewComment(draftTarget, comment, {
      appendReference: true,
      insertAtCaret: true,
    })

    if (prompt && prompt.trim()) {
      insertInstructionText(draftTarget, comment.id, prompt)
    }

    if (mode !== 'send') {
      return { ok: true, mode: 'insert', id: comment.id, isSideChat, targetTitle }
    }

    if (hadOtherDraft) {
      return { ok: true, mode: 'staged-existing-draft', id: comment.id, isSideChat, targetTitle }
    }

    const stagedSnapshot = snapshotSendableDraft(getDraft(draftTarget))
    const stagedMain = getThread()
    const expectedMainKey = isSideChat
      ? target.parentThreadKey || stagedMain?.threadKey || makeThreadKey(stagedMain?.ref) || null
      : target.threadKey || makeThreadKey(target.ref) || stagedMain?.threadKey || makeThreadKey(stagedMain?.ref) || null
    const expectedDraftKey = draftTargetKeyOf(draftTarget)
    const isTargetContextStillActive = () => {
      if (!isActive()) return false
      const curMain = getThread()
      if (!curMain) return false
      if (expectedMainKey) {
        const curMainKey = curMain.threadKey || makeThreadKey(curMain.ref)
        if (curMainKey && curMainKey !== expectedMainKey) return false
      }
      if (!isSideChat && expectedDraftKey) {
        const curDraftKey = draftTargetKeyOf(curMain.draftTarget)
        if (curDraftKey && curDraftKey !== expectedDraftKey) return false
      }
      if (isSideChat && getSideChatUnavailableReason(target)) return false
      return true
    }

    let form = null
    if (isSideChat) {
      // Strictly submit the side chat's own form; NEVER fall back to the main composer form.
      form = await waitForSideChatForm(target, isTargetContextStillActive)
    } else {
      const initialMainForm = findMainComposerForm(host)
      // Wait two frames + a macrotask tick so React's useLayoutEffect (TipTap sync)
      // AND useEffect ref updates commit before form.requestSubmit().
      await waitTwoFramesAndTick()
      if (isTargetContextStillActive()) {
        const latestMainForm = findMainComposerForm(host)
        const formReplaced = !!initialMainForm && latestMainForm !== initialMainForm
        form = formReplaced ? null : latestMainForm
      }
    }

    const latestDraft = getDraft(draftTarget)
    const stillPresent = !!latestDraft?.reviewComments?.some((c) => c.id === comment.id)
    if (!stillPresent) {
      return { ok: false, mode: 'removed-before-send', id: comment.id, isSideChat, targetTitle }
    }
    const postWaitUnavail = isSideChat ? getSideChatUnavailableReason(target) : null
    if (postWaitUnavail) {
      return { ok: false, mode: 'target-unavailable', reason: postWaitUnavail, id: comment.id, isSideChat, targetTitle }
    }
    if (snapshotSendableDraft(latestDraft) !== stagedSnapshot) {
      return { ok: true, mode: 'staged-existing-draft', id: comment.id, isSideChat, targetTitle }
    }
    if (!form || typeof form.requestSubmit !== 'function' || !isTargetContextStillActive()) {
      return { ok: true, mode: 'staged-no-form', id: comment.id, isSideChat, targetTitle }
    }
    form.requestSubmit()
    return { ok: true, mode: 'send', id: comment.id, isSideChat, targetTitle }
  }

  function removeChip(commentId, explicitDraftTarget) {
    const store = getDraftStore()
    const draftTarget = explicitDraftTarget || getThread()?.draftTarget
    if (!store || !draftTarget) return
    store.getState().removeReviewComment(draftTarget, commentId)
    registry.delete(commentId)
  }

  function locateChip(comment, explicitTargetRef) {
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
      sourceRoot: meta?.sourceRoot || '',
      text: meta?.text || comment.diff || '',
      selector: meta?.selector || '',
      lines: range,
      targetThreadRef: explicitTargetRef ?? meta?.targetRef ?? getThread()?.ref ?? null,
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
  // review-comment chips (righthtml-*) inside either the main composer/messages
  // or a side-chat pane's composer/messages.
  function attachChipClickListener() {
    const onClick = (e) => {
      if (!isActive()) return
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return
      const target = e.target
      if (!(target instanceof Element)) return
      const mainThread = getThread()
      if (!mainThread) return

      // 1. Inside composer editor: resolve TipTap composer-context-reference node
      const editorEl = target.closest('[data-testid="composer-editor"]')
      if (editorEl && editorEl.editor?.view) {
        const sidePane = editorEl.closest('[data-side-chat-pane]')
        const sideThreadId = sidePane?.getAttribute('data-side-chat-pane') || null
        const sideRef =
          sideThreadId && mainThread.environmentId && sideThreadId !== mainThread.threadId
            ? { environmentId: mainThread.environmentId, threadId: sideThreadId }
            : null
        const draftTarget = sideRef || mainThread.draftTarget
        const locateTargetRef = sideRef || mainThread.ref || null
        const ctxId = resolveComposerChipContextId(editorEl, target)
        if (typeof ctxId === 'string' && ctxId.startsWith('review-comment_righthtml-')) {
          const id = ctxId.slice('review-comment_'.length)
          const draft = getDraft(draftTarget)
          const c = draft?.reviewComments?.find((x) => x.id === id)
          if (c) {
            if (e.altKey) {
              e.preventDefault()
              e.stopImmediatePropagation()
            }
            locateChip(c, locateTargetRef)
          }
        }
        return
      }

      // 2. Inside sent message bubble: match only RightHTML context records from that thread
      const msgEl = target.closest('[data-message-id]')
      if (!msgEl) return
      const chip = target.closest('[data-context-chip], [data-composer-context-reference], button')
      if (!chip) return
      const msgId = msgEl.getAttribute('data-message-id')
      const sidePane = msgEl.closest('[data-side-chat-pane]')
      const sideThreadId = sidePane?.getAttribute('data-side-chat-pane') || null
      const targetRef =
        sideThreadId && mainThread.environmentId && sideThreadId !== mainThread.threadId
          ? { environmentId: mainThread.environmentId, threadId: sideThreadId }
          : mainThread.ref
      if (!msgId || !targetRef || !host.t3?.atoms?.threadState) return
      try {
        const res = host.t3.get(host.t3.atoms.threadState(targetRef.environmentId, targetRef.threadId))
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
            targetThreadRef: targetRef,
          })
        }
      } catch {}
    }
    window.addEventListener('click', onClick, true)
    return () => window.removeEventListener('click', onClick, true)
  }

  // ---- AbovePrompt Chip Bar (supports main composer AND mounted side-chat composers) ----
  function createChipBarController({ isEnabled }) {
    const slots = new Map() // 'main' | `side:${threadId}` -> { barEl, openCardId, closeTimer, lastSig }
    let unsubDraft = null
    let observer = null
    let rafId = null
    let alive = true

    function removeSlot(key) {
      const slot = slots.get(key)
      if (!slot) return
      clearTimeout(slot.closeTimer)
      slot.barEl?.remove()
      slots.delete(key)
    }

    function removeAllBars() {
      for (const key of [...slots.keys()]) removeSlot(key)
    }

    function ensureSlot({ key, composerHost, draftTarget, locateTargetRef }, forceRender) {
      if (!composerHost || !draftTarget) {
        removeSlot(key)
        return
      }
      const draft = getDraft(draftTarget)
      const chips = (draft?.reviewComments ?? []).filter((c) => String(c.id).startsWith('righthtml-'))
      if (!chips.length) {
        removeSlot(key)
        return
      }

      let slot = slots.get(key)
      if (!slot) {
        const barEl = document.createElement('div')
        barEl.className = 'rht-chip-bar'
        barEl.setAttribute('data-righthtml-chip-bar', 'true')
        slot = { barEl, openCardId: null, closeTimer: null, lastSig: '' }
        slots.set(key, slot)
      }
      const needsAttach = !isChipBarAttached(slot.barEl, composerHost)
      if (needsAttach) {
        const anchor = findChipBarAnchor(composerHost)
        composerHost.parentElement?.insertBefore(slot.barEl, anchor)
      }
      const sig = `${chips.map((c) => `${c.id}:${c.filePath}:${c.rangeLabel}`).join('|')}||${slot.openCardId || ''}||${t('t3.chipLocate')}`
      if (forceRender || needsAttach || sig !== slot.lastSig) {
        slot.lastSig = sig
        renderBar(slot, chips, draftTarget, locateTargetRef)
      }
    }

    function ensureMounted(forceRender = false) {
      if (!alive || !isEnabled()) return removeAllBars()
      const mainThread = getThread()
      if (!mainThread) return removeAllBars()

      const targets = []
      const mainHost = findMainComposerHost(host)
      if (mainHost && mainThread.draftTarget) {
        targets.push({
          key: 'main',
          composerHost: mainHost,
          draftTarget: mainThread.draftTarget,
          locateTargetRef: mainThread.ref || null,
        })
      }

      if (mainThread.environmentId) {
        for (const { threadId, pane } of findMountedSideChatPanes()) {
          if (threadId === mainThread.threadId) continue
          const sideHost = pane.querySelector('[data-slot="composer-host"]')
          if (!sideHost) continue
          const sideRef = { environmentId: mainThread.environmentId, threadId }
          targets.push({
            key: `side:${threadId}`,
            composerHost: sideHost,
            draftTarget: sideRef,
            locateTargetRef: sideRef,
          })
        }
      }

      const activeKeys = new Set(targets.map((x) => x.key))
      for (const key of [...slots.keys()]) {
        if (!activeKeys.has(key)) removeSlot(key)
      }
      for (const target of targets) {
        ensureSlot(target, forceRender)
      }
    }

    function scheduleEnsure() {
      if (!alive || rafId != null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        ensureMounted()
      })
    }

    function renderBar(slot, chips, draftTarget, locateTargetRef) {
      const { barEl } = slot
      if (!barEl) return
      const active = chips.find((c) => c.id === slot.openCardId) || null
      barEl.replaceChildren()

      if (active) {
        const card = document.createElement('div')
        card.className = 'rht-chip-card'
        card.addEventListener('pointerenter', () => clearTimeout(slot.closeTimer))
        card.addEventListener('pointerleave', () => {
          clearTimeout(slot.closeTimer)
          slot.closeTimer = setTimeout(() => {
            slot.openCardId = null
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
          slot.openCardId = null
          removeChip(active.id, draftTarget)
        }
        const locateBtn = document.createElement('button')
        locateBtn.type = 'button'
        locateBtn.className = 'rht-chip-btn primary'
        locateBtn.textContent = `⌖ ${t('t3.chipLocate')}`
        locateBtn.onclick = () => locateChip(active, locateTargetRef)
        actions.append(removeBtn, locateBtn)

        card.append(head, excerpt, actions)
        barEl.append(card)
      }

      const row = document.createElement('div')
      row.className = 'rht-chip-row'
      chips.forEach((c, idx) => {
        const pill = document.createElement('button')
        pill.type = 'button'
        pill.className = `rht-chip-pill${c.id === slot.openCardId ? ' on' : ''}`
        const name = (c.filePath || '').split('/').pop() || c.filePath
        pill.title = `${c.filePath}${c.rangeLabel ? ` (${c.rangeLabel})` : ''}`
        pill.textContent = `Ⓗ ${idx + 1} · ${name}${c.rangeLabel ? ` ${c.rangeLabel}` : ''}`
        pill.addEventListener('pointerenter', () => {
          clearTimeout(slot.closeTimer)
          if (slot.openCardId !== c.id) {
            slot.openCardId = c.id
            renderBar(slot, chips, draftTarget, locateTargetRef)
          }
        })
        pill.addEventListener('pointerleave', () => {
          clearTimeout(slot.closeTimer)
          slot.closeTimer = setTimeout(() => {
            slot.openCardId = null
            ensureMounted()
          }, 220)
        })
        pill.addEventListener('click', () => locateChip(c, locateTargetRef))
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
      if (rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
      rafId = null
      unsubDraft?.()
      unsubDraft = null
      observer?.disconnect()
      observer = null
      removeAllBars()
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
