import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { httpGateway } from '../runtime/http.mjs'
import {
  maxBody, maxMetadata, maxPacket, maxPart, maxParts, methods, network, pack, partLength, responseParts, unpack,
} from '../runtime/http-protocol.mjs'

function stream(...chunks) {
  return new ReadableStream({ start(controller) {
    for (const chunk of chunks) controller.enqueue(chunk)
    controller.close()
  } })
}
const collect = (...chunks) => Array.fromAsync(responseParts(stream(...chunks)))

test('wire budgets use UTF-8 lengths, preserve byte views and distinguish truncation from overflow', () => {
  assert.deepEqual([maxBody, maxMetadata, maxPacket, maxPart, maxParts], [4194304, 65536, 4259844, 65536, 16384])
  assert.deepEqual([...methods], 'GET HEAD POST PUT DELETE PATCH OPTIONS PROPFIND PROPPATCH MKCOL COPY MOVE LOCK UNLOCK REPORT SEARCH'.split(' '))
  const meta = { x: 'é'.repeat((maxMetadata - 8) / 2) }
  const body = new Uint8Array(maxBody).fill(255)
  const packet = pack(meta, body)
  assert.equal(packet.length, maxPacket)
  assert.deepEqual([...packet.subarray(0, 4)], [0, 1, 0, 0])
  const container = new Uint8Array(maxPacket + 20)
  container.set(packet, 11)
  const result = unpack(container.subarray(11, 11 + maxPacket))
  assert.equal(result.x, meta.x)
  assert.deepEqual(result.body, body)
  assert.equal(result.body.buffer, container.buffer)
  assert.throws(() => pack({ x: meta.x + 'a' }), RangeError)
  assert.throws(() => pack({}, new Uint8Array(maxBody + 1)), RangeError)
  assert.throws(() => unpack(Uint8Array.of(1, 2)), /Missing/)
  assert.throws(() => unpack(partLength(-1)), /Truncated/)
  const bad = new Uint8Array(maxMetadata + 5)
  bad.set(partLength(maxMetadata + 1))
  assert.throws(() => unpack(bad), RangeError)
  assert.throws(() => unpack(Uint8Array.of(0, 0, 0, 1, 255)), TypeError)
  assert.equal(unpack(pack({ x: 'ok' })).x, 'ok')
})

test('independent stream cursors handle every split point, empty reads, signed errors and early close', async () => {
  const meta = { status: 201, headers: { name: 'é' } }
  const head = pack(meta)
  const wire = Uint8Array.from([...head, ...partLength(3), 1, 0, 255, ...partLength(-1005)])
  await Promise.all(Array.from({ length: wire.length + 1 }, async (_, i) => {
    const chunks = [wire.subarray(0, i), new Uint8Array(), wire.subarray(i)]
    assert.deepEqual(await collect(...chunks), [meta, { body: Uint8Array.of(1, 0, 255) }, { error: -1005 }])
  }))
  assert.deepEqual(await collect(head, partLength(-2147483648)), [meta, { error: -2147483648 }])
  assert.deepEqual(await collect(head, partLength(0)), [meta])
  let cancelled = 0
  const source = new ReadableStream({ start(c) { c.enqueue(head) }, cancel() { cancelled++ } })
  const records = responseParts(source)
  assert.deepEqual((await records.next()).value, meta)
  await records.return()
  assert.equal(source.locked, false)
  assert.equal(cancelled, 1)
})

test('stream framing rejects malformed metadata and excess data before reading a payload', async () => {
  const head = pack({ status: 200 })
  for (const n of [0, -1, maxMetadata + 1]) await assert.rejects(collect(partLength(n)), /metadata length/)
  await assert.rejects(collect(partLength(2), Uint8Array.of(123)), /Truncated/)
  await assert.rejects(collect(head, partLength(3), Uint8Array.of(1, 2)), /Truncated/)
  await assert.rejects(collect(head, partLength(maxPart + 1)), /exceeds/)
  const body = new Uint8Array(maxPart)
  const chunks = Array.from({ length: maxBody / maxPart }, () => [partLength(maxPart), body]).flat()
  assert.equal((await collect(head, ...chunks, partLength(0))).length, 1 + maxBody / maxPart)
  await assert.rejects(collect(head, ...chunks, partLength(1)), /exceeds/)
  const many = new Uint8Array(maxParts * 5 + 4)
  for (let i = 3; i < many.length; i += 5) many[i] = 1
  await assert.rejects(collect(head, many), /exceeds/)
})

