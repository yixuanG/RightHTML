import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  buildReviewComment,
  clampUtf8,
  createComposerBridge,
  findChipBarAnchor,
  isChipBarAttached,
  parseLineRange,
} from '../src/web/composer.js'
import {
  collectAssetUrls,
  discoverT3Internals,
  isRendererModuleCandidate,
  resetDiscoveryCache,
} from '../src/web/discover.js'
import { computeChangedLineRange, createEditorPanel } from '../src/web/editor-panel.js'
import { allStrings, createTranslator } from '../src/web/i18n.js'
import { createOverlayManager, isEditableSurface, subscribeOpenFile } from '../src/web/overlay.js'
import { attachSlashCommands, parseSlashCommand } from '../src/web/slash.js'
import {
  isComposableSideThread,
  makeThreadKey,
  parseThreadKey,
  resolveFileAbs,
  resolveThreadContext,
  toRelativePath,
} from '../src/web/thread.js'
import {
  cleanTransportText,
  extractFileChangesFromThreadState,
  extractHtmlToolCallsFromThreadState,
  extractLinkTarget,
  matchPendingRange,
  parseLinkRange,
} from '../src/web/timeline.js'
import { splitUtf8Chunks } from '../src/web/transport.js'

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'web')
const enc = new TextEncoder()
const hasLoneSurrogate = (s) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s)

describe('composer: buildReviewComment & clampUtf8', () => {
  it('enforces T3 server ReviewCommentContextRecord bounds and HTML fenceLanguage', () => {
    const hugeDiff = '<p>中文段落🚀测试内容</p>\n'.repeat(3000)
    const hugePath = `${'pages/'.repeat(400)}index.html`
    const hugeHeading = `Hero\nSection ${'Title '.repeat(40)}`

    const rec = buildReviewComment({
      rel: hugePath,
      text: hugeDiff,
      heading: hugeHeading,
      selector: 'main > section.hero > h1',
      lines: '42-50',
    })

    assert.match(rec.id, /^righthtml-[a-z0-9_-]+$/i)
    assert.ok(`review-comment_${rec.id}`.length <= 128)
    assert.match(`review-comment_${rec.id}`, /^[a-z0-9_-]+$/i)
    assert.match(rec.sectionId, /^righthtml:[0-9a-f]{16}$/)
    assert.ok(rec.sectionTitle.length > 0 && rec.sectionTitle.length <= 180)
    assert.ok(!rec.sectionTitle.includes('\n'))
    assert.ok(rec.filePath.length > 0 && rec.filePath.length <= 2048)
    assert.equal(rec.startIndex, 41)
    assert.equal(rec.endIndex, 49)
    assert.equal(rec.rangeLabel, 'L42 to L50')
    assert.equal(rec.text, '')
    assert.ok(enc.encode(rec.diff).length <= 30_000)
    assert.equal(hasLoneSurrogate(rec.diff), false)
    assert.equal(rec.fenceLanguage, 'html')
  })

  it('handles single-line, generated DOM selector, and invalid ranges safely', () => {
    assert.deepEqual(parseLineRange('12'), { startLine: 12, endLine: 12 })
    assert.deepEqual(parseLineRange('12-18'), { startLine: 12, endLine: 18 })
    assert.deepEqual(parseLineRange('20-10'), { startLine: 20, endLine: 20 })
    assert.deepEqual(parseLineRange(undefined), { startLine: 1, endLine: 1 })

    const generated = buildReviewComment({ rel: 'chart.html', text: '<div class="made">Chart</div>', selector: '#gen > p.made' })
    assert.equal(generated.rangeLabel, 'DOM')
    assert.equal(generated.sectionTitle, '#gen > p.made')
  })

  it('clampUtf8 never exceeds maxBytes and never splits UTF-16 surrogate pairs', () => {
    const emojis = '🎉'.repeat(30)
    for (const limit of [0, 3, 4, 5, 8, 11, 20, 40]) {
      const out = clampUtf8(emojis, limit)
      assert.ok(enc.encode(out).length <= limit)
      assert.equal(hasLoneSurrogate(out), false)
    }
  })
})

describe('coexistence: chip bar placement with RightMD', () => {
  function linkSiblings(nodes) {
    const parent = { children: nodes }
    nodes.forEach((n, i) => {
      n.parentElement = parent
      n.previousElementSibling = nodes[i - 1] ?? null
      n.nextElementSibling = nodes[i + 1] ?? null
    })
    return parent
  }

  it('inserts RightHTML chip bar before RightMD chip bar and treats stacked bars as attached (zero fighting)', () => {
    const mk = (attr) => ({
      hasAttribute: (k) => k === attr,
      parentElement: null,
      previousElementSibling: null,
      nextElementSibling: null,
    })
    const rhtBar = mk('data-righthtml-chip-bar')
    const rmdBar = mk('data-rightmd-chip-bar')
    const composerHost = mk('data-slot')

    linkSiblings([rmdBar, composerHost])
    assert.equal(findChipBarAnchor(composerHost), rmdBar)
    assert.equal(isChipBarAttached(rhtBar, composerHost), false)

    // Once inserted before rmdBar, rhtBar -> rmdBar -> composerHost satisfies BOTH RightMD and RightHTML
    linkSiblings([rhtBar, rmdBar, composerHost])
    assert.equal(isChipBarAttached(rhtBar, composerHost), true)
    assert.equal(rmdBar.nextElementSibling, composerHost)
  })
})

describe('transport: splitUtf8Chunks', () => {
  it('splits large UTF-8 / CJK / emoji content without data loss or lone surrogates', () => {
    const sample = `${'<p>Hello 你好 🚀✨</p>\n'.repeat(1200)}END`
    const chunks = splitUtf8Chunks(sample, 10_000)
    assert.ok(chunks.length > 1)
    for (const c of chunks) {
      assert.ok(enc.encode(c).length <= 10_000)
      assert.equal(hasLoneSurrogate(c), false)
    }
    assert.equal(chunks.join(''), sample)
  })

  it('splits a 7.5 MB ASCII HTML payload into well under 256 chunks with exact round-trip', () => {
    const big = `${'<p>0123456789abcdefghijklmnopqrstuvwxyz0123456789</p>\n'.repeat(140_000)}`
    const chunks = splitUtf8Chunks(big, 150_000)
    assert.ok(chunks.length > 40 && chunks.length <= 100, `unexpected chunk count ${chunks.length}`)
    for (const c of chunks) {
      assert.ok(enc.encode(c).length <= 150_000)
    }
    assert.equal(chunks.join(''), big)
  })
})

describe('slash, timeline, thread, overlay & diff helpers', () => {
  it('parses /html and /html-locate commands accurately', () => {
    assert.deepEqual(parseSlashCommand('/html'), { kind: 'open', path: '', create: false })
    assert.deepEqual(parseSlashCommand('/html index.html'), { kind: 'open', path: 'index.html', create: false })
    assert.deepEqual(parseSlashCommand('/html "site/my page.htm"'), { kind: 'open', path: 'site/my page.htm', create: false })
    assert.deepEqual(parseSlashCommand('/html --new pages/landing.html'), { kind: 'open', path: 'pages/landing.html', create: true })
    assert.deepEqual(parseSlashCommand('/html --status'), { kind: 'status' })
    assert.deepEqual(parseSlashCommand('/html-locate'), { kind: 'locate-usage' })
    assert.deepEqual(parseSlashCommand('/html-locate site/index.html:12-18'), {
      kind: 'locate',
      path: 'site/index.html',
      text: '',
      lines: '12-18',
    })
    assert.deepEqual(parseSlashCommand('/html-locate "a b.htm":5 Hero title'), {
      kind: 'locate',
      path: 'a b.htm',
      text: 'Hero title',
      lines: '5',
    })
    assert.deepEqual(parseSlashCommand('/html-locate find this heading'), {
      kind: 'locate',
      path: '',
      text: 'find this heading',
      lines: undefined,
    })
    assert.equal(parseSlashCommand('/html5 foo.html'), null)
    assert.equal(parseSlashCommand('/md README.md'), null)
  })

  it('extracts multi-line ranges from HTML links and avoids basename collisions', () => {
    assert.equal(parseLinkRange('file:///repo/index.html#L12-L18'), '12-18')
    assert.equal(parseLinkRange('pages/app.htm:22-27'), '22-27')
    assert.equal(parseLinkRange('docs/spec.md:10-20'), null)

    const t1 = extractLinkTarget('file:///Users/mac/repo/site/my%20page.html#L10-L20')
    assert.deepEqual(t1, { pathHint: '/users/mac/repo/site/my page.html', lines: '10-20' })
    assert.equal(matchPendingRange(t1, 'site/my page.html'), true)
    assert.equal(matchPendingRange(t1, 'other/my page.html'), false)
    assert.equal(extractLinkTarget('file:///Users/mac/repo/README.md#L1-L5'), null)
  })

  it('extracts HTML file_change items and html_open / html_locate dynamic_tool items', () => {
    assert.equal(cleanTransportText('<h1>Hi</h1>\n… output truncated for transport'), '<h1>Hi</h1>')

    const stateVal = {
      value: {
        data: {
          value: {
            turnItems: [
              {
                id: 'fc-1',
                type: 'file_change',
                status: 'completed',
                changes: [
                  { path: 'README.md', newStr: '# md ignored by RightHTML' },
                  { path: 'site/index.html', newStr: '<h1>New Title</h1>\n… output truncated for transport' },
                ],
              },
              {
                id: 'dt-1',
                type: 'dynamic_tool',
                status: 'completed',
                toolName: 'mcp__righthtml__html_locate',
                input: { path: 'site/index.html', lines: '10-12', selector: 'h1.hero' },
              },
            ],
          },
        },
      },
    }
    const fc = extractFileChangesFromThreadState(stateVal)
    assert.equal(fc.size, 1)
    assert.equal(fc.get('fc-1').fileName, 'site/index.html')
    assert.equal(fc.get('fc-1').newStr, '<h1>New Title</h1>')

    const tools = extractHtmlToolCallsFromThreadState(stateVal)
    assert.equal(tools.size, 1)
    assert.deepEqual(tools.get('dt-1'), {
      id: 'dt-1',
      kind: 'locate',
      path: 'site/index.html',
      lines: '10-12',
      selector: 'h1.hero',
      text: '',
      status: 'completed',
    })
  })

  it('computes changed line ranges and recognizes only .html/.htm surfaces', () => {
    assert.equal(computeChangedLineRange('<p>a</p>\n', '<p>a</p>\n'), null)
    assert.equal(computeChangedLineRange('<a>\n<b>\n<c>\n', '<a>\n<B>\n<C>\n'), '2-3')

    assert.deepEqual(parseThreadKey('env-1:thread-abc'), { environmentId: 'env-1', threadId: 'thread-abc' })
    assert.equal(resolveFileAbs('/repo/work', 'site/a.html'), '/repo/work/site/a.html')
    assert.equal(toRelativePath('/repo/work', '/repo/work/site/a.html'), 'site/a.html')

    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'index.html' }), true)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'PAGE.HTM' }), true)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'README.md' }), false)
    assert.equal(isEditableSurface({ kind: 'file', relativePath: 'app.ts' }), false)
    assert.equal(isEditableSurface({ kind: 'browser', url: 'http://localhost' }), false)
  })
})

