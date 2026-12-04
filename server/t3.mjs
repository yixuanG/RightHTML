// T3 Code: a quote sent from the editor in a T3 thread's preview browser goes to that
// thread as a message, through T3's own CLI (`t3 thread send <thread> -`). T3 runs
// Claude headless, so no prompt box exists for the mod to fill there; the message is
// what the person sees in the chat and what the agent reads.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { httpError } from './errors.mjs'

// T3 thread ids are UUIDs, sometimes with a short prefix (`mcp:…`). Never a flag.
const THREAD = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
export const validThread = (id) => typeof id === 'string' && THREAD.test(id)

const SEND_TIMEOUT_MS = 20_000

// The CLI T3 names for its own sessions, else where T3 installs it, else PATH.
export function t3Cli(env = process.env) {
  const named = env.T3CODE_CLI_PATH
  if (named && path.isAbsolute(named) && path.basename(named) === 't3') return named
  const installed = path.join(os.homedir(), '.t3', 'bin', 't3')
  return fs.existsSync(installed) ? installed : 't3'
}

// The message a quote becomes. The quoted text is fenced (or block-quoted, for prose)
// so the chat shows it apart from the instruction; the reference lets the agent find
// it again with the editor's tools.
export function threadMessage({ label, ref, text, prompt, heading, selector, fence = '' }) {
  const head = `${label} ${ref}${heading ? ` · ${heading}` : ''}${selector ? ` · \`${selector.replace(/`/g, '')}\`` : ''}`
  let body
  if (fence) {
    const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
    body = `${ticks}${fence}\n${text.replace(/\n$/, '')}\n${ticks}`
  } else {
    body = text.replace(/\n$/, '').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')
  }
  return prompt ? `${head}\n${body}\n\n${prompt}` : `${head}\n${body}\n`
}

export function sendToThread(thread, message, { cli = t3Cli(), run = execFile } = {}) {
  if (!validThread(thread)) return Promise.reject(httpError(400, 'invalid thread'))
  return new Promise((resolve, reject) => {
    const child = run(cli, ['thread', 'send', thread, '-'], { timeout: SEND_TIMEOUT_MS }, (err, _out, stderr) => {
      if (!err) return resolve()
      const why = String(stderr || err.message || '').trim().split('\n').pop()
      reject(httpError(502, `T3 Code did not take the message${why ? `: ${why}` : ''}`))
    })
    child.stdin?.on('error', () => {})
    child.stdin?.end(message)
  })
}
