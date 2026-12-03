import { createInterface } from 'node:readline'

import { PRODUCT_SLUG, PRODUCT_VERSION } from '../../server/product.mjs'
import { callTool, instructions, setClient, tools } from './tools.mjs'

const version = '2025-06-18'
const supported = new Set([version, '2025-03-26', '2024-11-05'])
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const write = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const reply = (id, result) => ({ jsonrpc: '2.0', id, result })
const fail = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })

// The revisions before 2025-06-18 have JSON-RPC batches; that one took them out.
let negotiated = null
const batches = () => negotiated !== version

// One request in, its response out; nothing for a notification.
async function answer(request) {
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return fail(null, -32600, 'Invalid Request')
  }
  const { id, method, params } = request
  if (id === undefined) return // Includes notifications/initialized (no response).
  if (typeof id !== 'string' && typeof id !== 'number') return fail(null, -32600, 'Invalid Request ID')
  if (params !== undefined && !object(params)) return fail(id, -32602, 'Invalid params')

  switch (method) {
    case 'initialize':
      setClient(params?.clientInfo?.name)
      negotiated = supported.has(params?.protocolVersion) ? params.protocolVersion : version
      return reply(id, {
        protocolVersion: negotiated,
        capabilities: { tools: {} },
        serverInfo: { name: PRODUCT_SLUG, version: PRODUCT_VERSION },
        instructions,
      })
    case 'ping':
      return reply(id, {})
    case 'tools/list':
      return reply(id, { tools })
    case 'tools/call': {
      const tool = tools.find(({ name }) => name === params?.name)
      const args = params?.arguments
      if (!tool || (args !== undefined && !object(args))) return fail(id, -32602, 'Unknown tool or invalid arguments')
      return reply(id, await callTool(tool, args ?? {}))
    }
    default:
      return fail(id, -32601, 'Method not found')
  }
}

async function dispatch(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return write(fail(null, -32700, 'Parse error'))
  }
  if (!Array.isArray(message)) {
    const response = await answer(message)
    return response && write(response)
  }
  if (!batches() || !message.length) return write(fail(null, -32600, 'Invalid Request'))
  // In order, and one at a time: a batch may open with initialize.
  const responses = []
  for (const request of message) {
    const response = await answer(request)
    if (response) responses.push(response)
  }
  if (responses.length) write(responses)
}

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  if (line.trim()) await dispatch(line)
}
