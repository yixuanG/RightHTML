// Milkdown/Crepe lifecycle, the highlight decoration used by quote + locate,
// and the lossless writeback (preserve.js) that keeps untouched blocks byte-exact.
import { Crepe } from '@milkdown/crepe'
import { setCodeMirrorTheme } from '@milkdown/crepe/feature/code-mirror'
import { oneDark } from '@codemirror/theme-one-dark'
import { editorViewCtx, remarkCtx, schemaCtx, serializerCtx } from '@milkdown/kit/core'
import { $prose, getMarkdown, replaceAll } from '@milkdown/kit/utils'
import { Plugin, PluginKey } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet } from '@milkdown/kit/prose/view'

import { $ } from './dom.js'
import { iconSpark } from './icons.js'
import { renderMermaidPreview } from './mermaid.js'
import { Preserver, codeBlockLines, quoteLines, tableRowLines } from './preserve.js'
import { app } from './state.js'
import { t } from './i18n.js'
import { isDark } from './prefs.js'

export const hlKey = new PluginKey('mir-highlight')

// Code blocks: Crepe's own dark theme in dark mode, CodeMirror's plain one in light.
const codeTheme = () => (isDark() ? oneDark : [])
addEventListener('mir-theme', () => app.crepe?.editor.action(setCodeMirrorTheme(codeTheme())))

// One decoration slot: an inline range (quote selection) or a set of whole
// blocks (locate by line range), cleared by dispatching meta = null.
const highlightPlugin = $prose(
  () =>
    new Plugin({
      key: hlKey,
      state: {
        init: () => DecorationSet.empty,
        apply(tr, set) {
          const meta = tr.getMeta(hlKey)
          if (meta === null) return DecorationSet.empty
          if (meta?.blocks) {
            return DecorationSet.create(
              tr.doc,
              meta.blocks.map(([from, to]) => Decoration.node(from, to, { class: 'mir-flash-block' })),
            )
          }
          if (meta) {
            const { from, to, cls } = meta
            if (from >= to) return DecorationSet.empty
            return DecorationSet.create(tr.doc, [Decoration.inline(from, to, { class: cls })])
          }
          return set.map(tr.mapping, tr.doc)
        },
      },
      props: { decorations: (s) => hlKey.getState(s) },
    }),
)

