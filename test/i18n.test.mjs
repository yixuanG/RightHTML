// The two string tables must carry the same keys, and every t('…') in the web
// app must name one of them. Read as text: i18n.js needs a browser to import.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src')

async function tables() {
  const text = await fs.readFile(path.join(SRC, 'strings.js'), 'utf8')
  const block = (name) => text.slice(text.indexOf(`export const ${name} = {`), text.indexOf('\n}\n', text.indexOf(`export const ${name} = {`)))
  const keys = (b) => new Set([...b.matchAll(/^\s+(?:'([^']+)'|(\w+)):/gm)].map((m) => m[1] ?? m[2]))
  return { zh: keys(block('zh')), en: keys(block('en')) }
}

test('zh and en tables have the same keys', async () => {
  const { zh, en } = await tables()
  assert.ok(zh.size > 50)
  assert.deepEqual([...zh].filter((k) => !en.has(k)), [], 'missing in en')
  assert.deepEqual([...en].filter((k) => !zh.has(k)), [], 'missing in zh')
})

test('every key the web app asks for exists', async () => {
  const { zh } = await tables()
  const used = new Set()
  for (const f of await fs.readdir(SRC)) {
    if (!f.endsWith('.js') || f === 'i18n.js' || f === 'strings.js') continue
    const text = await fs.readFile(path.join(SRC, f), 'utf8')
    for (const m of text.matchAll(/\b(?:t|tr)\(\s*['`]([\w.]+)['`]/g)) used.add(m[1])
    // settings.js builds `settings.${label}` from these labels
    for (const m of text.matchAll(/segment\('(\w+)'/g)) used.add(`settings.${m[1]}`)
  }
  assert.ok(used.size > 50)
  assert.deepEqual([...used].filter((k) => !zh.has(k)), [])
})
