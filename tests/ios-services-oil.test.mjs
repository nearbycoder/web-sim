import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Views } from '../runtime/ios/views.mjs'
import { haversineMeters, locationImport, LOCATION_PRESETS, setSimulatedLocation } from '../runtime/ios/location.mjs'
import { deliverBiometricsResult, storeKitImport } from '../runtime/ios/storekit.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// Use the actual guest symbol table and ObjC dispatch. Only the callback
// targets are JS, so they can re-enter a guest and assert delivery order.
function fixture(t, options = {}) {
  const blocked = () => assert.fail('A simulated service attempted external access')
  const g = new Views(uc, arm64Fixture(put => put(0x200, 0xd65f03c0)), {
    oil, locale: 'en-US', timeZone: 'UTC', online: false,
    request: blocked, openURL: blocked, authenticate: blocked, permission: blocked, ...options,
  })
  t.after(() => g.close())
  const cls = name => g.symbol('_OBJC_CLASS_$_' + name)
  const send = (obj, selector, ...args) => Number(g.call(g.symbol('_objc_msgSend'), [obj, g.cstring(selector), ...args])[0])
  const value = obj => g.objects.get(obj)?.value
  const str = text => g.object('NSString', text)
  const callbacks = new Map(), delegates = new Set()
  const call = g.call.bind(g), method = g.method.bind(g)
  g.call = (address, regs) => {
    if (!callbacks.has(address)) return call(address, regs)
    callbacks.get(address)(regs)
    return [0n]
  }
  g.method = (isa, selector, ...args) => delegates.has(isa)
    ? { imp: isa, sel: g.cstring(selector) } : method(isa, selector, ...args)
  function delegate(fn) {
    const imp = g.alloc(48)
    delegates.add(imp)
    callbacks.set(imp, r => fn(g.string(r[1]), r[2], r[3]))
    const obj = g.object('Delegate')
    g.put(obj, imp)
    return obj
  }
  function block(fn) {
    const ptr = g.alloc(32), imp = g.alloc(8)
    g.put(ptr, g.symbol('__NSConcreteGlobalBlock'), 0, imp, 0)
    callbacks.set(imp, r => fn(r[1], r[2]))
    return ptr
  }
  function drain() {
    let jobs = 0
    while (g.workQueue.length) {
      assert.ok(++jobs < 64)
      g.workQueue.shift()()
    }
  }
  function store(name, arg = 0) {
    g.reg(0, arg)
    assert.equal(storeKitImport(g, name), true)
    return g.x(0)
  }
  return { g, cls, send, value, str, delegate, block, drain, store }
}

test('MapKit projection and distance round-trip coordinates across the dateline', () => {
  function project(symbol, ...registers) {
    const g = { double(i, v) { if (v === undefined) return registers[i]; registers[i] = v } }
    assert.ok(locationImport(g, symbol))
    return registers
  }
  let seed = 17
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32
  for (let i = 0; i < 128; i++) {
    const lat = random() * 170 - 85, lon = random() * 360 - 180
    const xy = project('_MKMapPointForCoordinate', lat, lon)
    const [a, b] = project('_MKCoordinateForMapPoint', ...xy)
    assert.ok(Math.abs(lat - a) < 1e-10 && Math.abs(lon - b) < 1e-10)
  }
  const p = project('_MKMapPointForCoordinate', 0, 179.9)
  const q = project('_MKMapPointForCoordinate', 0, -179.9)
  const [distance] = project('_MKMetersBetweenMapPoints', ...p, ...q)
  assert.ok(Math.abs(distance - 22238.9853) < 0.001)
  assert.ok(Number.isNaN(haversineMeters(0, Infinity, 0, 0)))
  assert.equal(locationImport({}, '_unrelated'), false)
})

