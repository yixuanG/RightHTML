import assert from 'node:assert/strict'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { describe, it } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isRendererModuleCandidate } from '../src/web/discover.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const T3X_PURE = '/Users/mac/t3code-extensions/host/pure.js'
const T3X_ASAR_LIB = '/Users/mac/t3code-extensions/lib/asar.cjs'
const T3_APP_ASAR = '/Users/mac/Applications/T3 Code Extensions.app/Contents/Resources/app.asar'

function loadT3xPure() {
  if (!fs.existsSync(T3X_PURE)) return null
  const require = createRequire(import.meta.url)
  return require(T3X_PURE)
}

describe('t3code build & t3code-extensions host contract', () => {
  it('contains all manifest-declared dist artifacts within t3code-extensions size limits', () => {
    assert.ok(fs.existsSync(DIST), 't3code/dist must exist (run npm run build:t3)')
    const manifest = JSON.parse(fs.readFileSync(path.join(DIST, 'plugin.json'), 'utf8'))
    assert.equal(manifest.id, 'righthtml')
    assert.equal(manifest.apiVersion, 8)
    assert.deepEqual(manifest.permissions, ['ui', 'server', 't3-internals'])

    const expectedFiles = [
      'plugin.json',
      ...manifest.entries.web,
      ...manifest.entries.styles,
      manifest.entries.server,
    ]
    let total = 0
    for (const rel of expectedFiles) {
      const abs = path.join(DIST, rel)
      assert.ok(fs.existsSync(abs), `missing dist file: ${rel}`)
      const size = fs.statSync(abs).size
      assert.ok(size > 0, `empty dist file: ${rel}`)
      assert.ok(size < 5 * 1024 * 1024, `${rel} exceeds 5 MB single-file limit`)
      total += size
    }
    assert.ok(total < 20 * 1024 * 1024, `total package (${total}) exceeds 20 MB limit`)
    assert.ok(fs.existsSync(path.join(DIST, 'righthtml-t3code.zip')), 'zip archive missing')
  })

  it('passes real t3code-extensions t3xCheckManifest and t3xUnzip validation', async () => {
    const pure = loadT3xPure()
    if (!pure) return

    const zipBytes = new Uint8Array(fs.readFileSync(path.join(DIST, 'righthtml-t3code.zip')))
    const unzipped = await pure.t3xUnzip(zipBytes)
    assert.ok(unzipped instanceof Map)
    assert.ok(unzipped.has('plugin.json'))
    const manifest = JSON.parse(new TextDecoder().decode(unzipped.get('plugin.json')))

    const textFiles = {}
    for (const [k, bytes] of unzipped.entries()) {
      textFiles[k] = new TextDecoder().decode(bytes)
    }

    const entries = pure.t3xCheckManifest(manifest, textFiles)
    assert.deepEqual(entries.web, ['web.js'])
    assert.deepEqual(entries.styles, ['styles.css'])
    assert.deepEqual(entries.server, ['server.mjs'])

    // Verify repo-root plugin.json (used by T3 Code Extensions Community / GitHub installs)
    const repoRoot = path.resolve(ROOT, '..')
    const rootManifestText = fs.readFileSync(path.join(repoRoot, 'plugin.json'), 'utf8')
    const rootManifest = JSON.parse(rootManifestText)
    const rootFiles = { 'plugin.json': rootManifestText }
    for (const rel of [
      ...rootManifest.entries.web,
      ...rootManifest.entries.styles,
      rootManifest.entries.server,
    ]) {
      rootFiles[rel] = fs.readFileSync(path.join(repoRoot, rel), 'utf8')
    }
    const rootEntries = pure.t3xCheckManifest(rootManifest, rootFiles)
    assert.deepEqual(rootEntries.web, ['t3code/dist/web.js'])
    assert.deepEqual(rootEntries.styles, ['t3code/dist/styles.css'])
    assert.deepEqual(rootEntries.server, ['t3code/dist/server.mjs'])
  })

  it('styles.css has zero global selector leakage, zero :root, and zero external url()', () => {
    const css = fs.readFileSync(path.join(DIST, 'styles.css'), 'utf8')
    assert.equal(css.match(/url\([^)]+\)/g), null, 'styles.css must have zero external url() references')
    assert.equal(css.match(/:root\b/g), null, 'styles.css must not target :root')

    // the selectors inside @media, @supports and @container count like the top ones
    let depth = 0
    let inKeyframes = false
    let kfDepth = 0
    const topSelectors = []
    let buf = ''
    for (let i = 0; i < css.length; i++) {
      const ch = css[i]
      if (ch === '{') {
        const sel = buf.trim()
        if (depth === 0) {
          if (/^@(media|supports|container)\b/.test(sel)) {
            buf = ''
            continue
          }
          if (sel.startsWith('@keyframes')) {
            inKeyframes = true
            kfDepth = 1
          } else {
            topSelectors.push(sel)
          }
        } else if (inKeyframes) {
          kfDepth++
        }
        depth++
        buf = ''
      } else if (ch === '}') {
        if (depth > 0) depth--
        if (inKeyframes && --kfDepth === 0) inKeyframes = false
        buf = ''
      } else {
        buf += ch
      }
    }
    const leaked = topSelectors.filter(
      (s) => !s.includes('.rht-'),
    )
    assert.deepEqual(leaked, [], `leaked top-level selectors: ${leaked.join(', ')}`)
  })

  it('server.mjs loads standalone from an empty directory with zero node_modules', async () => {
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'rht-standalone-srv-'))
    try {
      const dst = path.join(tmp, 'server.mjs')
      await fsp.copyFile(path.join(DIST, 'server.mjs'), dst)
      const mod = await import(pathToFileURL(dst).href)
      assert.equal(typeof mod.activate, 'function')
      const registered = new Map()
      const off = mod.activate({
        version: '0.1.0',
        lang: () => 'en',
        log: () => {},
        handle: (name, fn) => registered.set(name, fn),
      })
      assert.ok(registered.has('ping'))
      assert.ok(registered.has('previewAcquire'))
      assert.equal(registered.get('ping')().ok, true)
      if (typeof off === 'function') off()
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true })
    }
  })

  it('web.js compiles and activates cleanly inside function(host){"use strict"; ...} without eval()', () => {
    const webJs = fs.readFileSync(path.join(DIST, 'web.js'), 'utf8')
    const compiled = new Function('host', `"use strict";\n${webJs}\n`)
    assert.equal(typeof compiled, 'function')
    assert.equal(/\beval\s*\(/.test(webJs), false, 'web.js must not invoke eval()')

    const makeEl = (tag) => ({
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      className: '',
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      dataset: {},
      style: { setProperty() {} },
      children: [],
      attributes: new Map(),
      hidden: false,
      title: '',
      textContent: '',
      innerHTML: '',
      setAttribute(k, v) { this.attributes.set(k, String(v)) },
      getAttribute(k) { return this.attributes.get(k) ?? null },
      removeAttribute(k) { this.attributes.delete(k) },
      addEventListener() {},
      removeEventListener() {},
      append(...kids) { this.children.push(...kids) },
      replaceChildren(...kids) { this.children = [...kids] },
      querySelector() { return makeEl('span') },
      querySelectorAll() { return [] },
      closest() { return null },
      remove() {},
    })
    const registered = []
    const disposers = []
    let settingsComp = null
    const sandbox = {
      console,
      setTimeout,
      clearTimeout,
      queueMicrotask,
      Promise,
      Map,
      Set,
      WeakMap,
      WeakSet,
      Symbol,
      URL,
      TextEncoder,
      TextDecoder,
      Uint8Array,
      Uint16Array,
      Int32Array,
      atob,
      btoa,
      crypto,
      AbortController,
      navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0' },
      location: { href: 't3code://app/' },
      window: { addEventListener() {}, removeEventListener() {} },
      document: {
        compatMode: 'CSS1Compat',
        hidden: false,
        documentElement: makeEl('html'),
        body: makeEl('body'),
        createElement: makeEl,
        createElementNS: (_ns, tag) => makeEl(tag),
        createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
        addEventListener() {},
        removeEventListener() {},
        querySelectorAll: () => [],
      },
      requestAnimationFrame: (cb) => setTimeout(cb, 0),
      cancelAnimationFrame: clearTimeout,
    }
    sandbox.globalThis = sandbox
    sandbox.self = sandbox
    const mockHost = {
      React: { useEffect() {}, useState: (v) => [v, () => {}], useCallback: (fn) => fn },
      h: () => null,
      register(slot, comp) {
        registered.push([slot, comp])
        return () => {}
      },
      settings(comp) {
        settingsComp = comp
      },
      openSettings() {},
      onDispose(fn) {
        disposers.push(fn)
      },
      lang: () => 'en',
      useLang: () => 'en',
      t: (_zh, en) => en,
      dom: { composer: () => null },
      chat: { last: () => null },
      storage: {
        get: (_k, fb) => fb,
        set: async () => {},
        subscribe: () => () => {},
        use: (_k, fb) => fb,
      },
      server: { call: async () => ({ ok: true }) },
    }
    vm.createContext(sandbox)
    const run = vm.runInContext(`(function(host){"use strict";\n${webJs}\n})`, sandbox)
    run(mockHost)
    assert.equal(registered.length, 1)
    assert.equal(registered[0][0], 'chat.overlay')
    assert.equal(typeof settingsComp, 'function')
    assert.ok(disposers.length >= 1)
    for (const d of disposers) d()
  })

  it('verifies installed T3 Code Extensions.app app.asar contract & CSP', () => {
    if (!fs.existsSync(T3_APP_ASAR) || !fs.existsSync(T3X_ASAR_LIB)) return
    const require = createRequire(import.meta.url)
    const { readAsar } = require(T3X_ASAR_LIB)
    const asar = readAsar(T3_APP_ASAR)
    const keys = [...asar.files.keys()]
    const assetJsKeys = keys.filter((k) => k.startsWith('apps/server/dist/client/assets/') && k.endsWith('.js'))
    const assetTexts = assetJsKeys.map((k) => [k, asar.read(k).toString('utf8')])

    const draftTokens = ['addReviewComment', 'removeReviewComment', 'setPrompt', 'getComposerDraft']
    const draftChunk = assetTexts.find(([, src]) => draftTokens.every((tok) => src.includes(tok)))
    assert.ok(draftChunk, 'no client asset chunk contains all draftStore methods')

    const panelTokens = ['openFile', 'openBrowser', 'activateSurface', 'byThreadKey', 'userActionRevisionByThreadKey', 'projectAtom', 'projectsAtom']
    const panelChunk = assetTexts.find(([, src]) => panelTokens.every((tok) => src.includes(tok)))
    assert.ok(panelChunk, 'no client asset chunk contains all rightPanelStore/projectsAtoms tokens')

    // Verify our discovery candidate filter excludes every worker/self-message module in the real app.asar
    const workerCandidates = assetTexts
      .filter(([k, src]) => isRendererModuleCandidate(`/${k.slice(k.indexOf('assets/'))}`) && /\bself\.(postMessage|addEventListener|onmessage)\b/.test(src))
      .map(([k]) => k)
    assert.deepEqual(workerCandidates, [], `discovery candidate filter allowed worker modules: ${workerCandidates.join(', ')}`)

    // Verify Electron renderer CSP allows http: frames and uses t3code scheme
    const mainCjs = asar.read('apps/desktop/dist-electron/main.cjs').toString('utf8')
    assert.ok(mainCjs.includes('DESKTOP_PRODUCTION_SCHEME = "t3code"'))
    assert.ok(mainCjs.includes("frame-src 'self' blob: http: https:"))

    const allClientJs = assetTexts.map(([, src]) => src).join('\n')
    for (const attr of [
      'data-workspace-area',
      'data-right-panel-surface-content',
      'data-side-chat-pane',
      'data-slot',
      'composer-host',
      'composer-editor',
      'data-chat-composer-form',
      'data-work-entry-id',
      'data-v2-item-type',
      'data-message-id',
      'data-keybinding-capture',
    ]) {
      assert.ok(allClientJs.includes(attr), `T3 client missing expected DOM marker: ${attr}`)
    }
  })
})
