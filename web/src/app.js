// Wiring. Every feature module gets the same ctx object and fills in its own
// slice; that is how e.g. files.js can call ctx.tabs.add without importing it,
// and why no two features need to import each other.
import { api } from './api.js'
import { prefs } from './prefs.js'
import { createBanner } from './banner.js'
import { createEditor } from './editor.js'
import { createEmpty } from './empty.js'
import { createEvents } from './events.js'
import { createFiles } from './files.js'
import { bindKeys } from './keys.js'
import { createLocate } from './locate.js'
import { keepOpenLink } from './openlink.js'
import { createOutline } from './outline.js'
import { createPicker } from './picker.js'
import { createQuote } from './quote.js'
import { createSettings } from './settings.js'
import { buildShell } from './shell.js'
import { createSource } from './source.js'
import { app } from './state.js'
import { createTabs } from './tabs.js'

export function createApp() {
  const ctx = {}
  buildShell(ctx)
  ctx.editor = createEditor(ctx)
  ctx.banner = createBanner(ctx)
  ctx.tabs = createTabs(ctx)
  ctx.files = createFiles(ctx)
  ctx.events = createEvents(ctx)
  ctx.outline = createOutline(ctx)
  ctx.source = createSource(ctx)
  ctx.quote = createQuote(ctx)
  ctx.locate = createLocate(ctx)
  ctx.picker = createPicker(ctx)
  ctx.empty = createEmpty(ctx)
  ctx.settings = createSettings(ctx)
  bindKeys(ctx)

  async function boot() {
    // The chat app's plugin speaks the language picked here (a change reloads the page)
    const chosen = prefs.lang === 'en' || prefs.lang === 'zh' ? prefs.lang : null
    void api.send('POST', '/api/lang', { lang: chosen }).catch(() => {})
    ctx.outline.syncPreference()
    const params = new URLSearchParams(location.search)
    const want = params.get('file')
    const current = want || (await api.get('/api/state').catch(() => ({}))).current
    if (current) await ctx.files.openFile(current, { notify: !!want })
    else await ctx.empty.show()
    // ?lines=12 or 12-14 (the chat opened the file at a line): show that range once
    const lines = params.get('lines')
    if (lines !== null) {
      const u = new URL(location.href)
      u.searchParams.delete('lines')
      history.replaceState(null, '', u)
      if (want && /^\d+(-\d+)?$/.test(lines)) requestAnimationFrame(() => ctx.locate.locate('', lines))
    }
    keepOpenLink()
  }

  // Handy in devtools and used by the smoke test.
  const debug = {
    app,
    toggleOutline: ctx.outline.toggle,
    renderOutline: ctx.outline.render,
    save: ctx.files.save,
    openFile: ctx.files.openFile,
    onEvent: ctx.events.handle,
    hasLocalEdits: ctx.editor.hasLocalEdits,
    locate: ctx.locate.locate,
    currentOutput: ctx.editor.output,
    openQuoteFromSelection: ctx.quote.open,
  }

  return { boot, debug, ctx }
}