test('location jobs snapshot fixes, survive re-entry and honor revocation before delivery', t => {
  const other = fixture(t)
  const f = fixture(t, { permissions: { location: 'granted' } })
  const { g, cls, send, delegate, drain, value } = f
  const mgr = send(cls('CLLocationManager'), 'new')
  const updates = []
  send(mgr, 'setDelegate:', delegate((sel, sender, list) => {
    assert.equal(sel, 'locationManager:didUpdateLocations:')
    assert.equal(sender, mgr)
    updates.push(value(value(list)[0]))
  }))
  send(mgr, 'startUpdatingLocation')
  drain()
  g.options.event = e => {
    if (e.kind === 'location.update') {
      assert.throws(() => setSimulatedLocation(other.g, '__proto__'), RangeError)
      setSimulatedLocation(other.g, 'Tokyo')
    }
  }
  const fix = setSimulatedLocation(g, { lat: '42.5', lng: '-73.5', timestamp: 0, speed: 5 })
  fix.speed = 90
  drain()
  assert.equal(updates.length, 2)
  assert.deepEqual(updates[1], { latitude: 42.5, longitude: -73.5, altitude: 0, speed: 5, course: -1,
    horizontalAccuracy: 5, verticalAccuracy: 5, timestamp: 0 })
  assert.equal(other.g._locationState.current.name, 'Tokyo')
  assert.ok(Object.isFrozen(LOCATION_PRESETS.new_york))
  assert.equal(setSimulatedLocation(g, ' New-  York ').name, 'New York')
  g.options.permissions.location = 'restricted'
  drain()
  assert.equal(updates.length, 2)
  assert.equal(send(mgr, 'location'), 0)
  assert.throws(() => setSimulatedLocation(g, { lat: 60, lng: Infinity }), RangeError)
  assert.equal(g._locationState.current.name, 'New York')
})

test('stopping and restarting a location subscription discards outstanding fixes and headings', t => {
  const { g, cls, send, value, delegate, drain } = fixture(t, { permissions: { location: 'granted' } })
  const mgr = send(cls('CLLocationManager'), 'new')
  const results = []
  send(mgr, 'setDelegate:', delegate((sel, sender, data) => {
    assert.equal(sender, mgr)
    results.push(sel === 'locationManager:didUpdateHeading:' ? 'heading' : value(value(data)[0]).latitude)
  }))
  send(mgr, 'startUpdatingLocation')
  send(mgr, 'startUpdatingHeading')
  setSimulatedLocation(g, 'San Francisco')
  send(mgr, 'stopUpdatingLocation')
  send(mgr, 'stopUpdatingHeading')
  setSimulatedLocation(g, 'Tokyo')
  send(mgr, 'startUpdatingLocation')
  send(mgr, 'startUpdatingHeading')
  drain()
  assert.deepEqual(results, [LOCATION_PRESETS.tokyo.latitude, 'heading'])
})

test('geocoder replacement retires cancelled work and keeps reverse location identity', t => {
  const { cls, send, str, value, block, drain, g } = fixture(t)
  const geo = send(cls('CLGeocoder'), 'new')
  const geocode = (address, fn) => send(geo, 'geocodeAddressString:inRegion:preferredLocale:completionHandler:',
    str(address), 0, 0, block(fn))
  const results = []
  geocode('London', () => assert.fail('Cancelled geocode revived'))
  send(geo, 'cancelGeocode')
  geocode('48.8566, 2.3522', (list, error) => {
    assert.equal(error, 0)
    results.push(value(list)[0])
  })
  g.workQueue.shift()()
  assert.equal(send(geo, 'isGeocoding'), 1)
  drain()
  assert.equal(send(geo, 'isGeocoding'), 0)
  const pm = results[0]
  assert.equal(value(send(pm, 'name')), '48.8566, 2.3522')
  const loc = send(pm, 'location')
  send(geo, 'reverseGeocodeLocation:preferredLocale:completionHandler:', loc, 0, block((list, error) => {
    assert.equal(error, 0)
    results.push(value(list)[0])
  }))
  drain()
  assert.equal(send(results[1], 'location'), loc)
  geocode('Tiffany & Co., NY', (list, error) => {
    assert.equal(error, 0)
    results.push(value(list)[0])
  })
  drain()
  assert.equal(value(send(results[2], 'locality')), 'New York')
  for (const address of ['91.1, 2.3', 'Germany', 'NaN, 0']) {
    const cb = t.mock.fn((list, err) => {
      assert.equal(list, 0)
      assert.equal(value(err).code, 8)
    })
    geocode(address, cb)
    drain()
    assert.equal(cb.mock.callCount(), 1)
  }
})

