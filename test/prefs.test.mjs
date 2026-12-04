import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'

const legacy = 'eic-prefs'
const current = 'mir-prefs'
const oldPrefs = JSON.stringify({ theme: 'dark', lang: 'zh', scheme: 'codex' })
const newPrefs = JSON.stringify({ theme: 'light', lang: 'en', scheme: 'neutral', size: 'large', width: 'wide' })
const index = new URL('../web/index.html', import.meta.url)
const prefs = new URL('../web/src/prefs.js', import.meta.url)

function browser(saved) {
  const values = new Map(Object.entries(saved))
  const globals = {
    localStorage: {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
      removeItem: (key) => values.delete(key),
    },
    sessionStorage: { getItem: () => null },
    location: { search: '' },
    document: { documentElement: { dataset: {} } },
    URLSearchParams,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CustomEvent: class {},
    dispatchEvent() {},
  }
  return { globals, values, dataset: globals.document.documentElement.dataset }
}

for (const [name, url, extract] of [
  ['pre-paint script', index, (html) => html.match(/<script>([\s\S]*?)<\/script>/)[1]],
  ['preferences module', prefs, (source) => source.replaceAll(/^export /gm, '')],
]) {
  test(`${name} migrates legacy preferences before applying the theme`, async () => {
    const code = extract(await fs.readFile(url, 'utf8'))
    for (const saved of [undefined, newPrefs]) {
      const { globals, values, dataset } = browser({
        [legacy]: oldPrefs,
        ...(saved === undefined ? {} : { [current]: saved }),
      })
      vm.runInNewContext(code, globals)
      const expected = saved ?? oldPrefs
      assert.equal(values.get(current), expected)
      assert.equal(values.has(legacy), false)
      const { theme, scheme, size = 'medium', width = 'standard' } = JSON.parse(expected)
      assert.deepEqual(dataset, { theme, scheme, size, width })
    }
  })

  test(`${name} validates reading preferences independently`, async () => {
    const code = extract(await fs.readFile(url, 'utf8'))
    for (const size of [undefined, 'bogus', 'small', 'medium', 'large']) {
      for (const width of [undefined, 'bogus', 'standard', 'wide', 'full']) {
        const { globals, dataset } = browser({ [current]: JSON.stringify({ size, width }) })
        vm.runInNewContext(code, globals)
        assert.equal(dataset.size, !size || size === 'bogus' ? 'medium' : size)
        assert.equal(dataset.width, !width || width === 'bogus' ? 'standard' : width)
      }
    }
  })
}

test('reading preferences survive saving and reloading', async () => {
  const code = (await fs.readFile(prefs, 'utf8')).replaceAll(/^export /gm, '')
  const { globals, values } = browser({})
  vm.runInNewContext(code + "\nsavePrefs({ size: 'small', width: 'full' })", globals)
  const reloaded = browser(Object.fromEntries(values))
  vm.runInNewContext(code, reloaded.globals)
  assert.deepEqual(reloaded.dataset, { theme: 'light', scheme: 'neutral', size: 'small', width: 'full' })
})

test('only a page Claude Code opened, outside a T3 thread, sends quotes to the prompt box', async () => {
  const code = (await fs.readFile(prefs, 'utf8')).replaceAll(/^export /gm, '')
  const run = (search, stored = {}) => {
    const { globals } = browser({})
    const session = new Map(Object.entries(stored))
    globals.sessionStorage = { getItem: (k) => session.get(k) ?? null, setItem: (k, v) => session.set(k, v) }
    globals.location = { search }
    const ctx = vm.createContext(globals)
    vm.runInContext(`${code}\nglobalThis.out = JSON.stringify({ composer: usesComposer(), thread: t3Thread() })`, ctx)
    return JSON.parse(ctx.out)
  }
  assert.deepEqual(run(''), { composer: true, thread: '' })
  assert.deepEqual(run('?harness=claude'), { composer: true, thread: '' })
  assert.deepEqual(run('?harness=codex-mcp-client'), { composer: false, thread: '' })
  assert.deepEqual(run('?harness=claude&thread=mcp%3Aabc-1'), { composer: false, thread: 'mcp:abc-1' })
  assert.deepEqual(run('', { 'rh-thread': 'abc', 'mir-harness': 'claude' }), { composer: false, thread: 'abc' })
  assert.deepEqual(run('?thread=-rf'), { composer: true, thread: '' })
  // a new launch in a reused tab decides for itself; in-page navigation keeps the thread
  assert.deepEqual(run('?t=x&harness=codex', { 'rh-thread': 'abc' }), { composer: false, thread: '' })
  assert.deepEqual(run('?t=x', { 'rh-thread': 'abc' }), { composer: true, thread: '' })
  assert.deepEqual(run('?file=a', { 'rh-thread': 'abc' }), { composer: false, thread: 'abc' })
})
