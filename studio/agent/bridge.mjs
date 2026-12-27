import { randomBytes, timingSafeEqual } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import { address, publishConnection } from './connection.mjs'
import { commandTimeout, parseRequest, requestBytes, responseBytes, validateResult } from './protocol.mjs'
import makeStudioAgentBridge from '../../runtime/wasm/studio-agent-bridge.mjs'

const core = makeStudioAgentBridge({})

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
      let encoded
      try { encoded = JSON.stringify(reply) } catch { throw new Error() }
      if (typeof encoded !== 'string') throw new Error()
      if (!tab.name) {
        const name = core.ready_name(encoded)
        if (!name) throw new Error()
        clearTimeout(timer)
        tab.name = name
        tabs.set(tab.id, tab)
        return
      }
      if (!core.valid_reply(encoded)) throw new Error()
      const finish = tab.pending.get(reply.id)
      if (finish) {
        const message = 'error' in reply ? new Error(core.failure_message(typeof reply.error === 'string' ? reply.error : '')) : null
        finish(message, reply.result)
      }
    } catch { socket.terminate() }
  })
}

async function callTab(tab, method, params, signal) {
  const result = await new Promise((resolve, reject) => {
    signal.throwIfAborted()
    if (tab.socket.readyState !== WebSocket.OPEN) throw new Error(core.tab_disconnected_error())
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
    const paramsJson = JSON.stringify(params)
    const body = core.browser_request(key, method, typeof paramsJson === 'string' ? paramsJson : 'null')
    tab.socket.send(body, error => { if (error) finish(error) })
  })
  return validateResult(method, result)
}

function selectTab(tabs, tab) {
  if (tab === undefined) {
    const error = core.select_tab_error(false, tabs.size)
    if (error) throw new Error(error)
    return tabs.values().next().value
  }
  const target = tabs.get(tab)
  if (!target) throw new Error(core.select_tab_error(true, tabs.size))
  return target
}

async function dispatch(tabs, { method, params, tab }, signal) {
  const action = core.action_for(method)
  if (action === 'local') return { tabs: Array.from(tabs.values(), ({ id, name }) => ({ id, name })) }
  const target = selectTab(tabs, tab)
  if (action !== 'write') return callTab(target, method, params, signal)

  // Preflight against this exact tab. The editor must check expected again at
  // mutation time, since a user can edit between the two messages.
  const route = core.route(method, tab !== undefined, tabs.size, target.writes.has(params.path))
  if (route === 'write_busy') throw new Error(core.write_busy_error())
  target.writes.add(params.path)
  try {
    const current = await callTab(target, 'read', { path: params.path }, signal)
    if (current.sha256 !== params.expected) throw new Error(core.source_changed_error())
    if (selectTab(tabs, tab) !== target) throw new Error(core.tab_changed_error())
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
      const resultJson = JSON.stringify(result)
      payload = typeof resultJson === 'string' ? core.result_response(resultJson) : core.empty_response()
    } catch (error) {
      payload = core.error_response(error && typeof error.message === 'string' ? error.message : '')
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