export function createEditor(ctx) {
  function ctxGet(slice) {
    return app.crepe.editor.ctx.get(slice)
  }
  const view = () => ctxGet(editorViewCtx)

  // The file the mounted document belongs to. Images resolve against it as they are drawn,
  // which is during mount, before app.path moves to the new file.
  let assetBase = ''

  function resolveAsset(url) {
    if (!url || /^(https?:|data:|blob:)/i.test(url) || !assetBase) return url
    return `/api/asset?base=${encodeURIComponent(assetBase)}&src=${encodeURIComponent(url)}`
  }

  async function mount(body, path) {
    if (app.crepe) await app.crepe.destroy()
    assetBase = path
    $('#editor').innerHTML = ''
    const crepe = new Crepe({
      root: $('#editor'),
      defaultValue: body,
      features: { [Crepe.Feature.AI]: false, [Crepe.Feature.TopBar]: false },
      featureConfigs: {
        [Crepe.Feature.Placeholder]: { text: t('editor.placeholder'), mode: 'doc' },
        [Crepe.Feature.ImageBlock]: { proxyDomURL: resolveAsset },
        [Crepe.Feature.CodeMirror]: {
          renderPreview: renderMermaidPreview,
          previewLabel: t('mermaid.previewLabel'),
          previewLoading: t('mermaid.drawing'),
          copyText: t('code.copy'),
          searchPlaceholder: t('code.searchLanguage'),
          noResultText: t('code.noLanguage'),
          previewToggleText: (previewOnly) => (previewOnly ? t('mermaid.editSource') : t('mermaid.previewOnly')),
        },
        [Crepe.Feature.Toolbar]: {
          buildToolbar: (builder) => {
            builder.addGroup('mir-ai', 'AI').addItem('mir-quote', {
              icon: iconSpark().outerHTML,
              label: t('ai.edit'),
              active: () => false,
              onRun: () => ctx.quote.open(),
            })
          },
        },
      },
    })
    crepe.editor.use(highlightPlugin)
    crepe.on((l) => {
      l.updated(() => {
        if (app.loading) return
        ctx.files.scheduleDirtyCheck()
      })
    })
    await crepe.create()
    crepe.editor.action(setCodeMirrorTheme(codeTheme()))
    app.crepe = crepe
    return crepe
  }

  function replace(body) {
    app.crepe.editor.action(replaceAll(body))
  }

  function makePreserver() {
    const serializer = ctxGet(serializerCtx)
    const remark = ctxGet(remarkCtx)
    return new Preserver({
      serialize: (doc) => serializer(doc),
      schema: ctxGet(schemaCtx),
      // Milkdown's remark plugins read the source from the vfile (file.value), so pass it.
      parse: (md) => remark.runSync(remark.parse(md), md),
      // untransformed tree: keeps positions for blocks the transforms rebuild
      parseRaw: (md) => remark.parse(md),
    })
  }

  function output() {
    return app.preserver.output(view().state.doc)
  }

  // Live check against the editor's current doc. `app.dirty` lags behind typing by
  // Milkdown's ~200ms listener debounce plus our own 120ms, so never trust it for
  // decisions that could drop an edit.
  function hasLocalEdits() {
    if (!app.preserver || !app.crepe || app.loading) return false
    return output().text !== app.savedText
  }

  // The selection as a quote: markdown text, the source line range, the heading
  // it sits under, and the ProseMirror view to decorate.
  function selection() {
    if (!app.crepe || app.loading || $('#editor').hidden) return null
    const v = view()
    const { from, to, $from, $to, empty } = v.state.selection
    if (empty) return null
    const md = app.crepe.editor.action(getMarkdown({ from, to })).trim()
    const plain = v.state.doc.textBetween(from, to, '\n', ' ').trim()
    const text = md || plain
    if (!text) return null
    const fromIdx = $from.index(0)
    const toIdx = Math.max(
      fromIdx,
      $to.index(0) - ($to.parentOffset === 0 && $to.depth === 1 && $to.index(0) > fromIdx ? 1 : 0),
    )
    const out = output()
    const includesClosingFence = $to.parent.type.name !== 'code_block' || $to.parentOffset === $to.parent.content.size
    const lines = quoteLines(out, fromIdx, toIdx, text, includesClosingFence, codeLines(out, $from, $to, toIdx))
    let heading
    const doc = v.state.doc
    for (let i = fromIdx; i >= 0; i--) {
      const n = doc.child(i)
      if (n.type.name === 'heading') {
        heading = `${'#'.repeat(n.attrs.level || 1)} ${n.textContent}`
        break
      }
    }
    return { from, to, text, lines, heading, view: v }
  }

  // Code is kept verbatim, so an end of the selection inside a code block has an
  // exact source line. The fences count only when the selection takes the block
  // whole or runs past it on that side. A table row has an exact line as well.
  function codeLines(out, $from, $to, toIdx) {
    const inCode = ($pos) => $pos.parent.type.name === 'code_block'
    const row = ($pos) => $pos.parent.textContent.slice(0, $pos.parentOffset).split('\n').length - 1
    const atEnd = ($pos) => $pos.parentOffset === $pos.parent.content.size
    const same = inCode($from) && inCode($to) && $from.parent === $to.parent
    const find = ($pos) => {
      if (!inCode($pos)) return undefined
      const top = $pos.node(1)
      let nth = 0
      // descendants() skips the node itself, which is the block when it is top-level
      let seen = top === $pos.parent ? 1 : 0
      top.descendants((node) => {
        if (node.type.name !== 'code_block') return true
        if (node === $pos.parent) nth = seen
        seen++
        return false
      })
      return codeBlockLines(out, $pos.index(0), $pos.parent.textContent, nth, seen)
    }
    const tableRow = ($pos) => {
      if ($pos.depth < 2 || $pos.node(1).type.name !== 'table') return undefined
      return tableRowLines(out, $pos.index(0), $pos.node(1).childCount)?.[$pos.index(1)]
    }
    const exact = {}
    const head = find($from)
    if (head) {
      const whole = $from.parentOffset === 0 && (!same || atEnd($to))
      exact.start = whole ? head.open : head.first + row($from)
    } else exact.start = tableRow($from)
    const tail = $to.index(0) === toIdx ? find($to) : undefined
    if (tail) {
      const whole = atEnd($to) && tail.close && (!same || $from.parentOffset === 0)
      // An end just after a line break has not entered the next line.
      const spill = $to.parentOffset > 0 && $to.parent.textContent[$to.parentOffset - 1] === '\n' && !atEnd($to)
      exact.end = whole ? tail.close : tail.first + row($to) - (spill ? 1 : 0)
    } else if ($to.index(0) === toIdx) exact.end = tableRow($to)
    return exact
  }

  function clearHighlight() {
    if (!app.crepe) return
    const v = view()
    if (!v.isDestroyed) v.dispatch(v.state.tr.setMeta(hlKey, null))
  }

  return { mount, replace, makePreserver, ctxGet, view, output, hasLocalEdits, selection, clearHighlight }
}
