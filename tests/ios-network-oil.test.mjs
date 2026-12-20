import assert from 'node:assert/strict'
import test from 'node:test'
import * as network from '../runtime/ios/network.mjs'
import { maxBody, network as wasm, networkValue, pack, unpack } from '../runtime/http-protocol.mjs'

// Use a synthetic register file and object table. No sockets, workers,
// browser storage or device state participate in these tests.
function fixture(options = {}, api = network) {
  let address = 0x10000, regs = {}, result
  const memory = new Map(), words = new Map()
  const g = {
    objects: new Map(), names: new Map(), workQueue: [], options,
    alloc(length) { const addr = address; address += length + 8; return addr },
    write(addr, data) { memory.set(addr, data.slice()) },
    read(addr, n) { return memory.get(addr).slice(0, n) },
    put(addr, v) { words.set(addr, v) },
    ptr(addr) { return words.get(addr) || 0 },
    string(addr) { return new TextDecoder().decode(memory.get(addr).subarray(0, -1)) },
    reg(i, value) {
      if (value !== undefined) { regs[i] = value; return }
      return BigInt.asUintN(64, BigInt(regs[i] ?? 0))
    },
    x(i) { return typeof regs[i] === 'function' ? regs[i] : Number(this.reg(i)) },
    ret(value) { result = value },
    object(name, value) { const id = this.alloc(64); this.objects.set(id, { name, value }); return id },
  }
  function run(args, fn) {
    const outer = [regs, result]
    regs = { ...args }
    result = undefined
    try { assert.equal(fn(), true); return result }
    finally { [regs, result] = outer }
  }
  const call = (name, ...args) => run(args, () => api.networkImport(g, '_' + name))
  const swift = (name, args) => run(args, () => api.networkImport(g, '_$s7Network' + name))
  const send = (id, selector, ...args) => run([id, 0, ...args], () => api.networkMessage(g, id, selector))
  const drain = () => { while (g.workQueue.length) g.workQueue.shift()() }
  const value = id => g.objects.get(id)?.value
  const str = text => g.object('NSString', text)
  return { g, call, swift, send, drain, value, str }
}

test('Oil Network.framework filters snapshots per monitor and suppresses cancelled work', () => {
  assert.equal(typeof wasm.nw_import, 'function')
  assert.equal(typeof wasm.nw_message, 'function')
  const { g, call, swift, send, value, drain } = fixture({ interfaceType: 'cell', lowDataMode: true })
  const updates = []
  const monitor = swift('13NWPathMonitorC21requiredInterfaceTypeAcA11NWInterfaceV0eF0O_tcfc', [2])
  call('nw_path_monitor_set_update_handler', monitor, path => updates.push(value(path)))
  send(monitor, 'startWithQueue:', 42)
  assert.equal(value(monitor).queue, 42)
  const out = g.alloc(8)
  const first = swift('13NWPathMonitorC11currentPathAA0B0Vvg', { 20: monitor, 8: out })
  assert.equal(first, g.ptr(out))
  assert.equal(send(first, 'usesInterfaceType:', 2), 1)
  const names = []
  call('nw_path_enumerate_interfaces', first, id => {
    const ptr = call('nw_interface_get_name', id)
    assert.equal(ptr, call('nw_interface_get_name', id))
    names.push(g.string(ptr))
    return 1n
  })
  assert.deepEqual(names, ['pdp_ip0'])
  assert.equal(network.notifyNetworkPathChange(g, { interfaceType: 'ethernet' }), 1)
  const wired = send(monitor, 'currentPath')
  assert.equal(call('nw_path_is_equal', first, wired), 0)
  call('nw_path_monitor_prohibit_interface_type', monitor, 2)
  network.notifyNetworkPathChange(g, { interfaceType: 'LTE' })
  drain()
  assert.deepEqual(updates.map(p => [p.status, p.isExpensive, p.isConstrained]), [
    [1, true, true], [2, false, false], [2, false, false],
  ])
  network.notifyNetworkPathChange(g, 3)
  assert.equal(send(send(monitor, 'currentPath'), 'status'), 3)
  send(monitor, 'cancel')
  drain()
  assert.equal(updates.length, 3)
  assert.equal(network.notifyNetworkPathChange(g, 'online'), 0)
  assert.equal(network.networkImport(g, '_$s7Network5OtherV5start'), false)
  assert.equal(network.networkMessage(g, monitor, 'unrecognized'), false)
})