describe('composer: createComposerBridge stageQuote lifecycle', () => {
  function makeMockStore(initial = { prompt: '', reviewComments: [] }) {
    const state = {
      draft: { ...initial, reviewComments: [...(initial.reviewComments || [])] },
      getComposerDraft() {
        return state.draft
      },
      addReviewComment(_target, comment) {
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        state.draft = {
          ...state.draft,
          prompt: state.draft.prompt ? `${state.draft.prompt} ${token} ` : `${token} `,
          reviewComments: [...state.draft.reviewComments.filter((c) => c.id !== comment.id), comment],
        }
      },
      removeReviewComment(_target, id) {
        state.draft = {
          ...state.draft,
          prompt: state.draft.prompt
            .replace(new RegExp(`\\[[^\\]]*\\]\\(t3-context://v1/review-comment/review-comment_${id}\\)\\s*`, 'g'), '')
            .trim(),
          reviewComments: state.draft.reviewComments.filter((c) => c.id !== id),
        }
      },
      setPrompt(_target, prompt) {
        state.draft = { ...state.draft, prompt }
      },
    }
    return { getState: () => state, subscribe: () => () => {} }
  }

  it('stages a native review-comment chip + instruction and locates/removes cleanly', async () => {
    const store = makeMockStore()
    const located = []
    const bridge = createComposerBridge(
      { dom: { composer: () => null } },
      {
        getT3: () => ({ draftStore: store }),
        getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
        onLocate: (x) => located.push(x),
        t: (k) => k,
      },
    )

    const res = await bridge.stageQuote({
      absPath: '/repo/index.html',
      rel: 'index.html',
      text: '<h2>Pricing</h2>',
      prompt: 'Make this punchier',
      heading: 'Pricing',
      lines: '18-20',
      mode: 'insert',
    })

    assert.equal(res.ok, true)
    assert.equal(res.mode, 'insert')
    const draft = store.getState().draft
    assert.equal(draft.reviewComments.length, 1)
    assert.equal(draft.reviewComments[0].fenceLanguage, 'html')
    assert.match(draft.prompt, /t3-context:\/\/v1\/review-comment\/review-comment_righthtml-/)
    assert.match(draft.prompt, /Make this punchier/)

    bridge.locateChip(draft.reviewComments[0])
    assert.equal(located.length, 1)
    assert.equal(located[0].absPath, '/repo/index.html')
    assert.equal(located[0].lines, '18-20')

    bridge.removeChip(res.id)
    assert.equal(store.getState().draft.reviewComments.length, 0)
  })

  it('treats RightMD chips as unrelated draft so ⌘Enter never accidentally submits them', async () => {
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
    let submitCount = 0
    const fakeForm = { requestSubmit: () => { submitCount += 1 } }
    const fakeComposer = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? fakeForm : null),
      closest: () => null,
    }
    try {
      const storeWithRmd = makeMockStore({
        prompt: '[README.md L1](t3-context://v1/review-comment/review-comment_rightmd-abc123) ',
        reviewComments: [{ id: 'rightmd-abc123', filePath: 'README.md' }],
      })
      const b1 = createComposerBridge(
        { dom: { composer: () => fakeComposer } },
        {
          getT3: () => ({ draftStore: storeWithRmd }),
          getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
          t: (k) => k,
        },
      )
      const r1 = await b1.stageQuote({
        absPath: '/repo/index.html',
        rel: 'index.html',
        text: '<h1>Hi</h1>',
        prompt: 'change color',
        lines: '5',
        mode: 'send',
      })
      assert.equal(r1.mode, 'staged-existing-draft')
      assert.equal(submitCount, 0)

      const storeWithRht = makeMockStore({
        prompt: '[index.html L1](t3-context://v1/review-comment/review-comment_righthtml-abc123) ',
        reviewComments: [{ id: 'righthtml-abc123', filePath: 'index.html' }],
      })
      const b2 = createComposerBridge(
        { dom: { composer: () => fakeComposer } },
        {
          getT3: () => ({ draftStore: storeWithRht }),
          getThread: () => ({ draftTarget: { environmentId: 'e1', threadId: 't1' } }),
          t: (k) => k,
        },
      )
      const r2 = await b2.stageQuote({
        absPath: '/repo/index.html',
        rel: 'index.html',
        text: '<p>Body</p>',
        prompt: 'fix both',
        lines: '6',
        mode: 'send',
      })
      assert.equal(r2.mode, 'send')
      assert.equal(submitCount, 1)
    } finally {
      globalThis.requestAnimationFrame = origRaf
    }
  })
})