test('product requests snapshot identifiers, resolve live catalogs, and respect re-entrant cancellation', t => {
  const { g, cls, send, delegate, str, value, drain, store } = fixture(t, {
    storeKitProducts: { 'org.app.plus': { title: 'Plus' }, 'org.app.lifetime_access': { price: '5.25', locale: 'fr-FR' } },
    storeKitInvalidProducts: ['org.app.plus'],
  })
  const ids = new Set([str('org.app.plus'), 'org.app.lifetime_access', str('bad.id')])
  const req = send(send(cls('SKProductsRequest'), 'alloc'), 'initWithProductIdentifiers:', g.object('NSSet', ids))
  const calls = []
  send(req, 'setDelegate:', delegate((sel, obj, response) => {
    calls.push(sel)
    assert.equal(obj, req)
    assert.equal(sel, 'productsRequest:didReceiveResponse:')
    send(req, 'cancel')
    const [p] = value(send(response, 'products'))
    assert.equal(value(send(p, 'localizedTitle')), 'Lifetime Access')
    assert.equal(value(send(p, 'price')), 5.25)
    assert.equal(value(send(p, 'priceLocale')), 'fr-FR')
    assert.deepEqual(value(send(response, 'invalidProductIdentifiers')).map(value), ['org.app.plus', 'bad.id'])
    value(send(response, 'products')).pop()
    assert.deepEqual(value(send(response, 'products')), [p])
  }))
  ids.clear()
  send(req, 'start')
  send(req, 'cancel')
  send(req, 'start')
  drain()
  assert.deepEqual(calls, ['productsRequest:didReceiveResponse:'])
  g.options.storeKitProducts = [{ productIdentifier: 'pkg.a' }, { productIdentifier: 'pkg.b' }]
  const all = store('_storekit_products_for_identifiers', g.object('NSArray', []))
  assert.deepEqual(value(all).map(p => value(p).productIdentifier), ['pkg.a', 'pkg.b'])
})

test('transaction observers can remove one another and finish transactions during updates', t => {
  const { cls, send, delegate, str, value, drain, store } = fixture(t, {
    storeKitEntitlements: [{ productIdentifier: 'old', transactionIdentifier: 'old-1', quantity: 2 }],
  })
  const queue = send(cls('SKPaymentQueue'), 'defaultQueue')
  const payment = send(cls('SKMutablePayment'), 'paymentWithProductIdentifier:', str('new'))
  send(payment, 'setQuantity:', 3)
  const events = []
  const later = delegate(() => assert.fail('Removed observer received a callback'))
  const first = delegate((sel, sender, list) => {
    assert.equal(sender, queue)
    events.push(sel)
    send(queue, 'removeTransactionObserver:', later)
    if (sel === 'paymentQueue:updatedTransactions:') {
      const txs = value(list)
      if (send(txs[0], 'transactionState') === 1) {
        send(queue, 'finishTransaction:', txs[0])
        send(queue, 'finishTransaction:', txs[0])
      } else {
        assert.deepEqual(txs.map(tx => send(tx, 'transactionState')), [3, 3])
        assert.deepEqual(txs.map(tx => send(send(tx, 'payment'), 'quantity')), [2, 3])
      }
    }
  })
  send(queue, 'addTransactionObserver:', first)
  send(queue, 'addTransactionObserver:', first)
  send(queue, 'addTransactionObserver:', later)
  send(queue, 'addPayment:', payment)
  send(payment, 'setQuantity:', 99)
  send(payment, 'setProductIdentifier:', str('different'))
  drain()
  assert.deepEqual(value(send(queue, 'transactions')), [])
  send(queue, 'restoreCompletedTransactionsWithApplicationUsername:', 0)
  drain()
  assert.deepEqual(events, ['paymentQueue:updatedTransactions:', 'paymentQueue:removedTransactions:',
    'paymentQueue:updatedTransactions:', 'paymentQueueRestoreCompletedTransactionsFinished:'])
  const entitlements = value(store('StoreKit.Transaction.currentEntitlements'))
  assert.deepEqual(entitlements.map(tx => value(tx).transactionIdentifier), ['old-1', 'sim-tx-1'])
  assert.equal(value(send(send(entitlements[1], 'payment'), 'productIdentifier')), 'new')
  assert.equal(send(value(send(queue, 'transactions'))[1], 'originalTransaction'), entitlements[1])
})