test('shared HTTP keys, large integers and nested framework calls fit the network workspace', () => {
  // More key/value references than fit in a single cell page. Header data
  // and packet payloads must stay in the scoped host reference table.
  assert.ok(!wasm.cells || wasm.cells.length <= 8192)
  const memory = wasm.raw.memory.buffer.byteLength
  const { call, send } = fixture({ online: false })
  const fields = Object.fromEntries(Array.from({ length: 4200 }, (_, i) => ['K' + i.toString(36), String(i)]))
  let checks = 0
  const headers = networkValue((input, host) => wasm.outgoing_headers(input, true, maxBody, host), fields, {
    check() {
      if (checks++ === 2048) {
        const path = call('nw_connection_copy_current_path', 0)
        assert.equal(send(path, 'status'), 2)
      }
    },
  })
  assert.equal(checks, 4200)
  assert.equal(headers['content-length'], String(maxBody))
  assert.equal(headers['k' + (4199).toString(36)], '4199')
  assert.deepEqual(unpack(pack({ headers })).headers, headers)
  const cursor = Array.from({ length: 16384 }).reduce(n => wasm.stream_part(n, 1), 0)
  assert.equal(cursor, 16384 * (maxBody + 2))
  assert.equal(wasm.stream_part(cursor, 1), 0)
  assert.equal(wasm.raw.memory.buffer.byteLength, memory)
})

test('Swift non-allocating initializers resolve the owner before a nested NWParameters type', () => {
  const { g, call, swift, send, str, drain, value } = fixture({ online: false })
  const params = swift('12NWParametersC3tcpACvgZ', [])
  const listener = swift('10NWListenerC5using2onAcA12NWParametersC_AA10NWEndpointO4PortVSgtKcfc', [params, 0])
  const accepted = []
  swift('10NWListenerC20newConnectionHandleryAA12NWConnectionCcSgvs', {
    20: listener, 0: id => accepted.push(id),
  })
  swift('10NWListenerC5start5queueySo17OS_dispatch_queueC_tF', { 20: listener, 0: 12 })
  const port = swift('10NWListenerC4portAA10NWEndpointO4PortVSgvg', { 20: listener })
  const endpoint = call('nw_endpoint_create_host', str('localhost'), str(String(port)))
  const client = swift('12NWConnectionC2to5usingAcA10NWEndpointO_AA12NWParametersCtcfc', [endpoint, params])
  swift('12NWConnectionC5start5queueySo17OS_dispatch_queueC_tF', [client, 22])
  drain()
  assert.equal(port, 49152)
  assert.equal(accepted.length, 1)
  assert.equal(value(listener).queue, 12)
  assert.equal(value(client).queue, 22)
  assert.equal(value(client).peer, value(accepted[0]))
  assert.equal(send(client, 'state'), network.NW_CONNECTION_STATE.ready)
  assert.equal(send(client, 'parameters'), params)
  network.cleanupNetwork(g)
})

