import path from 'node:path'

import { ROOT } from '../../server/config.mjs'
import { holdsRoot } from '../../server/workspace.mjs'
import { ensureBridge, origin } from './bridge.mjs'

export const instructions = [
  'Use html_open to open the side HTML editor (a live page preview where the user can click elements, edit text in place, and quote elements to you).',
  'When the user’s message contains a selection reference like ‹site/index.html:12-14›, including a reference labeled Ⓗ 网页选区 or Ⓗ Selection, call html_selection with that ref to retrieve the exact passage.',
  'If the label has no visible reference, call html_selection without a ref and use the pending passage that matches the user’s request.',
  'Quotes carry the element\'s source markup and line range; a selector attribute appears when the element was drawn by a page script and has no source of its own.',
  'After editing an HTML file the user has open, call html_locate with the changed line range, a CSS selector, or visible text so they can see the change.',
].join(' ')

const string = (description) => ({ type: 'string', description, minLength: 1 })
export const tools = [
  {
    name: 'html_open',
    description: 'Bring the editor to this workspace and open an HTML file (.html or .htm) or the editor itself. Returns a browser link.',
    inputSchema: {
      type: 'object',
      properties: {
        path: string('An absolute or workspace-relative path.'),
        line: { type: 'integer', minimum: 1, description: 'Line to highlight, counting from 1.' },
        create: { type: 'boolean', description: 'Create the requested file if it is missing.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'html_locate',
    description: 'Show and flash an element in the editor\'s page preview. Provide a line range in the source, a CSS selector, visible text, or several.',
    inputSchema: {
      type: 'object',
      properties: {
        path: string('An absolute or workspace-relative path.'),
        text: { type: 'string', description: 'Visible text on the page, or a verbatim source excerpt.' },
        selector: string('A CSS selector for the element, e.g. "main > section:nth-of-type(2) h2".'),
        lines: string('Line or range, e.g. "12" or "12-14".'),
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'html_status',
    description: 'Report bridge availability, workspace, current file, connected editors and pending selections.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'html_selection',
    description: 'Retrieve an exact editor selection by reference, or read the pending selection quotes for this workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: string('The quoted reference, e.g. ‹site/index.html:12-14›.'),
        take: { type: 'boolean', default: true, description: 'Set false to peek at pending selections without marking them delivered.' },
      },
      additionalProperties: false,
    },
  },
]

// The harness on the other end, as it named itself at initialize: passed to the editor
// page so its color scheme can follow the app it sits in.
let client = ''
export function setClient(name) {
  client = typeof name === 'string' ? name.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40) : ''
}

// The T3 Code thread this server works for, when T3 runs the harness (T3 names it in
// the environment). The editor sends quotes straight to that thread. A Claude Code that
// T3 did not start (a terminal inside T3) is not that thread.
export function t3ThreadFrom(env = process.env) {
  const id = env.T3CODE_THREAD_ID
  if (env.CLAUDE_CODE_ENTRYPOINT && env.CLAUDE_CODE_ENTRYPOINT !== 't3-code') return ''
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%~-]{0,511}$/.test(id) ? id : ''
}

const text = (value) => ({ type: 'text', text: value })
const result = (value) => ({ content: [text(value)] })
const scoped = (url, params = {}) => url + '?' + new URLSearchParams({ root: ROOT, ...params })
const getState = (request) => request(scoped('/api/state'))
const workspacePath = (file) => /^~(?=$|\/)/.test(file) ? file : path.resolve(ROOT, file)

async function open(request, { path: file, line, create }) {
  if (create && !file) throw new Error('path is required when creating a file')
  let state = await getState(request)
  if (!holdsRoot(ROOT, state.root)) {
    await request('/api/root', { root: ROOT, clearCurrent: true })
    state = await getState(request)
  }
  const lines = line === undefined ? undefined : String(line)
  const opened = file && await request('/api/current', { path: workspacePath(file), create })
  const target = opened?.path || state.current
  if (lines) {
    if (!target) throw new Error('path is required to highlight a line when no file is open')
    await request('/api/locate', { path: target, lines })
  }
  const { ticket } = await request('/api/open-link', {})
  const url = new URL(origin)
  url.searchParams.set('t', ticket)
  if (opened || lines) url.searchParams.set('file', target)
  if (lines) url.searchParams.set('lines', lines)
  if (client) url.searchParams.set('harness', client)
  const thread = t3ThreadFrom()
  if (thread) url.searchParams.set('thread', thread)
  // In a T3 Code thread, its own preview browser is where Send reaches the thread.
  const where = thread
    ? "Open this URL in T3 Code’s preview browser with the t3-code preview_open tool (show the link to the user if that tool is missing)."
    : "Open this URL in the harness’s built-in browser or preview pane if available. Otherwise, show the link to the user."
  return result(`${url}\n${where}`)
}

async function locate(request, { path: file, text, lines, selector }) {
  const state = await getState(request)
  if (!holdsRoot(ROOT, state.root)) throw new Error(`The editor is in use in ${state.root}. Ask the user before moving it here with html_open.`)
  const target = await request('/api/locate', { path: workspacePath(file), text, lines, selector })
  return result(`Shown in the editor: ${target.rel}`)
}

async function status(request) {
  const { root, current, editors, pending, composer } = await getState(request)
  return result(JSON.stringify({ up: true, root, current, editors, pending, composer }))
}

// Matches the Claude mod’s prompt formatter. The instruction follows the quote.
const attr = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

function formatQuote(quote) {
  const attributes = [`source="${attr(quote.source)}"`]
  if (quote.heading) attributes.push(`heading="${attr(quote.heading)}"`)
  if (quote.selector) attributes.push(`selector="${attr(quote.selector)}"`)
  if (quote.lines) attributes.push(`lines="${attr(quote.lines)}"`)
  const excerpt = quote.text.replace(/<\/selection_quote>/g, '&lt;/selection_quote>')
  return `<selection_quote ${attributes.join(' ')}>\n${excerpt}\n</selection_quote>\n${quote.prompt}`
}

async function selection(request, { ref, take = true }) {
  if (ref) {
    const bare = ref.trim().replace(/^Ⓗ\s*(?:网页选区|Selection)\s*:?\s*/i, '')
    const wrapped = bare.startsWith('‹') && bare.endsWith('›')
    const reference = wrapped ? bare : (bare.match(/‹[^›]+›/)?.[0] ?? (bare && `‹${bare}›`))
    if (reference) {
      const { quote } = await request(scoped('/api/quote', { ref: reference }))
      return result(formatQuote(quote))
    }
  }
  const { quotes } = take
    ? await request('/api/quotes/take', { root: ROOT })
    : await request(scoped('/api/quotes/pending'))
  return quotes.length ? { content: quotes.map((quote) => text(formatQuote(quote))) } : result('No pending selection quotes for this workspace.')
}

const handlers = { html_open: open, html_locate: locate, html_status: status, html_selection: selection }

function validate(args, schema) {
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(args, key)) throw new Error(`${key} is required`)
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new Error(`Unknown argument: ${key}`)
    const { type, minLength, minimum } = schema.properties[key]
    if (type === 'integer') {
      if (!Number.isSafeInteger(value) || value < minimum) throw new Error(`${key} must be a positive integer`)
    } else if (typeof value !== type || (minLength && !value.trim())) {
      throw new Error(`${key} must be a ${minLength ? 'non-empty ' : ''}${type}`)
    }
  }
}

export async function callTool(tool, args) {
  try {
    validate(args, tool.inputSchema)
  } catch (error) {
    return { ...result(error.message), isError: true }
  }
  try {
    return await handlers[tool.name](await ensureBridge(), args)
  } catch (error) {
    if (tool.name === 'html_status') {
      return result(JSON.stringify({
        up: false, root: null, current: null, editors: 0, pending: 0, composer: false, error: error.message,
      }))
    }
    return { ...result(error.message), isError: true }
  }
}