describe('side-chat routing: subscribeOpenFile, overlay origin tracking, and isolated side-chat staging/sending', () => {
  function makeMultiThreadDraftStore(initialByKey = {}) {
    const drafts = new Map()
    for (const [k, v] of Object.entries(initialByKey)) {
      drafts.set(k, { prompt: '', reviewComments: [], ...v, reviewComments: [...(v.reviewComments || [])] })
    }
    const keyOf = (t) => (typeof t === 'string' ? t : `${t.environmentId}:${t.threadId}`)
    const ensure = (t) => {
      const k = keyOf(t)
      if (!drafts.has(k)) drafts.set(k, { prompt: '', reviewComments: [] })
      return k
    }
    const state = {
      getComposerDraft(target) {
        return drafts.get(keyOf(target)) ?? { prompt: '', reviewComments: [] }
      },
      addReviewComment(target, comment) {
        const k = ensure(target)
        const d = drafts.get(k)
        const token = `[${comment.filePath} ${comment.rangeLabel}](t3-context://v1/review-comment/review-comment_${comment.id})`
        drafts.set(k, {
          ...d,
          prompt: d.prompt ? `${d.prompt} ${token} ` : `${token} `,
          reviewComments: [...d.reviewComments.filter((c) => c.id !== comment.id), comment],
        })
      },
      removeReviewComment(target, id) {
        const k = ensure(target)
        const d = drafts.get(k)
        drafts.set(k, {
          ...d,
          prompt: d.prompt
            .replace(new RegExp(`\\[[^\\]]*\\]\\(t3-context://v1/review-comment/review-comment_${id}\\)\\s*`, 'g'), '')
            .trim(),
          reviewComments: d.reviewComments.filter((c) => c.id !== id),
        })
      },
      setPrompt(target, prompt) {
        const k = ensure(target)
        drafts.set(k, { ...drafts.get(k), prompt })
      },
    }
    return { getState: () => state, subscribe: () => () => {}, drafts }
  }

  function makeMockRightPanelStore({ mainKey, sideRedirects = {}, initialSurfaces = [] }) {
    let revealSeq = 0
    const listeners = new Set()
    const openedCalls = []
    const activatedCalls = []
    let state = {
      byThreadKey: {
        [mainKey]: {
          isOpen: true,
          activeSurfaceId: initialSurfaces[0]?.id ?? null,
          surfaces: [...initialSurfaces],
        },
      },
      userActionRevisionByThreadKey: { [mainKey]: 0 },
      openFile(callerRef, relativePath, revealLine) {
        openedCalls.push({ callerRef, relativePath, revealLine })
        const callerKey = makeThreadKey(callerRef)
        const panelKey = sideRedirects[callerKey] ?? callerKey
        const cur = state.byThreadKey[panelKey] ?? { isOpen: true, activeSurfaceId: null, surfaces: [] }
        const id = `file:${relativePath}`
        const surf = {
          id,
          kind: 'file',
          relativePath,
          revealLine: typeof revealLine === 'number' && Number.isFinite(revealLine) ? Math.max(1, Math.trunc(revealLine)) : null,
          revealRequestId: ++revealSeq,
        }
        const exists = cur.surfaces.some((s) => s.id === id)
        const surfaces = exists ? cur.surfaces.map((s) => (s.id === id ? surf : s)) : [...cur.surfaces, surf]
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { isOpen: true, activeSurfaceId: id, surfaces } },
          userActionRevisionByThreadKey: {
            ...state.userActionRevisionByThreadKey,
            [panelKey]: (state.userActionRevisionByThreadKey[panelKey] ?? 0) + 1,
          },
        }
        for (const fn of listeners) fn(state)
      },
      activateSurface(panelRef, surfaceId) {
        activatedCalls.push({ panelRef, surfaceId })
        const panelKey = makeThreadKey(panelRef)
        const cur = state.byThreadKey[panelKey]
        if (!cur || !cur.surfaces.some((s) => s.id === surfaceId)) return
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { ...cur, isOpen: true, activeSurfaceId: surfaceId } },
        }
        for (const fn of listeners) fn(state)
      },
      closeSurface(panelRef, surfaceId) {
        const panelKey = makeThreadKey(panelRef)
        const cur = state.byThreadKey[panelKey]
        if (!cur) return
        const surfaces = cur.surfaces.filter((s) => s.id !== surfaceId)
        const activeSurfaceId = cur.activeSurfaceId === surfaceId ? surfaces[0]?.id ?? null : cur.activeSurfaceId
        state = {
          ...state,
          byThreadKey: { ...state.byThreadKey, [panelKey]: { ...cur, surfaces, activeSurfaceId } },
        }
        for (const fn of listeners) fn(state)
      },
    }
    return {
      getState: () => state,
      setState: (partial) => {
        state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
      },
      subscribe: (fn) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      openedCalls,
      activatedCalls,
    }
  }

  function makeMockHost(shellsByKey = {}) {
    return {
      t3: {
        atoms: {
          threads: {
            threadShellAtom: (ref) => makeThreadKey(ref),
          },
        },
        get: (atomKey) => shellsByKey[atomKey] ?? null,
      },
    }
  }

  it('subscribeOpenFile shares one hook across extensions, captures side-chat callerRef, and unwraps cleanly', () => {
    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    const store = makeMockRightPanelStore({
      mainKey: 'e1:main',
      sideRedirects: { 'e1:side-1': 'e1:main' },
      initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
    })
    const origOpenFile = store.getState().openFile

    const eventsA = []
    const eventsB = []
    const unsubA = subscribeOpenFile(store, (ev) => eventsA.push(ev))
    const wrappedFn = store.getState().openFile
    assert.notEqual(wrappedFn, origOpenFile)

    const unsubB = subscribeOpenFile(store, (ev) => eventsB.push(ev))
    assert.equal(store.getState().openFile, wrappedFn)

    store.getState().openFile(sideRef, 'site/index.html', 20)
    assert.equal(eventsA.length, 1)
    assert.equal(eventsB.length, 1)
    assert.equal(eventsA[0].callerKey, 'e1:side-1')
    assert.equal(eventsA[0].panelKey, 'e1:main')
    assert.equal(eventsA[0].surface.id, 'file:site/index.html')

    unsubA()
    assert.equal(store.getState().openFile, wrappedFn)
    store.getState().openFile(mainRef, 'site/index.html')
    assert.equal(eventsA.length, 1)
    assert.equal(eventsB.length, 2)
    assert.equal(eventsB[1].callerKey, 'e1:main')

    unsubB()
    assert.equal(store.getState().openFile, origOpenFile)
  })

  it('isComposableSideThread rejects read-only provider subagents and deleted threads', () => {
    const host = makeMockHost({
      'e1:side-1': { title: 'UI side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      'e1:sub-ro': { title: 'Provider subagent', lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider', deletedAt: null },
      'e1:deleted': { title: 'Deleted side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: '2026-12-01T00:00:00Z' },
    })
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'side-1' }), true)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'sub-ro' }), false)
    assert.equal(isComposableSideThread(host, { environmentId: 'e1', threadId: 'deleted' }), false)
  })

  it('overlay retains closed/deleted/read-only side origins for HTML files without silent main fallback and passes numeric revealLine', () => {
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const roSubRef = { environmentId: 'e1', threadId: 'sub-ro' }
      const deletedRef = { environmentId: 'e1', threadId: 'side-del' }
      const host = makeMockHost({
        'e1:main': { title: 'Main conversation', deletedAt: null },
        'e1:side-1': { title: 'Landing page tweak', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        'e1:sub-ro': { title: 'Provider subagent', lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider', deletedAt: null },
        'e1:side-del': { title: 'Deleted side chat', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: '2026-12-01T00:00:00Z' },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main', 'e1:sub-ro': 'e1:main', 'e1:side-del': 'e1:main' },
        initialSurfaces: [
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
          { id: 'thread:sub-ro', kind: 'thread', threadId: 'sub-ro' },
          { id: 'thread:side-del', kind: 'thread', threadId: 'side-del' },
        ],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main conversation',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: { el: { parentElement: null, remove() {} }, flushSave: async () => {}, clearWatch() {} },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      rightPanelStore.getState().openFile(sideRef, 'site/index.html')
      assert.equal(overlay.getQuoteTarget().isSideChat, true)
      assert.equal(overlay.getQuoteTarget().canStage, true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')
      assert.deepEqual(
        overlay.getAvailableTargets().map((x) => x.threadKey),
        ['e1:main', 'e1:side-1'],
      )

      assert.equal(overlay.setQuoteTarget(mainRef), true)
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.setQuoteTarget(sideRef), true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      rightPanelStore.getState().openFile(mainRef, 'site/index.html')
      assert.equal(overlay.getQuoteTarget().isSideChat, false)

      // Opening from read-only provider subagent or deleted side chat retains origin & blocks staging (NEVER silently falls back to main!)
      rightPanelStore.getState().openFile(roSubRef, 'site/ro.html')
      const roTarget = overlay.getQuoteTarget()
      assert.equal(roTarget.isSideChat, true)
      assert.equal(roTarget.canStage, false)
      assert.equal(roTarget.unavailableReason, 'read-only')
      assert.equal(roTarget.draftTarget, null)

      rightPanelStore.getState().openFile(deletedRef, 'site/del.html')
      const delTarget = overlay.getQuoteTarget()
      assert.equal(delTarget.isSideChat, true)
      assert.equal(delTarget.canStage, false)
      assert.equal(delTarget.unavailableReason, 'deleted')
      assert.equal(delTarget.draftTarget, null)

      overlay.openInRightPanel('/repo/site/pricing.html', { lines: '24-30', targetThreadRef: sideRef })
      const lastOpen = rightPanelStore.openedCalls.at(-1)
      assert.deepEqual(lastOpen.callerRef, mainRef)
      assert.equal(lastOpen.relativePath, 'site/pricing.html')
      assert.equal(lastOpen.revealLine, 24)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')
      assert.equal(overlay.getQuoteTarget().canStage, true)

      // Closing side-chat tab retains file origin as closed (NEVER silently reroutes to main!)
      rightPanelStore.getState().closeSurface(mainRef, 'thread:side-1')
      overlay.sync()
      const closedTarget = overlay.getQuoteTarget()
      assert.equal(closedTarget.isSideChat, true)
      assert.equal(closedTarget.threadKey, 'e1:side-1')
      assert.equal(closedTarget.canStage, false)
      assert.equal(closedTarget.unavailableReason, 'closed')
      assert.equal(closedTarget.draftTarget, null)

      // Explicit switch to Main unlocks staging
      assert.equal(overlay.setQuoteTarget(mainRef), true)
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.getQuoteTarget().canStage, true)

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('stageQuote refuses closed/deleted/read-only targets with zero writes or submits', async () => {
    const mainRef = { environmentId: 'e1', threadId: 'main' }
    let mainSubmitCount = 0
    const mainForm = { isConnected: true, requestSubmit: () => { mainSubmitCount += 1 } }
    const mainHost = { isConnected: true, querySelector: () => mainForm, closest: () => null }
    const draftStore = makeMultiThreadDraftStore({ 'e1:main': { prompt: '', reviewComments: [] } })

    for (const reason of ['closed', 'deleted', 'read-only']) {
      const blockedTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: { environmentId: 'e1', threadId: 'side-1' },
        draftTarget: null,
        isSideChat: true,
        canStage: false,
        unavailableReason: reason,
        title: 'Side chat',
      }
      const bridge = createComposerBridge(
        { dom: { composer: () => mainHost } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef }),
          getQuoteTarget: () => blockedTarget,
          t: (k) => k,
        },
      )
      for (const mode of ['insert', 'send']) {
        const res = await bridge.stageQuote({
          absPath: '/repo/site/index.html',
          rel: 'site/index.html',
          text: '<h1>Blocked</h1>',
          prompt: 'Edit this',
          lines: '3',
          mode,
        })
        assert.equal(res.ok, false)
        assert.equal(res.mode, 'target-unavailable')
        assert.equal(res.reason, reason)
        assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, '')
        assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)
        assert.equal(mainSubmitCount, 0)
      }
    }
  })

  it('click fallback never claims a main-thread HTML file when main and side opens race before rAF', () => {
    const origRaf = globalThis.requestAnimationFrame
    const origWin = globalThis.window
    const origElem = globalThis.Element
    const listeners = new Map()
    globalThis.requestAnimationFrame = () => 1
    class FakeElement {}
    globalThis.Element = FakeElement
    globalThis.window = {
      addEventListener(type, fn) {
        listeners.set(type, fn)
      },
      removeEventListener(type) {
        listeners.delete(type)
      },
    }
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const host = makeMockHost({
        'e1:main': { title: 'Main', deletedAt: null },
        'e1:side-1': { title: 'Side 1', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: { el: { parentElement: null, remove() {} }, flushSave: async () => {}, clearWatch() {} },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      rightPanelStore.getState().openFile(mainRef, 'site/main-only.html')
      const sidePane = Object.assign(new FakeElement(), {
        getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      })
      const clickedEl = Object.assign(new FakeElement(), {
        closest: (sel) => (sel === '[data-side-chat-pane]' ? sidePane : null),
      })
      listeners.get('click')?.({ target: clickedEl })
      rightPanelStore.getState().openFile(sideRef, 'site/side-only.html')

      overlay.sync()
      assert.equal(overlay.getQuoteTarget().isSideChat, true)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      rightPanelStore.getState().activateSurface(mainRef, 'file:site/main-only.html')
      overlay.sync()
      assert.equal(overlay.getQuoteTarget().isSideChat, false)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.window = origWin
      globalThis.Element = origElem
    }
  })

  it('cross-worktree side chats resolve workspace root independently of quote destination', () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = () => 1
    const fakeContainer = {
      children: [],
      classList: { add() {}, remove() {} },
      append() {},
      querySelector: () => null,
    }
    const fakePanel = {
      closest: () => null,
      querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null),
    }
    globalThis.document = {
      querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [fakePanel] : []),
    }
    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side worktree', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const openedInEditor = []
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()

      overlay.openInRightPanel('site/index.html', { targetThreadRef: sideRef })
      const lastOpen = rightPanelStore.openedCalls.at(-1)
      assert.equal(lastOpen.relativePath, '/worktrees/side/site/index.html')
      overlay.sync()
      assert.deepEqual(openedInEditor.at(-1), { root: '/worktrees/side', absPath: '/worktrees/side/site/index.html' })

      rightPanelStore.getState().openFile(sideRef, 'site/from-link.html')
      overlay.sync()
      assert.deepEqual(openedInEditor.at(-1), { root: '/worktrees/side', absPath: '/worktrees/side/site/from-link.html' })
      const openCountBeforeSwitch = openedInEditor.length

      assert.equal(overlay.setQuoteTarget(mainRef), true)
      overlay.sync()
      assert.equal(openedInEditor.length, openCountBeforeSwitch)
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:main')

      const sideCtx = resolveThreadContext(host, { rightPanelStore }, {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        projectId: 'p1',
        fallbackCwd: '/repo',
      })
      assert.equal(sideCtx.cwd, '/worktrees/side')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('stageQuote routes insert, send, and remove strictly to side chat without ever leaking to or submitting main thread', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    let mainSubmitCount = 0
    let sideSubmitCount = 0
    let sidePaneMounted = false

    const mainForm = {
      isConnected: true,
      requestSubmit: () => {
        mainSubmitCount += 1
      },
    }
    const mainComposerHost = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? mainForm : null),
      closest: () => null,
    }
    const sideForm = {
      isConnected: true,
      requestSubmit: () => {
        sideSubmitCount += 1
      },
    }
    const sideEditor = { isConnected: true }
    const sideComposerHost = {
      isConnected: true,
      querySelector: (sel) => {
        if (sel.includes('form')) return sideForm
        if (sel.includes('composer-editor')) return sideEditor
        return null
      },
      closest: () => null,
    }
    const sidePaneEl = {
      getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      querySelector: (sel) => {
        if (sel.includes('composer-host')) return sideComposerHost
        if (sel.includes('form')) return sideForm
        return null
      },
      contains: () => true,
    }

    globalThis.document = {
      querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' && sidePaneMounted ? [sidePaneEl] : []),
    }

    try {
      const draftStore = makeMultiThreadDraftStore({
        'e1:main': { prompt: 'Unrelated main draft', reviewComments: [] },
        'e1:side-1': { prompt: '', reviewComments: [] },
      })
      const rightPanelStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        initialSurfaces: [
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
          { id: 'file:site/index.html', kind: 'file', relativePath: 'site/index.html' },
        ],
      })
      const origActivate = rightPanelStore.getState().activateSurface
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              sidePaneMounted = true
            }, 5)
          }
        },
      })

      const sideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        parentRef: mainRef,
        parentThreadKey: 'e1:main',
        sideSurfaceId: 'thread:side-1',
        title: 'Landing page tweak',
      }
      const located = []
      const bridge = createComposerBridge(
        { dom: { composer: () => mainComposerHost } },
        {
          getT3: () => ({ draftStore, rightPanelStore }),
          getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef }),
          getQuoteTarget: () => sideTarget,
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )

      const rInsert = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<h1>Hero</h1>',
        prompt: 'Make larger',
        lines: '12-14',
        mode: 'insert',
      })
      assert.equal(rInsert.mode, 'insert')
      assert.equal(rInsert.isSideChat, true)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, 'Unrelated main draft')
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 1)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments[0].fenceLanguage, 'html')

      bridge.locateChip(draftStore.getState().getComposerDraft(sideRef).reviewComments[0], sideRef)
      assert.deepEqual(located[0].targetThreadRef, sideRef)
      bridge.removeChip(rInsert.id, sideRef)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 0)
      draftStore.getState().setPrompt(sideRef, '')

      const rSend = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<p>Lead</p>',
        prompt: 'Polish copy',
        lines: '16',
        mode: 'send',
      })
      assert.equal(rSend.mode, 'send')
      assert.equal(rSend.isSideChat, true)
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 0)

      draftStore.getState().setPrompt(sideRef, 'Existing side draft')
      const rExisting = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<p>Sub</p>',
        prompt: 'Check',
        lines: '18',
        mode: 'send',
      })
      assert.equal(rExisting.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      sidePaneMounted = false
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      rightPanelStore.setState({ activateSurface: () => {} })
      const rNoForm = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<p>Foot</p>',
        prompt: 'Send now',
        lines: '20',
        mode: 'send',
      })
      assert.equal(rNoForm.mode, 'staged-no-form')
      assert.equal(rNoForm.isSideChat, true)
      assert.equal(mainSubmitCount, 0)
      assert.equal(sideSubmitCount, 1)

      // 5. Draft edited during side-composer mount wait -> refuses auto-submit (staged-existing-draft)
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      sidePaneMounted = false
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              draftStore.getState().setPrompt(sideRef, `${cur.prompt} EXTRA USER TEXT`)
              sidePaneMounted = true
            }, 5)
          }
        },
      })
      const rMutated = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<p>Fifth</p>',
        prompt: 'Rewrite',
        lines: '22',
        mode: 'send',
      })
      assert.equal(rMutated.ok, true)
      assert.equal(rMutated.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      // 6. Staged quote removed during mount wait -> reports removed-before-send (distinct from staged-no-form)
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [] })
      sidePaneMounted = false
      rightPanelStore.setState({
        activateSurface(panelRef, surfaceId) {
          origActivate(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              for (const c of [...cur.reviewComments]) {
                draftStore.getState().removeReviewComment(sideRef, c.id)
              }
              sidePaneMounted = true
            }, 5)
          }
        },
      })
      const rRemoved = await bridge.stageQuote({
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        text: '<p>Sixth</p>',
        prompt: 'Rewrite',
        lines: '24',
        mode: 'send',
      })
      assert.equal(rRemoved.ok, false)
      assert.equal(rRemoved.mode, 'removed-before-send')
      assert.equal(sideSubmitCount, 1)
      assert.equal(mainSubmitCount, 0)

      // 7. Cross-worktree quote to main embeds absolute path so reload + locate finds side worktree copy
      const rCross = await bridge.stageQuote({
        absPath: '/worktrees/side/site/index.html',
        rel: 'site/index.html',
        text: '<h1>Cross</h1>',
        prompt: 'Inspect',
        lines: '26',
        mode: 'insert',
        targetThread: { threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, cwd: '/repo', isSideChat: false, canStage: true },
      })
      assert.equal(rCross.ok, true)
      const mainChip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === rCross.id)
      assert.equal(mainChip.filePath, '/worktrees/side/site/index.html')
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('wiring boundaries: side-chat chip bar remove/locate, ⌥-click, and /html slash commands stay scoped to side chat', () => {
    const origWin = globalThis.window
    const origDoc = globalThis.document
    const origElem = globalThis.Element
    const origRaf = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    class FakeElement {
      constructor(tag = 'div') {
        this.nodeType = 1
        this.tagName = tag.toUpperCase()
        this.children = []
        this.parentElement = null
        this.attrs = new Map()
        this.listeners = new Map()
        this.className = ''
        this.textContent = ''
        this.title = ''
        this.type = ''
        this.onclick = null
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)) }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null }
      hasAttribute(k) { return this.attrs.has(k) }
      addEventListener(t, fn) {
        if (!this.listeners.has(t)) this.listeners.set(t, [])
        this.listeners.get(t).push(fn)
      }
      dispatch(t, ev = {}) {
        for (const fn of this.listeners.get(t) || []) fn(ev)
        if (t === 'click' && typeof this.onclick === 'function') this.onclick(ev)
      }
      get previousElementSibling() {
        if (!this.parentElement) return null
        const i = this.parentElement.children.indexOf(this)
        return i > 0 ? this.parentElement.children[i - 1] ?? null : null
      }
      get nextElementSibling() {
        if (!this.parentElement) return null
        const i = this.parentElement.children.indexOf(this)
        return i >= 0 ? this.parentElement.children[i + 1] ?? null : null
      }
      append(...nodes) {
        for (const n of nodes) {
          if (n.parentElement) n.remove()
          n.parentElement = this
          this.children.push(n)
        }
      }
      insertBefore(node, ref) {
        if (node.parentElement) node.remove()
        node.parentElement = this
        const idx = this.children.indexOf(ref)
        if (idx >= 0) this.children.splice(idx, 0, node)
        else this.children.push(node)
      }
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentElement = null
        this.children = []
        this.append(...nodes)
      }
      remove() {
        if (!this.parentElement) return
        const idx = this.parentElement.children.indexOf(this)
        if (idx >= 0) this.parentElement.children.splice(idx, 1)
        this.parentElement = null
      }
      matches(sel) {
        if (sel === '[data-side-chat-pane]') return this.hasAttribute('data-side-chat-pane')
        if (sel === '[data-slot="composer-host"]') return this.getAttribute('data-slot') === 'composer-host'
        if (sel === '[data-testid="composer-editor"]') return this.getAttribute('data-testid') === 'composer-editor'
        if (sel === 'form[data-chat-composer-form="true"]') return this.tagName === 'FORM' && this.getAttribute('data-chat-composer-form') === 'true'
        if (sel === '[data-node-view-wrapper]') return this.hasAttribute('data-node-view-wrapper')
        if (sel.includes('[data-context-chip]')) {
          return (
            this.hasAttribute('data-node-view-wrapper') ||
            this.hasAttribute('data-composer-context-reference') ||
            this.hasAttribute('data-context-chip') ||
            this.tagName === 'BUTTON'
          )
        }
        return false
      }
      contains(node) {
        let cur = node
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      }
      closest(sel) {
        let cur = this
        while (cur) {
          if (cur.matches(sel)) return cur
          cur = cur.parentElement
        }
        return null
      }
      querySelector(sel) {
        for (const c of this.children) {
          if (c.matches(sel)) return c
          const deep = c.querySelector(sel)
          if (deep) return deep
        }
        return null
      }
      findAll(pred, out = []) {
        for (const c of this.children) {
          if (pred(c)) out.push(c)
          c.findAll(pred, out)
        }
        return out
      }
    }

    const winListeners = new Map()
    globalThis.Element = FakeElement
    globalThis.window = {
      addEventListener(t, fn) {
        if (!winListeners.has(t)) winListeners.set(t, new Set())
        winListeners.get(t).add(fn)
      },
      removeEventListener(t, fn) {
        winListeners.get(t)?.delete(fn)
      },
    }

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    const sidePane = new FakeElement('div')
    sidePane.setAttribute('data-side-chat-pane', 'side-1')
    const sideHostWrap = new FakeElement('div')
    const sideComposerHost = new FakeElement('div')
    sideComposerHost.setAttribute('data-slot', 'composer-host')
    const sideEditor = new FakeElement('div')
    sideEditor.setAttribute('data-testid', 'composer-editor')
    const sideChipNode = new FakeElement('span')
    sideChipNode.setAttribute('data-context-chip', 'true')
    sideEditor.append(sideChipNode)
    sideEditor.editor = {
      commands: { clearContent() {} },
      view: {
        posAtDOM: () => 1,
        state: {
          doc: {
            nodeAt: () => ({ attrs: { contextId: 'review-comment_righthtml-sidechip1' } }),
            resolve: () => ({ nodeBefore: null, nodeAfter: null }),
          },
        },
      },
    }
    sideComposerHost.append(sideEditor)
    sideHostWrap.append(sideComposerHost)
    sidePane.append(sideHostWrap)

    globalThis.document = {
      createElement: (tag) => new FakeElement(tag),
      querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' ? [sidePane] : []),
    }

    try {
      const draftStore = makeMultiThreadDraftStore({
        'e1:main': { prompt: 'Keep main draft', reviewComments: [{ id: 'righthtml-main1', filePath: 'index.html', rangeLabel: 'L1', diff: '<h1>M</h1>' }] },
        'e1:side-1': {
          prompt: '/html site/side.html',
          reviewComments: [{ id: 'righthtml-sidechip1', filePath: 'site/side.html', rangeLabel: 'L5', startIndex: 4, endIndex: 4, diff: '<h2>Side</h2>' }],
        },
      })
      const located = []
      const slashCmds = []
      const mainThread = { threadKey: 'e1:main', environmentId: 'e1', threadId: 'main', ref: mainRef, draftTarget: mainRef }
      const bridge = createComposerBridge(
        { dom: { composer: () => null } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => mainThread,
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )

      const chipBar = bridge.createChipBarController({ isEnabled: () => true })
      chipBar.start()
      const sideBar = sideHostWrap.children.find((c) => c.hasAttribute('data-righthtml-chip-bar'))
      assert.ok(sideBar, 'chip bar should mount before side-chat composer-host')
      const pills = sideBar.findAll((el) => el.className.includes('rht-chip-pill'))
      assert.equal(pills.length, 1)
      pills[0].dispatch('pointerenter')
      const cardBtns = sideBar.findAll((el) => el.className.includes('rht-chip-btn'))
      assert.equal(cardBtns.length, 2)
      cardBtns[1].dispatch('click')
      assert.equal(located.length, 1)
      assert.deepEqual(located[0].targetThreadRef, sideRef)
      assert.equal(located[0].rel, 'site/side.html')

      const offClick = bridge.attachChipClickListener()
      let plainPrevented = false
      for (const fn of winListeners.get('click') || []) {
        fn({
          button: 0,
          altKey: false,
          target: sideChipNode,
          preventDefault() { plainPrevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(plainPrevented, false)
      assert.equal(located.length, 2)
      assert.deepEqual(located[1].targetThreadRef, sideRef)

      let prevented = false
      for (const fn of winListeners.get('click') || []) {
        fn({
          button: 0,
          altKey: true,
          target: sideChipNode,
          preventDefault() { prevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(prevented, true)
      assert.equal(located.length, 3)
      assert.deepEqual(located[2].targetThreadRef, sideRef)
      offClick()

      cardBtns[0].dispatch('click')
      assert.equal(draftStore.getState().getComposerDraft(sideRef).reviewComments.length, 0)
      assert.equal(draftStore.getState().getComposerDraft(mainRef).reviewComments.length, 1)
      chipBar.dispose()

      draftStore.getState().setPrompt(sideRef, '/html site/side.html')
      const offSlash = attachSlashCommands(
        { dom: { composer: () => null } },
        {
          isEnabled: () => true,
          getT3: () => ({ draftStore }),
          getThread: () => mainThread,
          onCommand: (cmd, ctx) => slashCmds.push({ cmd, ctx }),
        },
      )
      let slashPrevented = false
      for (const fn of winListeners.get('keydown') || []) {
        fn({
          key: 'Enter',
          shiftKey: false,
          altKey: false,
          metaKey: false,
          ctrlKey: false,
          isComposing: false,
          keyCode: 13,
          target: sideEditor,
          preventDefault() { slashPrevented = true },
          stopImmediatePropagation() {},
        })
      }
      assert.equal(slashPrevented, true)
      assert.equal(slashCmds.length, 1)
      assert.deepEqual(slashCmds[0].cmd, { kind: 'open', path: 'site/side.html', create: false })
      assert.deepEqual(slashCmds[0].ctx.targetThreadRef, sideRef)
      assert.equal(draftStore.getState().getComposerDraft(sideRef).prompt, '')
      assert.equal(draftStore.getState().getComposerDraft(mainRef).prompt, 'Keep main draft')
      offSlash()
    } finally {
      globalThis.window = origWin
      globalThis.document = origDoc
      globalThis.Element = origElem
      globalThis.requestAnimationFrame = origRaf
    }
  })

  it('discoverT3Internals excludes worker assets and refreshes candidates when slot mount joins an incomplete in-flight scan', async () => {
    const origPerf = globalThis.performance
    const origLoc = globalThis.location
    resetDiscoveryCache()

    assert.equal(isRendererModuleCandidate('/assets/binaryPreview.worker-C4xcNrsd.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/worker-CQO5F3xf.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/docxWorker-JFQixB6U.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/ElectronManagedAuthShell-Be2geGEz.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/lazy-CZgRs7VP.js'), false)
    assert.equal(isRendererModuleCandidate('/assets/diffRendering-DymrpUg7.js'), true)
    assert.equal(isRendererModuleCandidate('/assets/collapsible-DDFZ63O2.js'), true)

    const fakeDraftStore = {
      getState: () => ({
        addReviewComment() {},
        removeReviewComment() {},
        setPrompt() {},
        getComposerDraft() {},
      }),
      subscribe: () => () => {},
    }
    const fakeRightPanelStore = {
      getState: () => ({ openFile() {}, openBrowser() {}, byThreadKey: {} }),
      subscribe: () => () => {},
    }
    const fakeProjects = { projectAtom() {}, projectsAtom: {} }

    const resources = [
      { name: 't3code://app/assets/renamedChunkA-111.js', initiatorType: 'script', decodedBodySize: 2_500_000 },
      { name: 't3code://app/assets/binaryPreview.worker-C4xcNrsd.js', initiatorType: 'script', decodedBodySize: 200_000 },
      { name: 't3code://app/assets/otherFetch-999.js', initiatorType: 'other', decodedBodySize: 900_000 },
    ]
    globalThis.location = { href: 't3code://app/', origin: 't3code://app' }
    globalThis.performance = {
      getEntriesByType: (type) => (type === 'resource' ? resources : []),
    }

    assert.deepEqual(
      collectAssetUrls('').filter(isRendererModuleCandidate),
      ['/assets/renamedChunkA-111.js'],
    )

    const imported = []
    let releaseFirstChunk
    const firstChunkGate = new Promise((r) => { releaseFirstChunk = r })
    const importModule = async (url) => {
      imported.push(url)
      if (url === '/assets/renamedChunkA-111.js') {
        await firstChunkGate
        return { draftExport: fakeDraftStore }
      }
      if (url === '/assets/renamedChunkB-222.js') {
        return { rp: fakeRightPanelStore, proj: fakeProjects }
      }
      throw new Error('404')
    }

    try {
      const p1 = discoverT3Internals({ importModule, useCache: true })
      resources.push({ name: 't3code://app/assets/renamedChunkB-222.js', initiatorType: 'script', decodedBodySize: 1_200_000 })
      const p2 = discoverT3Internals({ importModule, useCache: true })
      assert.equal(p2, p1, 'concurrent callers share the in-flight discovery promise')
      releaseFirstChunk()

      const res = await p2
      assert.equal(res.draftStore, fakeDraftStore)
      assert.equal(res.rightPanelStore, fakeRightPanelStore)
      assert.equal(res.projectsAtoms, fakeProjects)
      assert.equal(res.diagnostics.hasDraftStore, true)
      assert.equal(res.diagnostics.hasRightPanelStore, true)
      assert.equal(res.diagnostics.hasProjectsAtoms, true)
      assert.equal(imported.some((u) => u.includes('worker') || u.includes('otherFetch')), false)
    } finally {
      resetDiscoveryCache()
      globalThis.performance = origPerf
      globalThis.location = origLoc
    }
  })

  it('Round 2 regressions: real HTML quote popover Add/Send to side chat and post-save target deletion revalidation', async () => {
    const origWin = globalThis.window
    const origDoc = globalThis.document
    const origElem = globalThis.Element
    const origHtmlElem = globalThis.HTMLElement
    const origMo = globalThis.MutationObserver

    class FakeClassList {
      constructor(el) { this.el = el; this.set = new Set() }
      sync() { this.el._className = [...this.set].join(' ') }
      add(...cs) { for (const c of cs) if (c) this.set.add(c); this.sync() }
      remove(...cs) { for (const c of cs) this.set.delete(c); this.sync() }
      toggle(c, force) {
        const on = force === undefined ? !this.set.has(c) : !!force
        if (on) this.set.add(c)
        else this.set.delete(c)
        this.sync()
        return on
      }
      contains(c) { return this.set.has(c) }
    }
    class FakeNode {
      constructor(tag = 'div') {
        this.nodeType = 1
        this.tagName = tag.toUpperCase()
        this.children = []
        this.parentElement = null
        this.attrs = new Map()
        this.listeners = new Map()
        this.dataset = {}
        this.style = { setProperty() {}, removeProperty() {} }
        this.classList = new FakeClassList(this)
        this._className = ''
        this.textContent = ''
        this.value = ''
        this.hidden = false
        this.disabled = false
        this.title = ''
        this.type = ''
        this.onclick = null
        this.offsetWidth = 200
        this.offsetHeight = 120
        this.scrollHeight = 40
        this.clientWidth = 500
        this.clientHeight = 600
      }
      get className() { return this._className }
      set className(v) {
        this.classList.set = new Set(String(v || '').split(/\s+/).filter(Boolean))
        this.classList.sync()
      }
      get isConnected() {
        let cur = this
        while (cur) {
          if (cur === docRoot) return true
          cur = cur.parentElement
        }
        return false
      }
      setAttribute(k, v) { this.attrs.set(k, String(v)) }
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null }
      removeAttribute(k) { this.attrs.delete(k) }
      addEventListener(t, fn) {
        if (!this.listeners.has(t)) this.listeners.set(t, [])
        this.listeners.get(t).push(fn)
      }
      removeEventListener(t, fn) {
        const list = this.listeners.get(t)
        if (list) this.listeners.set(t, list.filter((x) => x !== fn))
      }
      append(...nodes) {
        for (const n of nodes) {
          if (n == null || n === false) continue
          if (typeof n === 'string' || typeof n === 'number') {
            this.textContent += String(n)
            continue
          }
          if (n.parentElement) n.remove()
          n.parentElement = this
          this.children.push(n)
        }
      }
      replaceChildren(...nodes) {
        for (const c of this.children) c.parentElement = null
        this.children = []
        this.append(...nodes)
      }
      remove() {
        if (!this.parentElement) return
        const idx = this.parentElement.children.indexOf(this)
        if (idx >= 0) this.parentElement.children.splice(idx, 1)
        this.parentElement = null
      }
      contains(target) {
        let cur = target
        while (cur) {
          if (cur === this) return true
          cur = cur.parentElement
        }
        return false
      }
      focus() {}
      click() {
        for (const fn of this.listeners.get('click') || []) fn({ target: this, preventDefault() {}, stopPropagation() {} })
        if (typeof this.onclick === 'function') this.onclick({ target: this, preventDefault() {}, stopPropagation() {} })
      }
      getBoundingClientRect() { return { left: 20, top: 20, right: 420, bottom: 520, width: 400, height: 500 } }
      querySelector(sel) {
        return this.findAll((el) => el.matches(sel))[0] ?? null
      }
      querySelectorAll(sel) {
        return this.findAll((el) => el.matches(sel))
      }
      matches(sel) {
        if (sel.startsWith('.')) return this.classList.contains(sel.slice(1))
        return this.tagName.toLowerCase() === sel.toLowerCase()
      }
      findAll(pred, out = []) {
        for (const c of this.children) {
          if (pred(c)) out.push(c)
          c.findAll(pred, out)
        }
        return out
      }
    }

    const docRoot = new FakeNode('html')
    globalThis.Element = FakeNode
    globalThis.HTMLElement = FakeNode
    globalThis.MutationObserver = undefined
    globalThis.window = { addEventListener() {}, removeEventListener() {} }
    globalThis.document = {
      documentElement: docRoot,
      body: docRoot,
      activeElement: null,
      createElement: (tag) => new FakeNode(tag),
      createElementNS: (_ns, tag) => new FakeNode(tag),
      createTextNode: (txt) => String(txt),
      addEventListener() {},
      removeEventListener() {},
    }

    try {
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      const mainTarget = { threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, isSideChat: false, canStage: true, title: 'Main' }
      let sideAlive = true
      const liveSideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        canStage: true,
        unavailableReason: null,
        title: 'Landing tweak',
      }
      const deletedSideTarget = {
        ...liveSideTarget,
        canStage: false,
        unavailableReason: 'deleted',
        draftTarget: null,
      }

      const stageCalls = []
      let releaseWrite = null
      const panel = createEditorPanel({
        host: { openSettings() {} },
        transport: {
          onEvent: () => () => {},
          setWatchedPaths() {},
          releasePreview() {},
          writeFile: () =>
            new Promise((resolve) => {
              releaseWrite = () => resolve({ ok: true, hash: 'h2', mtimeMs: 2 })
            }),
        },
        composer: {
          stageQuote: async (args) => {
            stageCalls.push(args)
            return { ok: true, mode: args.mode, id: 'righthtml-1', isSideChat: !!args.targetThread?.isSideChat }
          },
        },
        getPrefs: () => ({ theme: 'light', scheme: 't3' }),
        getQuoteTarget: () => (sideAlive ? liveSideTarget : deletedSideTarget),
        getAvailableTargets: () => (sideAlive ? [mainTarget, liveSideTarget] : [mainTarget]),
        setQuoteTarget: () => true,
        t: (k) => k,
      })
      docRoot.append(panel.el)

      const htmlDoc = '<h1>Hero</h1>\n<p>Lead copy</p>\n'
      panel.state.root = '/repo'
      panel.state.path = '/repo/index.html'
      panel.state.rel = 'index.html'
      panel.state.name = 'index.html'
      panel.state.text = htmlDoc
      panel.state.savedText = htmlDoc
      panel.state.baseHash = 'h1'

      // 1. Real Add & Send buttons on side-chat target succeed without throwing ReferenceError
      panel.openQuoteWith({ kind: 'source', text: '<h1>Hero</h1>', range: { start: 0, end: 13 }, inShell: true })
      const qp1 = panel.el.querySelector('.rht-qp')
      assert.ok(qp1)
      const addBtn1 = qp1.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('primary'))[0]
      addBtn1.click()
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(stageCalls.length, 1)
      assert.equal(stageCalls[0].mode, 'insert')
      assert.equal(stageCalls[0].targetThread.threadKey, 'e1:side-1')

      panel.openQuoteWith({ kind: 'source', text: '<h1>Hero</h1>', range: { start: 0, end: 13 }, inShell: true })
      const qp2 = panel.el.querySelector('.rht-qp')
      const input2 = qp2.querySelector('textarea')
      input2.value = 'Make punchier'
      const sendBtn2 = qp2.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtn2.click()
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(stageCalls.length, 2)
      assert.equal(stageCalls[1].mode, 'send')
      assert.equal(stageCalls[1].targetThread.threadKey, 'e1:side-1')

      // 1b. Clicking destination pill while dirty-file Save is in flight MUST NOT redirect Send to Main!
      panel.state.text = '<h1>Hero v1</h1>\n<p>Lead copy</p>\n'
      panel.openQuoteWith({ kind: 'source', text: '<h1>Hero v1</h1>', range: { start: 0, end: 16 }, inShell: true })
      const qpLock = panel.el.querySelector('.rht-qp')
      const inputLock = qpLock.querySelector('textarea')
      inputLock.value = 'Keep side target'
      const targetPillLock = qpLock.querySelector('.rht-qp-target')
      const sendBtnLock = qpLock.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtnLock.click()
      await new Promise((r) => setTimeout(r, 5))
      assert.equal(targetPillLock.disabled, true, 'target button should lock during in-flight save')
      targetPillLock.click()
      releaseWrite()
      releaseWrite = null
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(stageCalls.length, 3)
      assert.equal(stageCalls[2].targetThread.threadKey, 'e1:side-1', 'in-flight Send must stay on Side Chat')
      assert.equal(stageCalls[2].sourceRoot, '/repo')

      // 2. Side chat deleted WHILE dirty-file Save is in flight -> post-save revalidation blocks staging!
      panel.state.text = '<h1>Hero Edited</h1>\n<p>Lead copy</p>\n'
      panel.openQuoteWith({ kind: 'source', text: '<h1>Hero Edited</h1>', range: { start: 0, end: 20 }, inShell: true })
      const qp3 = panel.el.querySelector('.rht-qp')
      const input3 = qp3.querySelector('textarea')
      input3.value = 'Review this'
      const sendBtn3 = qp3.findAll((n) => n.tagName === 'BUTTON' && n.classList.contains('ghost') && n.textContent.includes('quote.send'))[0]
      sendBtn3.click()
      await new Promise((r) => setTimeout(r, 5))
      assert.equal(typeof releaseWrite, 'function', 'dirty HTML file should pause in writeFile')
      sideAlive = false
      releaseWrite()
      await new Promise((r) => setTimeout(r, 15))
      assert.equal(stageCalls.length, 3, 'must NOT call stageQuote after side chat was deleted during Save')
      const errEl3 = qp3.querySelector('.rht-qp-error')
      assert.equal(errEl3.hidden, false)
      assert.equal(errEl3.textContent, 't3.targetUnavailableDeleted')
      const targetPill3 = qp3.querySelector('.rht-qp-target')
      assert.equal(targetPill3.classList.contains('warn'), true)

      panel.dispose()
    } finally {
      globalThis.window = origWin
      globalThis.document = origDoc
      globalThis.Element = origElem
      globalThis.HTMLElement = origHtmlElem
      globalThis.MutationObserver = origMo
    }
  })

  it('Round 2 regressions: main-chat switch during wait, replyTo mutation, pre-existing tab root lock, and 101+ open tab retention', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    try {
      const mainA = { environmentId: 'e1', threadId: 'main-a' }
      const mainB = { environmentId: 'e1', threadId: 'main-b' }
      let activeMain = { threadKey: 'e1:main-a', ref: mainA, draftTarget: mainA }
      let submitA = 0
      let submitB = 0
      const formA = { isConnected: true, requestSubmit: () => { submitA += 1 } }
      const formB = { isConnected: true, requestSubmit: () => { submitB += 1 } }
      const hostA = { isConnected: true, querySelector: () => formA, closest: () => null }
      const hostB = { isConnected: true, querySelector: () => formB, closest: () => null }
      let currentHost = hostA
      const draftStore = makeMultiThreadDraftStore({
        'e1:main-a': { prompt: '', reviewComments: [] },
        'e1:main-b': { prompt: 'Unrelated draft in chat B', reviewComments: [] },
      })
      const bridgeMain = createComposerBridge(
        { dom: { composer: () => currentHost } },
        {
          getT3: () => ({ draftStore }),
          getThread: () => activeMain,
          t: (k) => k,
        },
      )
      const pMainSwitch = bridgeMain.stageQuote({
        absPath: '/repo/index.html',
        rel: 'index.html',
        text: '<h1>A</h1>',
        prompt: 'Fix',
        lines: '1',
        mode: 'send',
      })
      activeMain = { threadKey: 'e1:main-b', ref: mainB, draftTarget: mainB }
      formA.isConnected = false
      currentHost = hostB
      const rMainSwitch = await pMainSwitch
      assert.equal(rMainSwitch.mode, 'staged-no-form')
      assert.equal(submitA, 0)
      assert.equal(submitB, 0)

      const sideRef = { environmentId: 'e1', threadId: 'side-1' }
      let sideSubmitCount = 0
      let sideMounted = false
      const sideForm = { isConnected: true, requestSubmit: () => { sideSubmitCount += 1 } }
      const sideEditor = { isConnected: true }
      const sideHost = {
        isConnected: true,
        querySelector: (sel) => (sel.includes('form') ? sideForm : sel.includes('composer-editor') ? sideEditor : null),
        closest: () => null,
      }
      const sidePane = {
        getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
        querySelector: (sel) => (sel.includes('composer-host') ? sideHost : sideForm),
        contains: () => true,
      }
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '[data-side-chat-pane]' && sideMounted ? [sidePane] : []),
      }
      const rpStore = makeMockRightPanelStore({
        mainKey: 'e1:main-a',
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const origAct = rpStore.getState().activateSurface
      rpStore.setState({
        activateSurface(panelRef, surfaceId) {
          origAct(panelRef, surfaceId)
          if (surfaceId === 'thread:side-1') {
            setTimeout(() => {
              const cur = draftStore.getState().getComposerDraft(sideRef)
              draftStore.drafts.set('e1:side-1', { ...cur, replyTo: { kind: 'reply', messageId: 'm-99' } })
              sideMounted = true
            }, 5)
          }
        },
      })
      draftStore.drafts.set('e1:side-1', { prompt: '', reviewComments: [], replyTo: null })
      const sideTarget = {
        threadKey: 'e1:side-1',
        environmentId: 'e1',
        threadId: 'side-1',
        ref: sideRef,
        draftTarget: sideRef,
        isSideChat: true,
        parentRef: mainA,
        parentThreadKey: 'e1:main-a',
        sideSurfaceId: 'thread:side-1',
      }
      const bridgeSide = createComposerBridge(
        { dom: { composer: () => hostA } },
        {
          getT3: () => ({ draftStore, rightPanelStore: rpStore }),
          getThread: () => ({ threadKey: 'e1:main-a', ref: mainA, draftTarget: mainA }),
          getQuoteTarget: () => sideTarget,
          t: (k) => k,
        },
      )
      const rReplyDuringWait = await bridgeSide.stageQuote({
        absPath: '/repo/index.html',
        rel: 'index.html',
        text: '<p>Side</p>',
        prompt: 'Polish',
        lines: '2',
        mode: 'send',
      })
      assert.equal(rReplyDuringWait.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 0)

      const rExistingReply = await bridgeSide.stageQuote({
        absPath: '/repo/index.html',
        rel: 'index.html',
        text: '<p>Side 2</p>',
        prompt: 'Polish 2',
        lines: '3',
        mode: 'send',
      })
      assert.equal(rExistingReply.mode, 'staged-existing-draft')
      assert.equal(sideSubmitCount, 0)

      const fakeContainer = { children: [], classList: { add() {}, remove() {} }, append() {}, querySelector: () => null }
      const fakePanel = { closest: () => null, querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null) }
      globalThis.document = {
        querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [fakePanel] : []),
      }
      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side WT', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const mainRef = { environmentId: 'e1', threadId: 'main' }
      const preExistingStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        sideRedirects: { 'e1:side-1': 'e1:main' },
        initialSurfaces: [
          { id: 'file:index.html', kind: 'file', relativePath: 'index.html', revealRequestId: 1 },
          { id: 'thread:side-1', kind: 'thread', threadId: 'side-1' },
        ],
      })
      const openedInEditor = []
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore: preExistingStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()
      assert.deepEqual(openedInEditor, [{ root: '/repo', absPath: '/repo/index.html' }])
      assert.equal(overlay.setQuoteTarget(sideRef), true)
      overlay.sync()
      assert.equal(openedInEditor.length, 1, 'switching quote target on a pre-existing tab must NEVER reload from side worktree')
      assert.equal(overlay.getQuoteTarget().threadKey, 'e1:side-1')

      for (let i = 1; i <= 105; i += 1) {
        preExistingStore.getState().openFile(sideRef, `site/tab-${i}.html`)
      }
      preExistingStore.getState().closeSurface(mainRef, 'thread:side-1')
      preExistingStore.getState().activateSurface(mainRef, 'file:site/tab-1.html')
      overlay.sync()
      const oldestTarget = overlay.getQuoteTarget()
      assert.equal(oldestTarget.isSideChat, true)
      assert.equal(oldestTarget.threadKey, 'e1:side-1')
      assert.equal(oldestTarget.canStage, false)
      assert.equal(oldestTarget.unavailableReason, 'closed')

      overlay.dispose()
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })

  it('Round 3 regressions: stale side form blocked on close/delete/read-only during wait, and Locate preserves sourceRoot', async () => {
    const origRaf = globalThis.requestAnimationFrame
    const origDoc = globalThis.document
    globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0)

    const mainRef = { environmentId: 'e1', threadId: 'main' }
    const sideRef = { environmentId: 'e1', threadId: 'side-1' }
    let sideSubmitCount = 0
    const sideForm = { isConnected: true, requestSubmit: () => { sideSubmitCount += 1 } }
    const sideEditor = { isConnected: true }
    const sideHost = {
      isConnected: true,
      querySelector: (sel) => (sel.includes('form') ? sideForm : sel.includes('composer-editor') ? sideEditor : null),
      closest: () => null,
    }
    const sidePane = {
      getAttribute: (k) => (k === 'data-side-chat-pane' ? 'side-1' : null),
      querySelector: (sel) => (sel.includes('composer-host') ? sideHost : sideForm),
      contains: () => true,
    }
    const fakeContainer = { children: [], classList: { add() {}, remove() {} }, append() {}, querySelector: () => null }
    const fakePanel = { closest: () => null, querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? fakeContainer : null) }
    globalThis.document = {
      querySelectorAll: (sel) => {
        if (sel === '[data-side-chat-pane]') return [sidePane]
        if (sel === '[data-workspace-area="panel"]') return [fakePanel]
        return []
      },
    }

    try {
      for (const modeCase of ['closed', 'panel-deleted', 'deleted', 'read-only']) {
        const shells = {
          'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
          'e1:side-1': { title: 'Side 1', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        }
        const host = makeMockHost(shells)
        const draftStore = makeMultiThreadDraftStore({ 'e1:side-1': { prompt: '', reviewComments: [] } })
        const rpStore = makeMockRightPanelStore({
          mainKey: 'e1:main',
          initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
        })
        const sideTarget = {
          threadKey: 'e1:side-1',
          environmentId: 'e1',
          threadId: 'side-1',
          ref: sideRef,
          draftTarget: sideRef,
          isSideChat: true,
          canStage: true,
          parentRef: mainRef,
          parentThreadKey: 'e1:main',
          sideSurfaceId: 'thread:side-1',
          cwd: '/worktrees/side',
        }
        const bridge = createComposerBridge(
          { ...host, dom: { composer: () => null } },
          {
            getT3: () => ({ draftStore, rightPanelStore: rpStore }),
            getThread: () => ({ threadKey: 'e1:main', ref: mainRef, draftTarget: mainRef, cwd: '/repo' }),
            getQuoteTarget: () => sideTarget,
            t: (k) => k,
          },
        )
        const pending = bridge.stageQuote({
          absPath: '/worktrees/side/nested/page.html',
          rel: 'nested/page.html',
          sourceRoot: '/worktrees/side',
          text: '<h1>Hi</h1>',
          prompt: 'Send now',
          lines: '4',
          mode: 'send',
        })
        if (modeCase === 'closed') {
          rpStore.getState().closeSurface(mainRef, 'thread:side-1')
        } else if (modeCase === 'panel-deleted') {
          rpStore.setState({ byThreadKey: {} })
        } else if (modeCase === 'deleted') {
          shells['e1:side-1'] = { ...shells['e1:side-1'], deletedAt: '2026-12-09T00:00:00Z' }
        } else {
          shells['e1:side-1'] = { ...shells['e1:side-1'], lineage: { relationshipToParent: 'subagent' }, creationSource: 'provider' }
        }
        const res = await pending
        assert.equal(res.ok, false, `expected blocked send for ${modeCase}`)
        assert.equal(res.mode, 'target-unavailable')
        assert.equal(res.reason, modeCase === 'panel-deleted' ? 'closed' : modeCase)
        assert.equal(sideSubmitCount, 0, `stale side form must never submit when ${modeCase}`)
      }

      const host = makeMockHost({
        'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
        'e1:side-1': { title: 'Side WT', worktreePath: '/worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
      })
      const draftStore = makeMultiThreadDraftStore({ 'e1:main': { prompt: '', reviewComments: [] } })
      const rpStore = makeMockRightPanelStore({
        mainKey: 'e1:main',
        initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
      })
      const mainThread = {
        threadKey: 'e1:main',
        environmentId: 'e1',
        threadId: 'main',
        projectId: 'p1',
        ref: mainRef,
        draftTarget: mainRef,
        cwd: '/repo',
        isLocal: true,
        title: 'Main',
      }
      const openedInEditor = []
      const overlay = createOverlayManager({
        host,
        editorPanel: {
          el: { parentElement: null, remove() {} },
          state: { loading: false },
          openFile: async (root, absPath) => {
            openedInEditor.push({ root, absPath })
            return true
          },
          locate() {},
          flushSave: async () => {},
          clearWatch() {},
        },
        getT3: () => ({ rightPanelStore: rpStore }),
        getThread: () => mainThread,
        t: (k) => k,
      })
      overlay.start()
      const locatePayloads = []
      const bridge = createComposerBridge(
        { ...host, dom: { composer: () => null } },
        {
          getT3: () => ({ draftStore, rightPanelStore: rpStore }),
          getThread: () => mainThread,
          onLocate: (payload) => {
            locatePayloads.push(payload)
            overlay.openInRightPanel(payload.absPath, {
              text: payload.text,
              lines: payload.lines,
              selector: payload.selector,
              targetThreadRef: payload.targetThreadRef,
              sourceRoot: payload.sourceRoot || mainThread.cwd,
            })
          },
          t: (k) => k,
        },
      )
      const staged = await bridge.stageQuote({
        absPath: '/worktrees/side/nested/page.html',
        rel: 'nested/page.html',
        sourceRoot: '/worktrees/side',
        text: '<h1>Nested</h1>',
        prompt: 'Check',
        lines: '9',
        mode: 'insert',
        targetThread: { ...mainThread, isSideChat: false, canStage: true },
      })
      const chip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === staged.id)
      bridge.locateChip(chip, mainRef)
      overlay.sync()
      assert.equal(locatePayloads.length, 1)
      assert.equal(locatePayloads[0].sourceRoot, '/worktrees/side')
      assert.deepEqual(openedInEditor.at(-1), {
        root: '/worktrees/side',
        absPath: '/worktrees/side/nested/page.html',
      })

      // Round 4 regression: worktree nested INSIDE main checkout (/repo/.worktrees/side) NEVER duplicates .worktrees/side
      const stagedNested = await bridge.stageQuote({
        absPath: '/repo/.worktrees/side/nested/app.html',
        rel: 'nested/app.html',
        sourceRoot: '/repo/.worktrees/side',
        text: '<h1>Nested WT</h1>',
        prompt: 'Inspect nested WT',
        lines: '12',
        mode: 'insert',
        targetThread: { ...mainThread, isSideChat: false, canStage: true },
      })
      const nestedChip = draftStore.getState().getComposerDraft(mainRef).reviewComments.find((c) => c.id === stagedNested.id)
      assert.equal(nestedChip.filePath, '/repo/.worktrees/side/nested/app.html')
      bridge.locateChip(nestedChip, mainRef)
      overlay.sync()
      assert.equal(rpStore.openedCalls.at(-1).relativePath, '/repo/.worktrees/side/nested/app.html')
      assert.deepEqual(openedInEditor.at(-1), {
        root: '/repo/.worktrees/side',
        absPath: '/repo/.worktrees/side/nested/app.html',
      })
      overlay.dispose()

      // Round 5 regressions:
      // (a) native side-chat open of relative `.worktrees/side/nested/app.html` resolves against side worktree (NOT /repo)
      // (b) after closing side tab & reactivating overlay, persisted main-chat Locate preserves saved `/repo/.worktrees/side` root
      const origSS = globalThis.sessionStorage
      const ssStore = new Map()
      globalThis.sessionStorage = {
        getItem: (k) => (ssStore.has(k) ? ssStore.get(k) : null),
        setItem: (k, v) => ssStore.set(k, String(v)),
        removeItem: (k) => ssStore.delete(k),
      }
      try {
        const nestedHost = makeMockHost({
          'e1:main': { title: 'Main', worktreePath: '/repo', deletedAt: null },
          'e1:side-1': { title: 'Nested WT', worktreePath: '/repo/.worktrees/side', lineage: { sideChat: true, parentThreadId: 'main' }, deletedAt: null },
        })
        const nestedStore = makeMockRightPanelStore({
          mainKey: 'e1:main',
          sideRedirects: { 'e1:side-1': 'e1:main' },
          initialSurfaces: [{ id: 'thread:side-1', kind: 'thread', threadId: 'side-1' }],
        })
        const openedR5 = []
        const mkOverlay = () =>
          createOverlayManager({
            host: nestedHost,
            editorPanel: {
              el: { parentElement: null, remove() {} },
              state: { loading: false },
              openFile: async (root, absPath) => {
                openedR5.push({ root, absPath })
                return true
              },
              locate() {},
              flushSave: async () => {},
              clearWatch() {},
            },
            getT3: () => ({ rightPanelStore: nestedStore }),
            getThread: () => mainThread,
            t: (k) => k,
          })

        const ov1 = mkOverlay()
        ov1.start()
        nestedStore.getState().openFile(sideRef, '.worktrees/side/nested/app.html')
        ov1.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/.worktrees/side/nested/app.html',
        })

        nestedStore.getState().openFile(sideRef, 'nested/app.html')
        ov1.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/app.html',
        })
        nestedStore.getState().closeSurface(mainRef, 'thread:side-1')
        ov1.sync()
        ov1.dispose()

        const ov2 = mkOverlay()
        ov2.start()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/app.html',
        })
        ov2.openInRightPanel('/repo/.worktrees/side/nested/app.html', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo',
          sourceRootInferred: true,
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side',
          absPath: '/repo/.worktrees/side/nested/app.html',
        })

        // Round 6 regression: explicit recorded sourceRoot '/repo' MUST NOT be overridden by an unrelated deeper saved tab root
        ov2.openInRightPanel('/repo/.worktrees/side/deep/other.html', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo/.worktrees/side/deep',
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo/.worktrees/side/deep',
          absPath: '/repo/.worktrees/side/deep/other.html',
        })
        ov2.openInRightPanel('/repo/.worktrees/side/deep/from-main.html', {
          targetThreadRef: mainRef,
          sourceRoot: '/repo',
          sourceRootInferred: false,
        })
        ov2.sync()
        assert.deepEqual(openedR5.at(-1), {
          root: '/repo',
          absPath: '/repo/.worktrees/side/deep/from-main.html',
        })
        ov2.dispose()
      } finally {
        globalThis.sessionStorage = origSS
      }
    } finally {
      globalThis.requestAnimationFrame = origRaf
      globalThis.document = origDoc
    }
  })
})