test('late and re-added observers each receive outstanding payments once per registration', t => {
  const { cls, send, str, delegate, value, drain } = fixture(t)
  const queue = send(cls('SKPaymentQueue'), 'defaultQueue')
  const pay = id => send(queue, 'addPayment:', send(cls('SKPayment'), 'paymentWithProductIdentifier:', str(id)))
  const calls = []
  const observer = name => delegate((selector, obj, list) => {
    assert.equal(obj, queue)
    assert.equal(selector, 'paymentQueue:updatedTransactions:')
    calls.push([name, value(list).map(tx => value(send(send(tx, 'payment'), 'productIdentifier')))])
  })
  const a = observer('a'), b = observer('b')
  pay('one')
  send(queue, 'addTransactionObserver:', a)
  send(queue, 'addTransactionObserver:', a)
  pay('two')
  send(queue, 'addTransactionObserver:', b)
  send(queue, 'removeTransactionObserver:', b)
  send(queue, 'addTransactionObserver:', b)
  drain()
  assert.deepEqual(calls, [['a', ['one']], ['a', ['two']], ['b', ['one', 'two']]])
})

test('Swift and ObjC payments share failure rules and only successful sandbox transactions grant entitlements', t => {
  const { g, cls, send, value, store, str, drain } = fixture(t, { canMakePayments: false })
  const [product] = value(store('StoreKit.Product.products', g.object('NSArray', [str('example.pro')])))
  const purchase = () => store('StoreKit.Product.purchase', product)
  const entitlements = () => value(store('_storekit_current_entitlements'))
  assert.equal(send(purchase(), 'transactionState'), 2)
  g.options.canMakePayments = true
  g.options.storeKitFailPurchases = true
  const failed = purchase()
  assert.equal(value(send(failed, 'error')).domain, 'SKErrorDomain')
  g.options.storeKitFailPurchases = false
  const queue = send(cls('SKPaymentQueue'), 'defaultQueue')
  const payment = send(cls('SKMutablePayment'), 'paymentWithProduct:', product)
  send(payment, 'setSimulatesAskToBuyInSandbox:', 1)
  send(queue, 'addPayment:', payment)
  drain()
  const [deferred] = value(send(queue, 'transactions'))
  assert.equal(send(deferred, 'transactionState'), 4)
  assert.deepEqual(entitlements(), [])
  const tx = purchase()
  assert.deepEqual(entitlements(), [tx])
  assert.equal(value(send(tx, 'transactionIdentifier')), 'sim-tx-1')
  assert.equal(g.events.filter(e => e.kind === 'storekit.purchase').length, 1)
})

