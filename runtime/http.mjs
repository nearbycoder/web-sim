import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { request as http, validateHeaderName, validateHeaderValue } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import ipaddr from 'ipaddr.js'
import { maxBody, maxPacket, methods, network, networkCall, networkValue, pack, parseUrl, partLength, unpack } from './http-protocol.mjs'

const globalV6 = ipaddr.parse('2000::')
const contentLength = headers => Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.ceil(Number(headers['content-length']) || 0)))
const codings = new Map([['gzip', createGunzip], ['deflate', createInflate], ['br', createBrotliDecompress]])
const fail = code => { throw Object.assign(new Error('Guest HTTP failure'), { guestCode: code }) }
const headerHost = { check(name, value) { validateHeaderName(name); validateHeaderValue(name, value) }, ip: isIP }
const errorCode = error => error.guestCode || network.server_error(String(error.code || ''), error instanceof RangeError,
  error instanceof TypeError || error instanceof SyntaxError)

const gatewayProfiles = {
  normal: { latencyMs: 0, kbps: 0, offline: false },
  lte: { latencyMs: 50, kbps: 12000, offline: false },
  '3g': { latencyMs: 150, kbps: 780, offline: false },
  edge: { latencyMs: 400, kbps: 240, offline: false },
  lossy: { latencyMs: 200, kbps: 1500, offline: false },
  offline: { latencyMs: 0, kbps: 0, offline: true },
}

function resolveShaping(req, condition) {
  const base = typeof condition === 'function' ? condition(req) : (condition || {})
  const headerProfile = typeof req.headers['x-web-sim-network-profile'] === 'string'
    ? req.headers['x-web-sim-network-profile'].toLowerCase() : undefined
  const profileName = headerProfile && Object.hasOwn(gatewayProfiles, headerProfile)
    ? headerProfile : (typeof base.networkProfile === 'string' && Object.hasOwn(gatewayProfiles, base.networkProfile) ? base.networkProfile : 'normal')
  const profile = gatewayProfiles[profileName]
  const rawLatency = Number(req.headers['x-web-sim-latency-ms'] ?? base.latencyMs)
  const rawKbps = Number(req.headers['x-web-sim-kbps'] ?? base.kbps)
  const latencyMs = Number.isFinite(rawLatency) && rawLatency > 0 ? Math.min(10000, Math.round(rawLatency)) : profile.latencyMs
  const kbps = Number.isFinite(rawKbps) && rawKbps > 0 ? Math.min(1000000, Math.round(rawKbps)) : profile.kbps
  const offline = base.online === false || base.airplane === true || profile.offline
  return { latencyMs, kbps, offline }
}

function waitAbortable(ms, signal) {
  if (!(ms > 0)) return Promise.resolve()
  if (signal?.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { guestCode: -999 }))
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error('Aborted'), { guestCode: -999 }))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

// Resolve once per hop. The socket uses this checked address, while the URL's
// actual hostname remains in Host, SNI and TLS certificate validation.
async function destination(url, origins, port) {
  const info = networkValue((u, o, h) => network.prepare_destination(u, o, port, h), url, origins, headerHost)
  if (info.error) fail(info.error)
  const addresses = info.family ? [{ address: info.host, family: info.family }] : await lookup(info.host, { all: true, order: 'ipv4first' })
  if (!addresses.length) fail(-1003)
  const interfaces = info.samePort && info.allowed ? Object.values(networkInterfaces()).flat() : []
  for (const { address } of addresses) {
    const ip = ipaddr.process(address)
    const global = ip.kind() === 'ipv4' || ip.match(globalV6, 3)
    if (!network.address_allowed(ip.range(), ip.toString(), global, info.allowed, info.samePort,
        interfaces.some(local => local.address === address))) fail(-1022)
  }
  return addresses[0]
}

// Parse the canonical WHATWG URL through the pure-Blood wire codec. Return
// its request-target only when the parsed scheme, host and path agree exactly
// with Node's URL so URL edge cases keep their standard semantics.
function wireTarget(url) {
  const parsed = parseUrl(url.href)
  if (!parsed || !parsed.authority || parsed.userinfo) return null
  if (parsed.scheme + ':' !== url.protocol || parsed.host !== url.hostname) return null
  const path = parsed.path + (parsed.query ? '?' + parsed.query : '')
  return path === url.pathname + url.search ? { secure: parsed.scheme === 'https', path } : null
}