test('pending reads split a single injected payload in FIFO order and finish all waiters at EOF', () => {
  let transport, cancellations = 0
  const { g, call, drain, value } = fixture({
    nwTransport: { connect(api) { transport = api; return { manualState: true, cancel() { cancellations++ } } } },
  })
  const id = call('nw_connection_create', 0, 0)
  const states = [], deliveries = []
  call('nw_connection_set_state_changed_handler', id, (state, error) => states.push([state, error]))
  call('nw_connection_start', id)
  assert.equal(value(id).state, network.NW_CONNECTION_STATE.preparing)
  transport.onState(network.NW_CONNECTION_STATE.ready)
  for (const max of [2, 1, 10, 10]) {
    call('nw_connection_receive', id, 1, max, (data, context, complete, error) => {
      deliveries.push([data ? [...value(data)] : null, value(context)?.isFinal, complete, error])
    })
  }
  const data = Uint8Array.of(5, 4, 3, 2, 1)
  transport.onData(data, true)
  data.fill(0)
  drain()
  assert.deepEqual(states, [[2, 0], [3, 0]])
  assert.deepEqual(deliveries, [
    [[5, 4], false, 0, 0], [[3], false, 0, 0], [[2, 1], true, 1, 0], [null, true, 1, 0],
  ])
  assert.equal(value(id).pendingReceives.length, 0)
  network.cleanupNetwork(g)
  transport.onData('late')
  transport.onState(3)
  drain()
  assert.equal(cancellations, 1)
  assert.equal(value(id).state, network.NW_CONNECTION_STATE.cancelled)
  assert.equal(value(id).incomingQueue.length, 0)
  assert.equal(states.length, 2)
})

test('connection cancellation during a synchronous transport callback retires the returned handle', () => {
  let cancelled = 0
  const { g, call, value } = fixture({
    nwTransport(api) {
      api.onState(network.NW_CONNECTION_STATE.ready)
      return { cancel() { cancelled++ } }
    },
  })
  delete g.workQueue
  const id = call('nw_connection_create', 0, 0)
  const seen = []
  call('nw_connection_set_state_changed_handler', id, state => {
    seen.push(state)
    if (state === network.NW_CONNECTION_STATE.ready) call('nw_connection_cancel', id)
  })
  call('nw_connection_start', id)
  call('nw_connection_cancel', id)
  network.cleanupNetwork(g)
  assert.deepEqual(seen, [2, 3, 5])
  assert.equal(value(id).transport, null)
  assert.equal(cancelled, 1)
})

test('per-guest listener allocation wraps, handles exhaustion, and isolates Bonjour results', () => {
  const a = fixture(), b = fixture()
  const listen = a.call('nw_listener_create', 0)
  const ad = a.call('nw_advertise_descriptor_create_bonjour_service', a.str('One'), a.str('_demo._tcp'), 0)
  a.call('nw_listener_set_advertise_descriptor', listen, ad)
  a.g._network.nextEphemeralPort = 65535
  a.send(listen, 'start')
  assert.equal(a.send(listen, 'port'), 65535)
  const next = a.call('nw_listener_create', 0)
  a.send(next, 'start')
  assert.equal(a.send(next, 'port'), 49152)
  for (const x of [a, b]) {
    const desc = x.call('nw_browser_create_descriptor', x.str('_demo._tcp'), x.str('local'))
    const browser = x.call('nw_browser_create', desc, 0)
    x.send(browser, 'start')
    assert.equal(x.value(x.send(browser, 'browseResults')).length, x === a ? 1 : 0)
  }
  const collision = a.call('nw_listener_create_with_port', a.str('49152'), 0)
  const errors = []
  const onFailure = (s, error) => errors.push([s, a.value(error).code])
  a.call('nw_listener_set_state_changed_handler', collision, onFailure)
  a.send(collision, 'start')
  for (let port = 49152; port <= 65535; port++) a.g._network.listenersByPort.set(port, a.value(listen))
  const exhausted = a.call('nw_listener_create', 0)
  a.call('nw_listener_set_state_changed_handler', exhausted, onFailure)
  a.send(exhausted, 'start')
  a.drain()
  assert.deepEqual(errors, [[3, 48], [3, 48]])
  network.cleanupNetwork(a.g)
  assert.equal(a.g._network.listenersByPort.size, 0)
  assert.equal(b.g._network.browsers.size, 1)
})

