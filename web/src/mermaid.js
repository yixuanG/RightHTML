import { t } from './i18n.js'
import { isDark } from './prefs.js'
// Diagram colors come from the page's own tokens (style.css), so they follow
// both the color scheme and light/dark. Mermaid derives shades from these, so
// the --dg-* tokens and the ones read here are plain hex in every scheme.
function themeVariables() {
  const css = getComputedStyle(document.documentElement)
  const v = (name) => css.getPropertyValue(name).trim()
  return {
    darkMode: isDark(),
    background: v('--bg-soft'),
    primaryColor: v('--dg-node'),
    primaryTextColor: v('--fg'),
    primaryBorderColor: v('--dg-border'),
    secondaryColor: v('--bg-soft'),
    secondaryBorderColor: v('--dg-border'),
    tertiaryColor: v('--dg-alt'),
    tertiaryBorderColor: v('--dg-border'),
    lineColor: v('--dg-line'),
    textColor: v('--fg'),
    mainBkg: v('--dg-node'),
    nodeBorder: v('--dg-border'),
    clusterBkg: v('--dg-alt'),
    clusterBorder: v('--dg-border'),
    edgeLabelBackground: v('--bg-soft'),
    noteBkgColor: v('--dg-note'),
    noteBorderColor: v('--dg-note-border'),
    noteTextColor: v('--fg'),
    fontFamily: v('--font'),
  }
}

let previewId = 0
let renderer

async function loadRenderer() {
  const { default: mermaid } = await import('mermaid')
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    suppressErrorRendering: true,
    theme: 'base',
    themeVariables: themeVariables(),
    secure: [...mermaid.mermaidAPI.defaultConfig.secure, 'htmlLabels', 'themeCSS'],
  })
  return mermaid
}

// Diagrams on the page, by placeholder id, so a theme change can redraw them.
const sources = new Map()

addEventListener('mir-theme', () => {
  renderer = undefined
  for (const [id, source] of sources) {
    const panel = document.getElementById(id)
    if (panel?.isConnected) draw(panel, id, source)
    else sources.delete(id)
  }
})

async function draw(panel, id, source) {
  try {
    const mermaid = await (renderer ??= loadRenderer())
    if (!panel.isConnected) return
    const { svg } = await mermaid.render(`${id}-svg`, source)
    if (!panel.isConnected) return
    // Display the diagram in image context, which disables SVG scripts and links.
    const diagram = new DOMParser().parseFromString(svg, 'image/svg+xml')
    const viewBox = diagram.documentElement.getAttribute('viewBox')
    const width = Number(viewBox?.trim().split(/[\s,]+/)[2])
    const image = new Image()
    if (width > 0) image.width = Math.ceil(width)
    image.alt = diagram.querySelector('title')?.textContent || t('mermaid.alt')
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
    await image.decode()
    if (panel.isConnected) {
      panel.classList.remove('mermaid-preview-error')
      panel.replaceChildren(image)
    }
  } catch {
    panel.classList.add('mermaid-preview-error')
    panel.textContent = t('mermaid.error')
  }
}

export function renderMermaidPreview(language, source) {
  if (language.trim().toLowerCase() !== 'mermaid') return null
  const placeholder = document.createElement('div')
  placeholder.id = `mir-diagram-${++previewId}`
  placeholder.className = 'mermaid-preview'
  placeholder.setAttribute('aria-live', 'polite')
  placeholder.textContent = source.trim() ? t('mermaid.drawing') : t('mermaid.empty')
  if (!source.trim()) return placeholder

  // Milkdown sanitizes and copies this placeholder into the preview panel.
  // Render into that copy, and ignore results for blocks edited or removed since.
  setTimeout(() => {
    const panel = document.getElementById(placeholder.id)
    if (!panel) return
    sources.set(placeholder.id, source)
    draw(panel, placeholder.id, source)
  }, 240)
  return placeholder
}
