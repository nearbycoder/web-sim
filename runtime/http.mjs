import { lookup } from 'node:dns/promises'
import { once } from 'node:events'
import { request as http, validateHeaderName, validateHeaderValue } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { networkInterfaces } from 'node:os'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import ipaddr from 'ipaddr.js'
import { maxBody, maxPacket, maxPart, maxParts, methods, pack, partLength, unpack } from './http-protocol.mjs'

const reserved = /^(?:host|connection|content-length|accept-encoding|expect|keep-alive|te|trailer|transfer-encoding|upgrade|forwarded|via|origin|referer)$|^(?:proxy-|sec-|x-forwarded-|x-web-sim-)/i
const privateRanges = new Set(['private', 'loopback', 'uniqueLocal'])
const codings = new Map([['gzip', createGunzip], ['deflate', createInflate], ['br', createBrotliDecompress]])
const fail = code => { throw Object.assign(new Error('Guest HTTP failure'), { guestCode: code }) }

function errorCode(error) {
  if (error.guestCode) return error.guestCode
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(error.code)) return -1003
  if (['ETIMEDOUT', 'ABORT_ERR'].includes(error.code)) return -1001
  if (['ECONNRESET', 'EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) return -1005
  if (/TLS|CERT|SSL/.test(error.code)) return -1200
  if (/^Z_/.test(error.code)) return -1016
  if (error instanceof RangeError) return -1021
  if (error instanceof TypeError || error instanceof SyntaxError) return -1000
  return -1004
}

function allowedOrigins(list) {
  const origins = new Set()
  for (const item of list.split(',').map(x => x.trim()).filter(Boolean)) {
    const url = new URL(item)
    if (!['http:', 'https:'].includes(url.protocol) || url.href !== url.origin + '/')
      throw new Error('WEB_SIM_HTTP_ORIGINS must list HTTP(S) origins only')
    origins.add(url.origin)
  }
  return origins
}

// Resolve once per hop. The socket uses this checked address, while the URL's
// actual hostname remains in Host, SNI and TLS certificate validation.
async function destination(url, origins, port) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(-1002)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const allowed = origins.has(url.origin)
  const name = host.replace(/\.$/, '')
  if (/(?:^|\.)invalid$/i.test(name)) fail(-1003)
  const family = isIP(host)
  if (!family && !allowed && (!name.includes('.') || /\.(?:localhost|local|internal|onion)$/i.test(name))) fail(-1022)
  const addresses = family ? [{ address: host, family }] : await lookup(host, { all: true, order: 'ipv4first' })
  if (!addresses.length) fail(-1003)
  for (const { address } of addresses) {
    const ip = ipaddr.process(address)
    const range = ip.range()
    if (range === 'unicast' && (ip.kind() === 'ipv4' || ip.match(ipaddr.parse('2000::'), 3))) {
      if (ip.toString() === '168.63.129.16') fail(-1022)
      continue
    }
    if (!allowed || !privateRanges.has(range)) fail(-1022)
    const targetPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
    if (targetPort === port && (range === 'loopback' || Object.values(networkInterfaces()).flat()
      .some(local => local.address === address))) fail(-1022)
  }
  return addresses[0]
}

function outgoingHeaders(headers, size) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) fail(-1000)
  const result = Object.create(null)
  for (const [name, value] of Object.entries(headers)) {
    if (reserved.test(name)) continue
    if (typeof value !== 'string') fail(-1000)
    validateHeaderName(name)
    validateHeaderValue(name, value)
    result[name.toLowerCase()] = value
  }
  if (size) result['content-length'] = String(size)
  result['accept-encoding'] = 'gzip, deflate, br'
  return result
}

async function readBounded(stream, limit, decoder, deliver) {
  const chunks = []
  async function* bounded(source) {
    let length = 0
    for await (const chunk of source) {
      length += chunk.length
      if (length > limit) fail(-1021)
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
  const target = await destination(url, origins, port)
  const request = url.protocol === 'https:' ? https : http
  const response = await new Promise((resolve, reject) => {
    const upstream = request(url, {
      method, headers: outgoingHeaders(headers, body.length), signal,
      agent: false, rejectUnauthorized: true, family: target.family,
      lookup: (_name, options, done) => options.all ? done(null, [target]) : done(null, target.address, target.family),
    }, resolve)
    upstream.on('error', reject)
    upstream.on('upgrade', (_res, socket) => {
      socket.destroy()
      reject(new Error('HTTP upgrades are unsupported'))
    })
    upstream.end(body)
  })
  const { 'set-cookie': cookies, ...fields } = response.headers
  const status = response.statusCode
  const coding = fields['content-encoding']?.toLowerCase()
  const hasBody = method !== 'HEAD' && status !== 204 && status !== 304
  const decoder = hasBody && codings.get(coding)
  if (hasBody && Number(fields['content-length']) > maxBody) {
    response.destroy()
    fail(-1021)
  }
  if (decoder) {
    delete fields['content-encoding']
    delete fields['content-length']
  }
  delete fields['transfer-encoding']
  delete fields.connection
  delete fields['keep-alive']
  if (stream === true) {
    let count = 0
    const write = async chunk => {
      signal.throwIfAborted()
      if (!res.write(chunk)) await once(res, 'drain', { signal })
    }
    try {
      const head = pack({ status, headers: fields, cookies })
      res.setHeader('X-Web-Sim-Stream', '1')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      await write(head)
      await readBounded(response, maxBody, decoder, async chunk => {
        for (let i = 0; i < chunk.length; i += maxPart) {
          if (++count > maxParts) fail(-1021)
          const data = chunk.subarray(i, i + maxPart)
          await write(partLength(data.length))
          await write(data)
        }
      })
    } finally { response.destroy() }
    return partLength(0)
  }
  const bytes = await readBounded(response, maxBody, decoder)
  if (decoder) fields['content-length'] = String(bytes.length)
  return pack({ status, headers: fields, cookies }, bytes)
}

export function httpGateway({ port, allow = process.env.WEB_SIM_HTTP_ORIGINS ?? '' }) {
  const origins = allowedOrigins(allow)
  let pending = 0
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Type', 'application/octet-stream')
    if (req.method !== 'POST' || req.url !== '/api/http' ||
        req.headers.origin !== 'http://' + req.headers.host || req.headers['sec-fetch-site'] !== 'same-origin' ||
        req.headers['x-web-sim-runtime'] !== 'http' || req.headers['content-type'] !== 'application/octet-stream')
      return res.writeHead(403).end()
    if (Number(req.headers['content-length']) > maxPacket) return res.writeHead(413).end()
    if (pending >= 32) return res.writeHead(503).end()
    pending++
    const controller = new AbortController()
    res.once('close', () => controller.abort())
    const timeout = setTimeout(() => controller.abort(), 120000)
    try {
      const packet = await readBounded(req, maxPacket)
      res.end(await send(unpack(packet), origins, port, controller.signal, res))
    } catch (error) {
      // Error messages can contain URLs, header values or other guest data.
      if (!res.destroyed) res.end(res.headersSent ? partLength(errorCode(error)) : pack({ error: errorCode(error) }))
    } finally {
      clearTimeout(timeout)
      pending--
    }
  }
}