test('gateway capacity is instance-local and released after malformed packets without a socket', async () => {
  const gateway = httpGateway({ port: 0, allow: '' })
  function submit(target, headers = {}) {
    const req = Object.assign(new PassThrough(), { method: 'POST', url: '/api/http', headers: {
      host: 'local.invalid', origin: 'http://local.invalid', 'sec-fetch-site': 'same-origin',
      'content-type': 'application/octet-stream', 'x-web-sim-runtime': 'http', ...headers,
    } })
    const res = Object.assign(new EventEmitter(), {
      status: 200, setHeader() {}, writeHead(status) { this.status = status; return this },
      end(packet) { this.result = packet ? unpack(packet).error : this.status },
    })
    return { req, result: target(req, res).then(() => res.result) }
  }
  const held = Array.from({ length: 32 }, () => submit(gateway))
  try {
    assert.equal(await submit(gateway, { origin: 'null', 'content-length': maxPacket + 1 }).result, 403)
    assert.equal(await submit(gateway, { 'content-length': maxPacket + 1 }).result, 413)
    assert.equal(await submit(gateway).result, 503)
    const second = submit(httpGateway({ port: 0, allow: '' }))
    second.req.end()
    assert.equal(await second.result, -1000)
  } finally {
    for (const { req } of held) req.end()
    for (const { result } of held) assert.equal(await result, -1000)
  }
  const next = submit(gateway)
  next.req.end()
  assert.equal(await next.result, -1000)
})

test('Oil keeps address, header, error and timeout decisions independent of host I/O', () => {
  for (const host of ['intranet', 'name.local', 'name.localhost', 'name.internal', 'name.onion']) {
    assert.equal(network.host_error(host, false, false), -1022)
    assert.equal(network.host_error(host, false, true), 0)
  }
  assert.equal(network.host_error('host.invalid', false, true), -1003)
  assert.equal(network.address_allowed('loopback', '127.0.0.1', false, true, true, false), false)
  assert.equal(network.address_allowed('private', '10.0.0.1', false, true, false, true), true)
  assert.equal(network.address_allowed('private', '10.0.0.1', false, true, true, true), false)
  assert.equal(network.address_allowed('linkLocal', 'fe80::1', false, true, false, false), false)
  assert.equal(network.address_allowed('unicast', '168.63.129.16', true, true, false, false), false)
  for (const key of ['host', 'proxy-custom', 'sec-site', 'x-forwarded-for', 'x-web-sim-id', 'via', 'upgrade'])
    assert.equal(network.guest_header(key), false)
  assert.equal(network.guest_header('content-type'), true)
  assert.equal(network.response_coding('GET', 304, 'gzip', maxBody + 1), '')
  assert.equal(network.response_coding('GET', 204, 'br', maxBody + 1), '')
  assert.equal(network.response_coding('GET', 200, 'br', maxBody + 1), 'oversize')
  for (const [code, expected] of Object.entries({
    ENOTFOUND: -1003, EAI_AGAIN: -1003, ETIMEDOUT: -1001, ABORT_ERR: -1001,
    ERR_STREAM_PREMATURE_CLOSE: -1005, EPIPE: -1005, ERR_TLS_CERT_ALTNAME_INVALID: -1200,
    Z_DATA_ERROR: -1016, OTHER: -1004,
  })) assert.equal(network.server_error(code, false, false), expected)
  assert.deepEqual([0, 1, 120001].map(n => network.deadline(n)), [60000, 1, 120000])
  assert.equal(network.client_error(true, true, true), -1001)
  assert.equal(network.client_error(false, true, true), -999)
})
