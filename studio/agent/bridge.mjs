import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { address, publishConnection } from './connection.mjs'
import { commandTimeout, parseRequest, requestBytes, responseBytes, validateResult } from './protocol.mjs'

const id = () => randomBytes(8).toString('hex')
const server = maxPayload => new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload, closeTimeout: 1000 })

function message(data, binary) {
  if (!binary) {
    try { return JSON.parse(data) } catch { /* Do not echo source text. */ }
  }
  throw new Error('Expected a JSON text message.')
}

// Replies are scoped to one connection. A late reply after cancellation or
// timeout cannot satisfy a request on a different tab, even after reconnect.
function connectTab(socket, tabs) {
  const tab = { id: id(), socket, pending: new Map(), writes: new Set() }
  const timer = setTimeout(() => socket.terminate(), 5000)
  socket.on('error', () => socket.terminate())
  socket.once('close', () => {
    clearTimeout(timer)
    tabs.delete(tab.id)
    for (const finish of tab.pending.values()) finish(new Error('Studio tab disconnected.'))
  })
  socket.on('message', (data, binary) => {
    try {
      const reply = message(data, binary)
      if (!tab.name) {
        if (reply?.type !== 'ready' || Object.keys(reply).length !== 2 ||
            typeof reply.name !== 'string' || !reply.name.trim() || reply.name.length > 128 ||
            /[\x00-\x1f\x7f]/.test(reply.name)) throw new Error()
        clearTimeout(timer)
        tab.name = reply.name
        tabs.set(tab.id, tab)
        return
      }
      if (typeof reply?.id !== 'string' || Object.keys(reply).length !== 2 ||
          !(Object.hasOwn(reply, 'result') || typeof reply.error === 'string')) throw new Error()
      const finish = tab.pending.get(reply.id)
      if (finish) finish('error' in reply ? new Error(reply.error || 'Studio request failed.') : null, reply.result)
    } catch { socket.terminate() }
  })
}

async function callTab(tab, method, params, signal) {
  const result = await new Promise((resolve, reject) => {
    signal.throwIfAborted()
    if (tab.socket.readyState !== WebSocket.OPEN) throw new Error('Studio tab disconnected.')
    const key = id()
    const abort = () => finish(signal.reason)
    function finish(error, value) {
      tab.pending.delete(key)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value)
    }
    signal.addEventListener('abort', abort, { once: true })
    tab.pending.set(key, finish)
    tab.socket.send(JSON.stringify({ id: key, method, params }), error => { if (error) finish(error) })
  })
  return validateResult(method, result)
}

function selectTab(tabs, tab) {
  if (tab === undefined && tabs.size > 1) throw new Error('Multiple Studio tabs are enabled. List tabs and specify a tab ID.')
  const target = tab === undefined ? tabs.values().next().value : tabs.get(tab)
  if (!target) throw new Error(tab ? 'Studio tab is no longer available.' : 'Enable agent access in a Studio tab first.')
  return target
}

async function dispatch(tabs, { method, params, tab }, signal) {
  if (method === 'tabs') return { tabs: Array.from(tabs.values(), ({ id, name }) => ({ id, name })) }
  const target = selectTab(tabs, tab)
  if (method !== 'write') return callTab(target, method, params, signal)

  // Preflight against this exact tab. The editor must check expected again at
  // mutation time, since a user can edit between the two messages.
  if (target.writes.has(params.path)) throw new Error('A write to this file is already in progress.')
  target.writes.add(params.path)
  try {
    const current = await callTab(target, 'read', { path: params.path }, signal)
    if (current.sha256 !== params.expected) throw new Error('Source changed. Read the file again before writing.')
    if (selectTab(tabs, tab) !== target) throw new Error('Studio tab changed. Read the file again before writing.')
    return await callTab(target, method, params, signal)
  } finally { target.writes.delete(params.path) }
}

// Each authenticated connection carries one command. Disconnecting drops
// its pending reply and prevents a write following a cancelled preflight.
function connectClient(socket, tabs) {
  const controller = new AbortController()
  let timer = setTimeout(() => socket.terminate(), 5000)
  socket.on('error', () => socket.terminate())
  socket.once('close', () => {
    clearTimeout(timer)
    controller.abort()
  })
  socket.once('message', async (data, binary) => {
    clearTimeout(timer)
    let payload
    try {
      const request = parseRequest(message(data, binary))
      timer = setTimeout(() => controller.abort(new Error('Studio tab timed out.')), commandTimeout(request.method))
      const result = await dispatch(tabs, request, controller.signal)
      payload = JSON.stringify({ result })
    } catch (error) {
      const detail = error.message.slice(0, 4096).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      payload = JSON.stringify({ error: detail || 'Studio request failed.' })
    } finally { clearTimeout(timer) }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload)
      socket.close()
    }
  })
}

export function agentBridge(options = {}) {
  const location = address(options)
  const credentials = publishConnection(location)
  const authorization = Buffer.from('Bearer ' + credentials.token)
  const tabs = new Map()
  const browser = server(responseBytes), cli = server(requestBytes)
  let closed = false
  return {
    upgrade(req, socket, head) {
      const { host, origin } = req.headers
      const browserHost = host === location.host || host === 'localhost:' + location.port
      if (closed || !browserHost || !['127.0.0.1', '::ffff:127.0.0.1'].includes(socket.remoteAddress)) {
        return socket.destroy()
      }
      if (req.url === '/studio/agent/browser' && origin === 'http://' + host && browser.clients.size < 16) {
        return browser.handleUpgrade(req, socket, head, ws => connectTab(ws, tabs))
      }
      if (req.url === '/studio/agent/cli' && host === location.host && origin === undefined && cli.clients.size < 32) {
        const supplied = Buffer.from(req.headers.authorization ?? '')
        if (supplied.length === authorization.length && timingSafeEqual(supplied, authorization)) {
          return cli.handleUpgrade(req, socket, head, ws => connectClient(ws, tabs))
        }
      }
      socket.destroy()
    },
    close() {
      if (closed) return
      closed = true
      for (const group of [browser, cli]) {
        for (const socket of group.clients) socket.terminate()
        group.close()
      }
      credentials.remove()
    },
  }
}