test('restarting a listener keeps its port and replacing a Bonjour service withdraws the old result', () => {
  const { g, call, send, swift, str, drain, value } = fixture()
  const type = str('_fixture._tcp')
  const ad = name => call('nw_advertise_descriptor_create_bonjour_service', str(name), type, 0)
  const service = id => id ? value(id).service.name : null
  const browser = call('nw_browser_create', call('nw_browser_create_descriptor', type, 0), 0)
  const changes = []
  call('nw_browser_set_browse_results_changed_handler', browser, (old, next) => {
    changes.push([service(old), service(next)])
  })
  send(browser, 'start')
  const listener = call('nw_listener_create', 0)
  const get = () => swift('10NWListenerC7serviceAC7ServiceVSgvg', { 20: listener })
  const set = id => swift('10NWListenerC7serviceAC7ServiceVSgvs', { 20: listener, 0: id })
  const first = ad('First'), second = ad('Second')
  assert.equal(get(), 0)
  call('nw_listener_set_advertise_descriptor', listener, first)
  assert.equal(get(), first)
  send(listener, 'start')
  const port = send(listener, 'port')
  send(listener, 'start')
  assert.equal(send(listener, 'port'), port)
  assert.equal(g._network.listenersByPort.size, 1)
  set(second)
  set(second)
  assert.equal(get(), second)
  assert.deepEqual(value(send(browser, 'browseResults')).map(service), ['Second'])
  set(0)
  assert.equal(get(), 0)
  assert.deepEqual(value(send(browser, 'browseResults')), [])
  send(listener, 'cancel')
  drain()
  assert.equal(g._network.listenersByPort.size, 0)
  assert.equal(g._network.advertisedServices.size, 0)
  assert.deepEqual(changes, [[null, 'First'], ['First', null], [null, 'Second'], ['Second', null]])
})

test('dispatch_data keeps byte ownership and range checks across Oil and guest memory', () => {
  const { g, call, send, value } = fixture()
  const p = g.alloc(5)
  g.write(p, Uint8Array.of(1, 2, 3, 4, 5))
  const data = call('dispatch_data_create', p, 5)
  g.write(p, new Uint8Array(5))
  assert.equal(send(data, 'length'), 5)
  assert.deepEqual(g.read(send(data, 'bytes'), 5), Uint8Array.of(1, 2, 3, 4, 5))
  const sub = call('dispatch_data_create_subrange', data, 2, 100)
  const joined = call('dispatch_data_create_concat', sub, data)
  value(data).fill(0)
  const base = g.alloc(8), size = g.alloc(8)
  const mapped = call('dispatch_data_create_map', joined, base, size)
  assert.equal(g.ptr(size), 8)
  assert.deepEqual(g.read(g.ptr(base), 8), Uint8Array.of(3, 4, 5, 1, 2, 3, 4, 5))
  assert.deepEqual(value(mapped), value(joined))
  assert.notEqual(value(mapped), value(joined))
  assert.equal(call('dispatch_data_apply', mapped, (d, offset, addr, n) => {
    assert.deepEqual([d, offset, n], [mapped, 0, 8])
    assert.deepEqual(g.read(addr, n), value(joined))
    return 0n
  }), 0)
  assert.equal(value(call('dispatch_data_create', 2222, 16777217)).length, 0)
  assert.equal(value(call('dispatch_data_create_subrange', joined, 8, 9)).length, 0)
  const max = 0xffffffffffffffffn
  assert.equal(value(call('dispatch_data_create_subrange', joined, max, 9)).length, 0)
  assert.deepEqual(value(call('dispatch_data_create_subrange', joined, 3, max)), value(joined).slice(3))
})

test('path events and transport callbacks re-enter safely and clean up after thrown guest calls', () => {
  const a = fixture(), b = fixture({ online: false })
  delete a.g.workQueue
  const m = a.call('nw_path_monitor_create')
  const seen = []
  a.call('nw_path_monitor_set_update_handler', m, path => {
    const other = b.call('nw_connection_copy_current_path')
    seen.push([a.send(path, 'status'), b.send(other, 'status')])
    if (seen.length === 1) throw new Error('guest exception')
  })
  assert.throws(() => a.call('nw_path_monitor_start', m), /guest exception/)
  assert.equal(network.notifyNetworkPathChange(a.g, 'offline'), 1)
  network.notifyNetworkPathChange(b.g, 'online')
  assert.equal(network.notifyNetworkPathChange(a.g, 'airplane'), 1)
  assert.deepEqual(seen, [[1, 2], [2, 2], [2, 1]])
})
