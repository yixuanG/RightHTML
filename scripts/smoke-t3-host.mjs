// The T3 Code panel by itself, for the end-to-end checks: the real panel and its real
// background service, with a plain web page standing in for T3 Code around them.
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { createServerCore } from '../t3code/src/server/main.mjs'

const WEB = fileURLToPath(new URL('../t3code/src/web/', import.meta.url))

const MAIN = `
import { createEditorPanel } from ${JSON.stringify(`${WEB}editor-panel.js`)}
import { createTranslator } from ${JSON.stringify(`${WEB}i18n.js`)}
import { createTransport } from ${JSON.stringify(`${WEB}transport.js`)}
const call = async (name, data) => {
  const r = await fetch('/rpc/' + name, { method: 'POST', body: JSON.stringify(data ?? null) })
  const { value, error } = await r.json()
  if (error) throw Object.assign(new Error(error.message), error)
  return value
}
const host = { server: { call } }
const none = () => {}
const { theme = 'light', lang = 'zh', targets = [] } = window.__view
if (theme === 'dark') document.documentElement.classList.add('dark')
let target = targets[0] || null
const panel = createEditorPanel({
  host, transport: createTransport(host), composer: {},
  getPrefs: () => ({ theme, scheme: 't3', size: 'medium' }),
  getQuoteTarget: () => target, getAvailableTargets: () => targets,
  setQuoteTarget: (ref) => (target = targets.find((x) => x.ref === ref) || null),
  t: createTranslator(() => lang), onSwitchFile: none, onToggleT3Preview: none, onCloseSurface: none,
})
document.body.append(panel.el)
const q = new URLSearchParams(location.search)
void panel.openFile(q.get('root'), q.get('file'))
window.__panel = panel
`

// `view`: the theme, the language and the chats a quote can go to.
export async function startT3Host({ ROOT, view = {} }) {
  const { build } = await import('vite')
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'righthtml-t3-host-'))
  await fs.writeFile(path.join(out, 'main.js'), MAIN)
  await build({ configFile: false, root: out, logLevel: 'error', build: { outDir: path.join(out, 'dist'), minify: false, lib: { entry: path.join(out, 'main.js'), name: 'T3', formats: ['iife'], fileName: () => 'bundle.js' } } })
  const bundle = await fs.readFile(path.join(out, 'dist', 'bundle.js'))
  const css = await fs.readFile(path.join(WEB, 'styles.css'))
  await fs.rm(out, { recursive: true, force: true })

  const core = createServerCore()
  const server = http.createServer(async (req, res) => {
    const { pathname } = new URL(req.url, 'http://x')
    const reply = (type, body) => res.writeHead(200, { 'content-type': type }).end(body)
    if (pathname === '/bundle.js') return reply('text/javascript', bundle)
    if (pathname === '/styles.css') return reply('text/css', css)
    if (!pathname.startsWith('/rpc/')) {
      return reply('text/html', '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/styles.css"><style>body{margin:0;height:100vh;position:relative}</style><body><script>window.__view=' + JSON.stringify(view) + '</script><script src="/bundle.js"></script></body>')
    }
    let body = ''
    for await (const chunk of req) body += chunk
    try {
      reply('application/json', JSON.stringify({ value: (await core.handlers[pathname.slice(5)](JSON.parse(body))) ?? null }))
    } catch (e) {
      reply('application/json', JSON.stringify({ error: { ...e, message: e.message } }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  return {
    url: (file) => `http://127.0.0.1:${port}/?root=${encodeURIComponent(ROOT)}&file=${encodeURIComponent(file)}`,
    stop() {
      core.dispose()
      server.closeAllConnections()
      server.close()
    },
  }
}
