import { WebSocket } from 'ws'
import makeStudioAgentClient from '../../runtime/wasm/studio-agent-client.mjs'
import { address, readConnection } from './connection.mjs'
import { commandTimeout, parseRequest, requestBytes, responseBytes } from './protocol.mjs'

const core = makeStudioAgentClient({})

export async function request(method, params = {}, {
  tab, signal, port = Number(process.env.STUDIO_PORT || 4180), stateDir = process.env.STUDIO_AGENT_DIR,
  timeoutMs = commandTimeout(method) + 5000,
} = {}) {
  signal?.throwIfAborted()
  const body = JSON.stringify(parseRequest({ method, params, tab }))
  if (Buffer.byteLength(body) > requestBytes) throw new Error(core.client_error('too_large'))
  const location = address({ port, stateDir })
  const offline = new Error(core.offline_error(location.host))
  let credentials
  try {
    credentials = readConnection(location)
    process.kill(credentials.pid, 0)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') throw offline
    throw error
  }

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(core.ws_url(location.port), {
      headers: { Authorization: core.authorization(credentials.token) },
      handshakeTimeout: 5000, maxPayload: responseBytes, perMessageDeflate: false,
    })
    const abort = () => finish(signal.reason)
    const timer = setTimeout(() => finish(new Error(core.client_error('timeout'))), timeoutMs)
    function finish(error, result) {
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(result)
      if (socket.readyState < WebSocket.CLOSING) socket.terminate()
    }
    signal?.addEventListener('abort', abort, { once: true })
    socket.on('error', () => finish(offline))
    socket.once('close', () => finish(new Error(core.client_error('disconnected'))))
    socket.once('open', () => socket.send(body))
    socket.once('message', (data, binary) => {
      let reply
      try { if (!binary) reply = JSON.parse(data) } catch { /* Invalid reply below. */ }
      if (typeof reply?.error === 'string') finish(new Error(reply.error))
      else if (reply && Object.hasOwn(reply, 'result')) finish(null, reply.result)
      else finish(new Error(core.client_error('invalid_reply')))
    })
  })
}
