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
const THREAD = /^[A-Za-z0-9][A-Za-z0-9:._%~-]{0,511}$/
export const validThread = (id) => typeof id === 'string' && THREAD.test(id)

const SEND_TIMEOUT_MS = 20_000

// The CLI T3 names for its own sessions, else where T3 installs it, else PATH.
export function t3Cli(env = process.env) {
  const named = env.T3CODE_CLI_PATH
  if (named && path.isAbsolute(named) && path.basename(named) === 't3') return named
  const installed = path.join(os.homedir(), '.t3', 'bin', 't3')
  return fs.existsSync(installed) ? installed : 't3'
}

// The longest run of backticks in `s`.
function longestTicks(s) {
  let best = 0
  let run = 0
  for (let i = 0; i < s.length; i++) {
    run = s.charCodeAt(i) === 96 ? run + 1 : 0
    if (run > best) best = run
  }
  return best
}

// `s` as an inline code span that shows it exactly, backticks included.
function codeSpan(s) {
  const ticks = '`'.repeat(longestTicks(s) + 1)
  const pad = s.startsWith('`') || s.endsWith('`') ? ' ' : ''
  return `${ticks}${pad}${s}${pad}${ticks}`
}

// The message a quote becomes. The quoted text is fenced (or block-quoted, for prose)
// so the chat shows it apart from the instruction; the reference lets the agent find
// it again with the editor's tools.
export function threadMessage({ label, ref, text, prompt, heading, selector, fence = '' }) {
  const head = `${label} ${ref}${heading ? ` · ${heading}` : ''}${selector ? ` · ${codeSpan(selector)}` : ''}`
  let body
  if (fence) {
    const ticks = '`'.repeat(Math.max(3, longestTicks(text) + 1))
    body = `${ticks}${fence}\n${text.replace(/\n$/, '')}\n${ticks}`
  } else {
    body = text.replace(/\n$/, '').split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n')
  }
  return prompt ? `${head}\n${body}\n\n${prompt}` : `${head}\n${body}\n`
}

// Settles once: when the CLI exits, or at the deadline (the CLI is then killed, even
// one that ignores SIGTERM). A CLI that did not read the whole message failed.
export function sendToThread(thread, message, { cli = t3Cli(), run = execFile, timeoutMs = SEND_TIMEOUT_MS } = {}) {
  if (!validThread(thread)) return Promise.reject(httpError(400, 'invalid thread'))
  return new Promise((resolve, reject) => {
    let done = false
    let stdinError = null
    const finish = (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (err) reject(err)
      else resolve()
    }
    const child = run(cli, ['thread', 'send', thread, '-'], { killSignal: 'SIGKILL' }, (err, _out, stderr) => {
      const failed = err || stdinError
      if (!failed) return finish()
      const why = String(stderr || failed.message || '').trim().split('\n').pop()
      finish(httpError(502, `T3 Code did not take the message${why ? `: ${why}` : ''}`))
    })
    const timer = setTimeout(() => {
      child.kill?.('SIGKILL')
      finish(httpError(504, 'T3 Code did not answer in time'))
    }, timeoutMs)
    child.stdin?.on('error', (err) => { stdinError = err })
    child.stdin?.end(message)
  })
}
