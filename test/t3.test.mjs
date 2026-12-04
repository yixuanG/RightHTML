import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { sendToThread, threadMessage } from '../server/t3.mjs'

// A stand-in for execFile: `behave(child, cb)` decides what the CLI does.
const fake = (behave) => (_cli, _args, _opts, cb) => {
  const child = { stdin: new EventEmitter(), killed: '', kill(sig) { this.killed = sig } }
  child.stdin.end = () => {}
  setImmediate(() => behave(child, cb))
  return child
}

test('a CLI that never exits is killed at the deadline and the send fails', async () => {
  let child
  const run = fake((c) => { child = c })
  await assert.rejects(sendToThread('abc', 'hi', { cli: 't3', run, timeoutMs: 30 }), (e) => e.status === 504)
  assert.equal(child.killed, 'SIGKILL')
})

test('a CLI that exits cleanly without reading the message failed', async () => {
  const run = fake((c, cb) => {
    c.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
    cb(null, '', '')
  })
  await assert.rejects(sendToThread('abc', 'hi', { cli: 't3', run }), (e) => e.status === 502 && /EPIPE/.test(e.message))
})

test('a successful send resolves once', async () => {
  await sendToThread('abc', 'hi', { cli: 't3', run: fake((_c, cb) => cb(null, '', '')) })
})

test('a flag is never taken for a thread id', async () => {
  await assert.rejects(sendToThread('-rf', 'hi', { cli: 't3', run: fake(() => {}) }), (e) => e.status === 400)
})

test('a huge selection full of backtick runs is fenced past its longest run', () => {
  const text = '``` x '.repeat(110_000) + '`````'
  const m = threadMessage({ label: 'L', ref: '‹a›', text, prompt: '', fence: 'html' })
  assert.ok(m.startsWith('L ‹a›\n``````html\n'))
  assert.ok(m.endsWith('\n``````\n'))
})

test('a selector keeps its backticks in an inline code span', () => {
  const m = threadMessage({ label: 'L', ref: '‹a›', text: 'x', prompt: 'p', selector: '[title="`a`"]', fence: 'html' })
  assert.equal(m.split('\n')[0], 'L ‹a› · ``[title="`a`"]``')
  const edge = threadMessage({ label: 'L', ref: '‹a›', text: 'x', prompt: '', selector: '`a', fence: 'html' })
  assert.equal(edge.split('\n')[0], 'L ‹a› · `` `a ``')
})
