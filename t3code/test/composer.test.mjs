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
import { computeChangedLineRange } from '../src/web/editor-panel.js'
import { allStrings, createTranslator } from '../src/web/i18n.js'
import { createOverlayManager, isEditableSurface } from '../src/web/overlay.js'
import { parseSlashCommand } from '../src/web/slash.js'
import { parseThreadKey, resolveFileAbs, toRelativePath } from '../src/web/thread.js'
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