test('simulated authentication prompts stay in FIFO order across invalidation and guest lifetimes', t => {
  const { g, cls, send, str, value, block, drain } = fixture(t)
  const a = send(cls('LAContext'), 'new'), b = send(cls('LAContext'), 'new')
  const events = []
  function evaluate(context, name) {
    send(context, 'evaluatePolicy:localizedReason:reply:', 1, str(name), block((ok, err) => {
      events.push([name, ok, err ? value(err).code : 0])
    }))
  }
  evaluate(a, 'a')
  evaluate(b, 'b')
  evaluate(b, 'b2')
  send(a, 'invalidate')
  assert.equal(deliverBiometricsResult(fixture(t).g, true), false)
  assert.ok(deliverBiometricsResult(g, true))
  assert.ok(deliverBiometricsResult(g, false))
  assert.equal(deliverBiometricsResult(g, true), false)
  g.options.biometricsAutoMatch = true
  evaluate(b, 'auto')
  send(b, 'invalidate')
  evaluate(b, 'invalid')
  drain()
  assert.deepEqual(events, [['b', 1, 0], ['b2', 0, -1], ['a', 0, -9], ['auto', 0, -9], ['invalid', 0, -10]])
})

test('unavailable and noninteractive authentication returns errors without queuing prompts', t => {
  const { g, cls, send, str, value, block, drain } = fixture(t, { biometricsKind: 'none' })
  const ctx = send(cls('LAContext'), 'new')
  const error = g.alloc(8), replies = []
  assert.equal(send(ctx, 'canEvaluatePolicy:error:', 1, error), 0)
  assert.equal(value(g.ptr(error)).code, -6)
  assert.equal(send(ctx, 'evaluatedPolicyDomainState'), 0)
  const reply = block((success, err) => replies.push([success, value(err).code]))
  send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, str('Test'), reply)
  g.options.biometricsKind = 'touchid'
  send(ctx, 'setInteractionNotAllowed:', 1)
  send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, str('Test'), reply)
  drain()
  assert.deepEqual(replies, [[0, -6], [0, -1004]])
  assert.equal(deliverBiometricsResult(g, true), false)
  assert.ok(!g.events.some(e => e.kind === 'biometrics.prompt'))
})

test('re-registering the same simulated GameKit handler only delivers the surviving registration', t => {
  const { cls, send, value, block, drain } = fixture(t, { gameKitAuthenticated: false })
  const player = send(cls('GKLocalPlayer'), 'localPlayer')
  const replies = []
  const handler = block((controller, error) => replies.push([controller, value(error).domain]))
  send(player, 'setAuthenticateHandler:', handler)
  send(player, 'setAuthenticateHandler:', 0)
  send(player, 'setAuthenticateHandler:', handler)
  drain()
  assert.equal(send(player, 'isAuthenticated'), 0)
  assert.deepEqual(replies, [[0, 'GKErrorDomain']])
})

test('motion sample callbacks use current registrations and independent sensor availability', t => {
  const { cls, send, value, block, drain } = fixture(t, {
    gyroAvailable: false, motion: { magneticField: { x: 2.75, y: -1, z: 9 } },
  })
  const manager = send(cls('CMMotionManager'), 'new')
  const unexpected = block(() => assert.fail('Inactive motion stream delivered a stale callback'))
  send(manager, 'startGyroUpdatesToQueue:withHandler:', 0, unexpected)
  assert.equal(send(manager, 'isGyroActive'), 0)
  assert.equal(send(manager, 'gyroData'), 0)
  send(manager, 'startMagnetometerUpdatesToQueue:withHandler:', 0, unexpected)
  send(manager, 'stopMagnetometerUpdates')
  const results = []
  const handler = block((sample, error) => {
    assert.equal(error, 0)
    const { x, y, z, timestamp } = value(sample)
    assert.ok(timestamp > 0)
    results.push([x, y, z])
  })
  send(manager, 'startMagnetometerUpdatesToQueue:withHandler:', 0, handler)
  send(manager, 'stopMagnetometerUpdates')
  send(manager, 'startMagnetometerUpdatesToQueue:withHandler:', 0, handler)
  drain()
  assert.deepEqual(results, [[2.75, -1, 9]])
})
