// Jump back to a passage: /md-locate from the mod, or the locate event from
// another window. Matches the excerpt block by block, falling back to a line
// range mapped through the preserver's block table.
import { $, scrollBehavior, toast } from './dom.js'
import { hlKey } from './editor.js'
import { normLine } from './preserve.js'
import { app } from './state.js'
import { t } from './i18n.js'

// Resolves once every image has loaded or failed, or after `ms`.
function settled(images, ms) {
  const each = images.map(
    (img) =>
      new Promise((resolve) => {
        img.addEventListener('load', resolve, { once: true })
        img.addEventListener('error', resolve, { once: true })
      }),
  )
  return Promise.race([Promise.all(each), new Promise((resolve) => setTimeout(resolve, ms))])
}

export function createLocate(ctx) {
  let clearTimer
  let latest = 0

  function cancelPendingClear() {
    clearTimeout(clearTimer)
  }

  // Scrolls `target` to the middle. Images still loading (a file that was just opened)
  // push it down when they arrive, so it scrolls again then, unless the person has
  // scrolled or another locate has come since.
  function reveal(view, target) {
    const scroll = () => target?.scrollIntoView?.({ behavior: scrollBehavior(), block: 'center' })
    scroll()
    const run = ++latest
    const loading = [...view.dom.querySelectorAll('img')].filter((img) => !img.complete)
    if (!loading.length) return
    let moved = false
    const stop = () => {
      moved = true
    }
    const sc = $('#scroller')
    const inputs = ['wheel', 'touchmove', 'pointerdown']
    for (const type of inputs) sc.addEventListener(type, stop, { passive: true })
    addEventListener('keydown', stop)
    settled(loading, 3000).then(() => {
      for (const type of inputs) sc.removeEventListener(type, stop)
      removeEventListener('keydown', stop)
      if (!moved && run === latest && !view.isDestroyed && target?.isConnected) scroll()
    })
  }

  function locate(text, lines) {
    if (!app.crepe || app.loading) return
    if (!$('#source').hidden) ctx.source.toggle()
    ctx.quote.close()
    const view = ctx.editor.view()
    const doc = view.state.doc
    const want = (text || '').split('\n').map(normLine).filter(Boolean)
    let hit = null
    if (want.length) {
      const first = want[0].slice(0, 40)
      const last = want[want.length - 1].slice(-40)
      let startPos = null
      doc.descendants((node, pos) => {
        if (hit) return false
        if (!node.isTextblock) return true
        const t = normLine(node.textContent)
        if (startPos === null && t.includes(first)) {
          const off = node.textContent.indexOf(want[0].slice(0, 12))
          startPos = pos + 1 + Math.max(0, off)
        }
        if (startPos !== null && t.includes(last)) {
          const idx = node.textContent.lastIndexOf(want[want.length - 1].slice(-12))
          hit = {
            from: startPos,
            to:
              idx >= 0
                ? pos + 1 + idx + Math.min(12, want[want.length - 1].length)
                : pos + node.nodeSize - 1,
          }
        }
        return false
      })
    }
    if (hit && hit.to <= hit.from) hit = null
    let meta = hit && { ...hit, cls: 'mir-flash' }
    let target
    if (hit) {
      const node = view.domAtPos(hit.from).node
      target = node.nodeType === 1 ? node : node.parentElement
    } else if (lines) {
      const [first, last = first] = String(lines).split('-').map(Number)
      const out = ctx.editor.output()
      const rows = out.text.split('\n')
      if (first < 1 || last < first || first > rows.length) return toast(t('locate.noLine'))
      const start = first === 1 ? 0 : rows.slice(0, first - 1).join('\n').length + 1
      const end = rows.slice(0, last).join('\n').length
      const blocks = []
      doc.forEach((node, pos, index) => {
        const range = out.blocks[index]
        if (range && range[0] <= end && range[1] > start) blocks.push([pos, pos + node.nodeSize])
      })
      if (blocks.length) {
        meta = { blocks }
        target = view.nodeDOM(blocks[0][0])
      }
    }
    if (!meta) return toast(lines && !text ? t('locate.noText') : t('locate.notFound'))
    clearTimeout(clearTimer)
    view.dispatch(view.state.tr.setMeta(hlKey, meta))
    reveal(view, target)
    clearTimer = setTimeout(() => {
      if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(hlKey, null))
    }, 1800)
  }

  return { locate, cancelPendingClear }
}
