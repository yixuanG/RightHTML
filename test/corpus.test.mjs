// scripts/corpus.mjs over generated pages that stress the parser: very deep
// nesting, parser-made copies, template content, root-relative URLs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const CORPUS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'corpus.mjs')

async function runCorpus(files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-corpus-'))
  try {
    for (const [name, text] of Object.entries(files)) await fs.writeFile(path.join(dir, name), text)
    try {
      return { code: 0, out: execFileSync(process.execPath, [CORPUS, dir], { encoding: 'utf8' }) }
    } catch (e) {
      return { code: e.status, out: `${e.stdout}${e.stderr}` }
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

test('the corpus check handles a page nested 7,500 levels deep', async () => {
  const n = 7500
  const r = await runCorpus({ 'deep.html': `<!doctype html><body>${'<div>'.repeat(n)}<p>x</p>${'</div>'.repeat(n)}</body>` })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /files 1, failed 0/)
})

test('the corpus check passes pages with parser-made copies and template content', async () => {
  const r = await runCorpus({
    'copies.html': '<!doctype html><body><p class=a><b>one</p><p class=b>two</b></p><p><i>a</p><div>b <em>c</em></div><a href=#>x<div>y</a>z</div></body>',
    'template.html': '<!doctype html><body><template id=t><li class=row><b>name</b> <i>role</i></li></template><ul id=list></ul></body>',
  })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /files 2, failed 0/)
  assert.match(r.out, /parser copies \(quote-only\) [1-9]/)
})

test('the corpus check rebases root-relative URLs without changing the tree', async () => {
  const r = await runCorpus({
    'urls.html': '<!doctype html><head><base href="/s/"><style>a{b:url(/x.png)}</style></head><body style="c:url(&quot;/y.png&quot;)"><img src=/a.png srcset="/a.png 1x,/b.png 2x"><a href=/>h</a><a href="//cdn/x">c</a><template><img src="/t.png"></template></body>',
  })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /root-relative URLs rebased 8/)
})

test('the corpus check counts pages that run scripts and makes every meta refresh inert in the scripts-blocked copy', async () => {
  const r = await runCorpus({
    'static.html': '<!doctype html><head><meta http-equiv=Refresh http-equiv=refresh content="0;url=x.html"><meta http-equiv="&#114;efresh" content=5></head><body><p>x</p><template><meta http-equiv=refresh content=0></template></body>',
    'scripted.html': '<!doctype html><body><button onclick="go()">Go</button></body>',
  })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /run scripts 1 of 2/)
  assert.match(r.out, /meta refreshes made inert 2/)
})
