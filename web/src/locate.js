// Jump back to a passage: /html-locate from the mod, html_locate from an agent,
// or the locate event from another window. A selector or line range names an
// element; a text excerpt is searched in the rendered page first (what people
// see), then in the source (markup, attributes, generated-content templates).
import { elementAtLines, elementAtRange } from '../../html-core/index.mjs'
import { toast } from './dom.js'
import { app } from './state.js'
import { t } from './i18n.js'

export function createLocate(ctx) {
  function parseLines(lines) {
    if (lines == null || lines === '') return null
    const [a, b = a] = String(lines).split('-').map(Number)
    if (!Number.isInteger(a) || a < 1 || b < a) return null
    return [a, b]
  }

  function sourceHit(text) {
    const src = app.text ?? ''
    const first = String(text || '').split('\n').map((l) => l.trim()).find(Boolean)
    if (!first) return null
    const at = src.indexOf(first.slice(0, 80))
    if (at < 0) return null
    return elementAtRange(ctx.editor.indexFor().index, at, at + Math.min(first.length, 80))
  }

  async function locate(text, lines, selector) {
    if (app.text == null || app.loading) return
    ctx.quote.close()
    const range = parseLines(lines)
    if (lines && !range) return toast(t('locate.noLine'))
    const total = (app.text.match(/\n/g)?.length ?? 0) + 1
    if (range && range[0] > total) return toast(t('locate.noLine'))

    if (ctx.source.shown()) {
      if (range) return ctx.source.revealLines(range[0], range[1])
      const e = sourceHit(text)
      if (!e) return toast(t('locate.notFound'))
      const { starts } = ctx.editor.indexFor()
      const line = starts.findIndex((s) => s > e.start)
      return ctx.source.revealLines(line < 0 ? starts.length : line)
    }

    const { index } = ctx.editor.indexFor()
    if (selector && (await ctx.editor.locateIn({ selector }))) return
    if (range) {
      const e = elementAtLines(app.text, index, range[0], range[1])
      if (e && (await ctx.editor.locateIn({ loc: e.loc }))) return
    }
    if (text) {
      if (await ctx.editor.locateIn({ text })) return
      const e = sourceHit(text)
      if (e && (await ctx.editor.locateIn({ loc: e.loc }))) return
    }
    toast(range && !text ? t('locate.noText') : t('locate.notFound'))
  }

  return { locate, cancelPendingClear: () => {} }
}