async function readBounded(stream, limit, decoder, deliver) {
  const chunks = []
  async function* bounded(source) {
    let length = 0
    for await (const chunk of source) {
      if ((length += chunk.length) > limit) fail(-1021)
      yield chunk
    }
  }
  async function collect(source) {
    for await (const chunk of bounded(source)) {
      if (deliver) await deliver(chunk)
      else chunks.push(chunk)
    }
  }
  if (decoder) await pipeline(stream, bounded, decoder(), collect)
  else await collect(stream)
  return Buffer.concat(chunks)
}

async function send({ url: value, method, headers, body, stream }, origins, port, signal, res) {
  if (typeof value !== 'string' || !methods.has(method)) fail(-1002)
  const url = new URL(value)
  const wire = wireTarget(url)
  const target = await destination(url, origins, port)
  const validObj = !!headers && typeof headers === 'object' && !Array.isArray(headers)
  const outgoing = networkValue((h, x) => network.outgoing_headers(h, validObj, body.length, x), headers, headerHost)
  if (!outgoing) fail(-1000)
  const response = await new Promise((resolve, reject) => {
    const secure = wire ? wire.secure : url.protocol === 'https:'
    const upstream = (secure ? https : http)(url, {
      method, headers: outgoing, signal, agent: false, rejectUnauthorized: true, family: target.family,
      ...(wire ? { path: wire.path } : {}),
      lookup: (_name, options, done) => options.all ? done(null, [target]) : done(null, target.address, target.family),
    }, resolve)
    upstream.on('error', reject)
    upstream.on('upgrade', (_res, socket) => { socket.destroy(); reject(new Error('HTTP upgrades are unsupported')) })
    upstream.end(body)
  })
  const status = response.statusCode, cookies = response.headers['set-cookie']
  const coding = network.response_coding(method, status, response.headers['content-encoding']?.toLowerCase() || '',
    contentLength(response.headers))
  if (coding === 'oversize') { response.destroy(); fail(-1021) }
  const decoder = codings.get(coding)
  const fields = networkValue(h => network.response_fields(h, !!decoder), response.headers)
  if (stream === true) {
    let cursor = 0
    const write = async chunk => { signal.throwIfAborted(); if (!res.write(chunk)) await once(res, 'drain', { signal }) }
    try {
      const head = pack({ status, headers: fields, cookies })
      res.setHeader('X-Web-Sim-Stream', '1')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      await write(head)
      await readBounded(response, maxBody, decoder, async chunk => {
        for (let i = 0; i < chunk.length;) {
          const n = network.chunk_length(chunk.length - i)
          if (!(cursor = network.stream_part(cursor, n))) fail(-1021)
          await write(partLength(n))
          await write(chunk.subarray(i, i + n))
          i += n
        }
      })
    } finally { response.destroy() }
    return partLength(0)
  }
  const bytes = await readBounded(response, maxBody, decoder)
  if (decoder) fields['content-length'] = String(bytes.length)
  return pack({ status, headers: fields, cookies }, bytes)
}

export function httpGateway({ port, allow = process.env.WEB_SIM_HTTP_ORIGINS ?? '', condition } = {}) {
  const origins = networkValue(network.allowed_origins, allow)
  const gateway = {}
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', network.gateway_type())
    const status = networkCall((gate, request) => network.gateway_admission(gate, request, contentLength(req.headers)),
      gateway, req)
    if (status) return res.writeHead(status).end()
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const timeout = setTimeout(() => controller.abort(), network.gateway_timeout())
    try {
      const shaping = resolveShaping(req, condition)
      if (shaping.offline) fail(-1009)
      if (shaping.latencyMs > 0) await waitAbortable(shaping.latencyMs, controller.signal)
      const result = await send(unpack(await readBounded(req, maxPacket)), origins, port, controller.signal, res)
      if (shaping.kbps > 0 && result?.byteLength) {
        const delayMs = Math.min(10000, Math.round((result.byteLength * 8) / shaping.kbps))
        await waitAbortable(delayMs, controller.signal)
      }
      res.end(result)
    } catch (error) {
      // Error messages can contain URLs, header values or other guest data.
      if (!res.destroyed) res.end(res.headersSent ? partLength(errorCode(error)) : pack({ error: errorCode(error) }))
    } finally {
      clearTimeout(timeout)
      networkCall(network.gateway_release, gateway)
    }
  }
}