describe('i18n: zh and en parity for t3code extension', () => {
  it('has matching zh/en keys and every t(...) call in t3code/src/web exists', async () => {
    const zhKeys = new Set(Object.keys(allStrings.zh))
    const enKeys = new Set(Object.keys(allStrings.en))
    assert.deepEqual([...zhKeys].filter((k) => !enKeys.has(k)), [], 'missing in en')
    assert.deepEqual([...enKeys].filter((k) => !zhKeys.has(k)), [], 'missing in zh')

    const used = new Set()
    for (const f of await fs.readdir(WEB_DIR)) {
      if (!f.endsWith('.js') || f === 'i18n.js') continue
      const text = await fs.readFile(path.join(WEB_DIR, f), 'utf8')
      for (const m of text.matchAll(/\bt\(\s*'([\w.]+)'/g)) used.add(m[1])
    }
    assert.ok(used.size > 30)
    assert.deepEqual([...used].filter((k) => !zhKeys.has(k)), [])

    const tEn = createTranslator(() => 'en')
    const tZh = createTranslator(() => 'zh')
    assert.ok(tEn('t3.settings.previewActive', { port: 1234 }).includes('1234'))
    assert.ok(tZh('t3.settings.previewActive', { port: 1234 }).includes('1234'))
  })
})

describe('overlay, composer & preview-runtime: locate flash priority, plain-click chip & blinking keyframes', () => {
  it('passes numeric revealLine and prioritizes pendingLocate (preserving selector & text) over revealChanged and iframe reattach', async () => {
    const origDoc = globalThis.document
    const origRaf = globalThis.requestAnimationFrame
    const origCancelRaf = globalThis.cancelAnimationFrame
    const rafQueue = []
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    globalThis.cancelAnimationFrame = () => {}

    const flushRaf = async () => {
      for (let i = 0; i < 6 && rafQueue.length; i++) {
        const batch = rafQueue.splice(0)
        for (const cb of batch) cb()
        await Promise.resolve()
      }
    }

    const fakeClassList = () => ({ add() {}, remove() {}, toggle() {} })
    const overlayEl = { parentElement: null, remove() { this.parentElement = null } }
    let container = {
      children: [],
      classList: fakeClassList(),
      append(node) {
        node.parentElement = container
        if (!this.children.includes(node)) this.children.push(node)
      },
    }
    const panel = {
      closest: () => null,
      querySelector: (sel) => (sel === '[data-right-panel-surface-content]' ? container : null),
    }
    globalThis.document = {
      body: {},
      querySelectorAll: (sel) => (sel === '[data-workspace-area="panel"]' ? [panel] : []),
    }

    const openFileCalls = []
    const surface = { id: 's1', kind: 'file', relativePath: 'site/index.html', revealRequestId: 1, revealLine: null }
    const rightPanelStore = {
      getState: () => ({
        byThreadKey: { 'e1:t1': { isOpen: true, activeSurfaceId: 's1', surfaces: [surface] } },
        openFile(ref, rel, lineArg) {
          openFileCalls.push({ ref, rel, lineArg })
          surface.revealLine = lineArg ?? null
          surface.revealRequestId += 1
        },
      }),
      subscribe: () => () => {},
    }

    const locateCalls = []
    let reattachCount = 0
    const editorPanel = {
      el: overlayEl,
      state: { loading: false },
      openFile: async () => true,
      flushSave: async () => {},
      clearWatch() {},
      onHostReattached() {
        reattachCount += 1
      },
      locate(text, lines, selector) {
        locateCalls.push({ text, lines, selector })
        return Promise.resolve(true)
      },
    }

    try {
      const overlay = createOverlayManager({
        editorPanel,
        getT3: () => ({ rightPanelStore }),
        getThread: () => ({
          ref: { environmentId: 'e1', threadId: 't1' },
          threadKey: 'e1:t1',
          cwd: '/repo',
          isLocal: true,
        }),
        t: (k) => k,
      })

      overlay.sync()
      await flushRaf()
      assert.equal(locateCalls.length, 0)

      // 1. Already-open file: openInRightPanel passes numeric line & sync preserves selector/text/lines
      overlay.openInRightPanel('/repo/site/index.html', {
        text: 'Hero headline',
        lines: '24-26',
        selector: 'main > h1.hero',
      })
      await flushRaf()

      assert.equal(openFileCalls.length, 1)
      assert.equal(openFileCalls[0].lineArg, 24)
      assert.deepEqual(locateCalls, [{ text: 'Hero headline', lines: '24-26', selector: 'main > h1.hero' }])

      // 2. React container replacement (!preserved) during locate must STILL run pendingLocate
      container = {
        children: [],
        classList: fakeClassList(),
        append(node) {
          node.parentElement = container
          if (!this.children.includes(node)) this.children.push(node)
        },
      }
      overlay.openInRightPanel('/repo/site/index.html', {
        text: 'Pricing tier',
        lines: '40',
        selector: '#pricing > p',
      })
      await flushRaf()
      assert.equal(reattachCount, 1)
      assert.equal(locateCalls.length, 2)
      assert.deepEqual(locateCalls[1], { text: 'Pricing tier', lines: '40', selector: '#pricing > p' })

      overlay.dispose()
    } finally {
      globalThis.document = origDoc
      globalThis.requestAnimationFrame = origRaf
      globalThis.cancelAnimationFrame = origCancelRaf
    }
  })

  it('locates on plain-click and Alt-click for RightHTML composer chips, ignoring plain text and RightMD chips', () => {
    const origWin = globalThis.window
    const origEl = globalThis.Element
    class MockEl {
      constructor({ attrs = {}, text = '', parent = null, editor = null } = {}) {
        this.attrs = attrs
        this.textContent = text
        this.parent = parent
        this.editor = editor
        this.children = []
        if (parent) parent.children.push(this)
      }
      getAttribute(k) {
        return this.attrs[k] ?? null
      }
      matches(sel) {
        return sel.split(',').some((part) => {
          const s = part.trim()
          if (s === 'button') return this.attrs.tag === 'button'
          const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(s)
          if (!m) return false
          return m[2] !== undefined ? this.attrs[m[1]] === m[2] : m[1] in this.attrs
        })
      }
      closest(sel) {
        let cur = this
        while (cur) {
          if (cur.matches(sel)) return cur
          cur = cur.parent
        }
        return null
      }
      contains(other) {
        let cur = other
        while (cur) {
          if (cur === this) return true
          cur = cur.parent
        }
        return false
      }
    }

    const listeners = []
    globalThis.Element = MockEl
    globalThis.window = {
      addEventListener: (type, fn) => listeners.push({ type, fn }),
      removeEventListener: (type, fn) => {
        const idx = listeners.findIndex((l) => l.type === type && l.fn === fn)
        if (idx >= 0) listeners.splice(idx, 1)
      },
    }

    try {
      const comment = {
        id: 'righthtml-abc',
        filePath: 'site/index.html',
        rangeLabel: 'L18',
        startIndex: 17,
        endIndex: 17,
        diff: 'Pricing headline',
      }
      const rmdComment = { id: 'rightmd-xyz', filePath: 'README.md', rangeLabel: 'L3', diff: 'Intro' }
      const store = {
        getState: () => ({
          getComposerDraft: () => ({ reviewComments: [comment, rmdComment] }),
        }),
      }
      const located = []
      const bridge = createComposerBridge(
        { t3: { atoms: { threadState: () => ({}) }, get: () => ({ value: { data: { value: { messages: [] } } } }) } },
        {
          getT3: () => ({ draftStore: store }),
          getThread: () => ({ ref: { environmentId: 'e1', threadId: 't1' }, draftTarget: 'e1:t1' }),
          onLocate: (x) => located.push(x),
          t: (k) => k,
        },
      )
      bridge.registry.set('righthtml-abc', {
        absPath: '/repo/site/index.html',
        rel: 'site/index.html',
        lines: '18',
        text: 'Pricing headline',
        selector: '#pricing > h2',
      })
      const detach = bridge.attachChipClickListener()

      const rhtNode = { attrs: { contextId: 'review-comment_righthtml-abc' }, nodeSize: 1 }
      const rmdNode = { attrs: { contextId: 'review-comment_rightmd-xyz' }, nodeSize: 1 }
      let rhtWrap
      let rmdWrap
      const view = {
        state: {
          doc: {
            nodeAt: (pos) => (pos === 2 ? rhtNode : pos === 5 ? rmdNode : null),
            resolve: (pos) => ({ nodeAfter: pos === 2 ? rhtNode : null, nodeBefore: null }),
          },
        },
        posAtDOM: (el) => (el === rhtWrap || rhtWrap.contains(el) ? 2 : el === rmdWrap || rmdWrap.contains(el) ? 5 : 0),
        nodeDOM: (pos) => (pos === 2 ? rhtWrap : pos === 5 ? rmdWrap : null),
      }
      const editorEl = new MockEl({ attrs: { 'data-testid': 'composer-editor' }, editor: { view } })
      const plainSpan = new MockEl({ attrs: { tag: 'span' }, text: 'plain text', parent: editorEl })
      rhtWrap = new MockEl({ attrs: { 'data-node-view-wrapper': '' }, parent: editorEl })
      const rhtBtn = new MockEl({ attrs: { tag: 'button' }, text: 'site/index.html L18', parent: rhtWrap })
      rmdWrap = new MockEl({ attrs: { 'data-node-view-wrapper': '' }, parent: editorEl })
      const rmdBtn = new MockEl({ attrs: { tag: 'button' }, text: 'README.md L3', parent: rmdWrap })

      const dispatchClick = (target, opts = {}) => {
        let prevented = false
        let stopped = false
        const ev = {
          button: 0,
          altKey: false,
          metaKey: false,
          ctrlKey: false,
          shiftKey: false,
          target,
          preventDefault: () => { prevented = true },
          stopImmediatePropagation: () => { stopped = true },
          ...opts,
        }
        for (const l of listeners) if (l.type === 'click') l.fn(ev)
        return { prevented, stopped }
      }

      const r1 = dispatchClick(rhtBtn)
      assert.equal(located.length, 1)
      assert.equal(located[0].rel, 'site/index.html')
      assert.equal(located[0].selector, '#pricing > h2')
      assert.equal(r1.prevented, false)

      const r2 = dispatchClick(rhtBtn, { altKey: true })
      assert.equal(located.length, 2)
      assert.equal(r2.prevented, true)
      assert.equal(r2.stopped, true)

      dispatchClick(plainSpan)
      assert.equal(located.length, 2)

      dispatchClick(rmdBtn)
      assert.equal(located.length, 2)

      detach()
    } finally {
      globalThis.window = origWin
      globalThis.Element = origEl
    }
  })

  it('embeds 3-pulse blinking flash keyframes and sub-text range highlighting in runtime.js and dist/server.mjs', async () => {
    const rt = await fs.readFile(path.resolve(WEB_DIR, '..', '..', '..', 'preview-runtime', 'runtime.js'), 'utf8')
    const srv = await fs.readFile(path.resolve(WEB_DIR, '..', '..', 'dist', 'server.mjs'), 'utf8')
    for (const src of [rt, srv]) {
      assert.ok(src.includes('@keyframes rh-flash'), 'missing @keyframes rh-flash')
      assert.ok(src.includes('.flash-text'), 'missing .flash-text sub-range highlight class')
      assert.ok(src.includes('findTextRange'), 'missing findTextRange helper')
      assert.ok(src.includes('prefers-reduced-motion'), 'missing prefers-reduced-motion fallback')
    }
  })
})
