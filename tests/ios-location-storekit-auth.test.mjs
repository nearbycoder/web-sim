import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import MUnicorn from '@alexaltea/unicorn-js/aarch64'
import { loadOil } from '../runtime/ios/oil.mjs'
import { Foundation } from '../runtime/ios/foundation.mjs'
import {
  LOCATION_PRESETS,
  haversineMeters,
  isLocationClass,
  locationHostNames,
  locationImport,
  locationMessage,
  setSimulatedLocation,
} from '../runtime/ios/location.mjs'
import {
  deliverBiometricsResult,
  isStoreKitClass,
  storeKitHostNames,
  storeKitImport,
  storeKitMessage,
} from '../runtime/ios/storekit.mjs'
import { arm64Fixture } from './arm64-fixture.mjs'

const uc = await MUnicorn()
const oil = await loadOil(await readFile('public/ios.wasm'))

// Subclass Foundation with the exact integration hooks exported by location.mjs and storekit.mjs.
class LocationStoreKitGuest extends Foundation {
  message(superclass = false, obj = superclass ? this.ptr(this.x(0)) : this.x(0), selector = this.string(this.x(1))) {
    const name = this.objName(obj)
    if (obj && isLocationClass(name) && locationMessage(this, obj, selector)) {
      this.objcCalls.add(name + '.' + selector)
      return
    }
    if (obj && isStoreKitClass(name) && storeKitMessage(this, obj, selector)) {
      this.objcCalls.add(name + '.' + selector)
      return
    }
    return super.message(superclass, obj, selector)
  }
  dispatch(name) {
    if (locationHostNames.has(name) && locationImport(this, name)) return
    if (storeKitHostNames.has(name) && storeKitImport(this, name)) return
    return super.dispatch(name)
  }
}

function f64ToBits(n) {
  return new BigUint64Array(new Float64Array([n]).buffer)[0]
}

function bitsToF64(bits) {
  return new Float64Array(new BigUint64Array([BigInt.asUintN(64, BigInt(bits))]).buffer)[0]
}

function fixture(t, options = {}) {
  const events = []
  const image = arm64Fixture(put => {
    // 0x200: ObjC block trampoline — records [count, x1, x2] into buf at [x0, #32]
    put(0x200,
      0xf9401009, // ldr x9, [x0, #32]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xd65f03c0, // ret
    )
    // 0x240: ObjC delegate trampoline — records [count, x1(sel), x2(arg0), x3(arg1)] into buf at [x0, #16]
    put(0x240,
      0xf9400809, // ldr x9, [x0, #16]
      0xf940012a, // ldr x10, [x9]
      0x9100054a, // add x10, x10, #1
      0xf900012a, // str x10, [x9]
      0xf9000521, // str x1, [x9, #8]
      0xf9000922, // str x2, [x9, #16]
      0xf9000d23, // str x3, [x9, #24]
      0xd65f03c0, // ret
    )
    // 0x280: Call target in x8 and return D0..D3 into memory buffer at x9 (4 * 8 bytes)
    //        Preserves x9 across call via x19.
    put(0x280,
      0xa9be7bfd, // stp x29, x30, [sp, #-32]!
      0xf9000bf3, // str x19, [sp, #16]
      0xaa0903f3, // mov x19, x9
      0xd63f0100, // blr x8
      0xfd000260, // str d0, [x19, #0]
      0xfd000661, // str d1, [x19, #8]
      0xfd000a62, // str d2, [x19, #16]
      0xfd000e63, // str d3, [x19, #24]
      0xf9400bf3, // ldr x19, [sp, #16]
      0xa8c27bfd, // ldp x29, x30, [sp], #32
      0xd65f03c0, // ret
    )
  })
  const guest = new LocationStoreKitGuest(uc, image, {
    oil,
    event: e => events.push(e),
    ...options,
  })
  t.after(() => guest.close())

  const cls = name => guest.symbol('_OBJC_CLASS_$_' + name)
  const str = s => guest.object('NSString', s)
  const prop = ptr => guest.objects.get(ptr)?.value
  const msg = guest.symbol('_objc_msgSend')
  const dOut = guest.alloc(32)

  const send = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(guest.call(msg, regs)[0])
  }

  const sendSigned = (obj, selector, ...args) => {
    const regs = { 0: obj, 1: guest.cstring(selector) }
    args.forEach((v, i) => { regs[i + 2] = v })
    return Number(BigInt.asIntN(64, guest.call(msg, regs)[0]))
  }

  const sendWithDoubles = (obj, selector, doubles = [], intArgs = []) => {
    const regs = { 0: obj, 1: guest.cstring(selector), 8: msg, 9: dOut }
    doubles.forEach((v, i) => { regs['D' + i] = f64ToBits(v) })
    intArgs.forEach((v, i) => { regs[i + 2] = v })
    const res = guest.call(guest.image.base + 0x280, regs)
    return {
      x0: Number(res[0]),
      d0: bitsToF64(guest.word(dOut)),
      d1: bitsToF64(guest.word(dOut + 8)),
      d2: bitsToF64(guest.word(dOut + 16)),
      d3: bitsToF64(guest.word(dOut + 24)),
    }
  }

  const callImportWithDoubles = (symName, doubles = [], intArgs = []) => {
    const regs = { 8: guest.symbol(symName), 9: dOut }
    doubles.forEach((v, i) => { regs['D' + i] = f64ToBits(v) })
    intArgs.forEach((v, i) => { regs[i] = v })
    const res = guest.call(guest.image.base + 0x280, regs)
    return {
      x0: Number(res[0]),
      d0: bitsToF64(guest.word(dOut)),
      d1: bitsToF64(guest.word(dOut + 8)),
      d2: bitsToF64(guest.word(dOut + 16)),
      d3: bitsToF64(guest.word(dOut + 24)),
    }
  }

  const makeBlock = (stack = false) => {
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0)
    const block = guest.alloc(40)
    const desc = guest.alloc(16)
    guest.put(desc, 0, 40)
    const isa = guest.symbol(stack ? '__NSConcreteStackBlock' : '__NSConcreteGlobalBlock')
    guest.put(block, isa, 0, guest.image.base + 0x200, desc, buf)
    return {
      block,
      buf,
      count: () => Number(guest.word(buf)),
      arg1: () => guest.ptr(buf + 8),
      arg2: () => guest.ptr(buf + 16),
      wipe: () => guest.put(block, 0, 0, 0, 0, 0),
    }
  }

  // Delegate supporting multiple distinct selectors, each with its own call log buffer.
  const makeDelegate = (selectorNames) => {
    const clsAddr = guest.alloc(48)
    const ro = guest.alloc(48)
    const list = guest.alloc(8 + selectorNames.length * 24)
    guest.put(clsAddr + 32, ro)
    guest.put(ro + 32, list)
    guest.put32(list, 24)
    guest.put32(list + 4, selectorNames.length)
    const imp = guest.image.base + 0x240
    for (let i = 0; i < selectorNames.length; i++) {
      const sel = guest.cstring(selectorNames[i])
      guest.put(list + 8 + i * 24, sel, 0, imp)
    }
    const target = guest.object('TestDelegate', {}, clsAddr)
    const buf = guest.alloc(32)
    guest.put(buf, 0, 0, 0, 0)
    guest.put(target + 16, buf)
    return {
      target,
      count: () => Number(guest.word(buf)),
      lastSel: () => {
        const p = guest.ptr(buf + 8)
        return p ? guest.string(p) : ''
      },
      lastArg0: () => guest.ptr(buf + 16),
      lastArg1: () => guest.ptr(buf + 24),
    }
  }

  const drainWork = () => {
    let steps = 0
    while (guest.workQueue.length && steps++ < 100) {
      const item = guest.workQueue.shift()
      if (typeof item === 'function') item()
      else guest.call(guest.ptr(item + 16), { 0: item, 21: 0 })
    }
  }

  return {
    guest, events, cls, str, prop,
    send, sendSigned, sendWithDoubles, callImportWithDoubles,
    makeBlock, makeDelegate, drainWork,
  }
}

// ============================================================================
// 1. Integration Hooks, Presets & Haversine Math
// ============================================================================
test('exports clean class predicates, host name sets, simulator presets and accurate Haversine math', () => {
  assert.equal(isLocationClass('CLLocationManager'), true)
  assert.equal(isLocationClass('CLLocation'), true)
  assert.equal(isLocationClass('CLGeocoder'), true)
  assert.equal(isLocationClass('CLPlacemark'), true)
  assert.equal(isLocationClass('NSString'), false)

  assert.equal(isStoreKitClass('LAContext'), true)
  assert.equal(isStoreKitClass('SKPaymentQueue'), true)
  assert.equal(isStoreKitClass('SKProductsRequest'), true)
  assert.equal(isStoreKitClass('CMMotionManager'), true)
  assert.equal(isStoreKitClass('GKLocalPlayer'), true)
  assert.equal(isStoreKitClass('UIView'), false)

  assert.ok(locationHostNames.has('_CLLocationCoordinate2DMake'))
  assert.ok(locationHostNames.has('_CLLocationCoordinate2DIsValid'))
  assert.ok(storeKitHostNames.has('StoreKit.Product.products'))
  assert.ok(storeKitHostNames.has('StoreKit.Transaction.currentEntitlements'))

  assert.equal(LOCATION_PRESETS.cupertino.latitude, 37.3346)
  assert.equal(LOCATION_PRESETS.cupertino.longitude, -122.0090)
  assert.equal(LOCATION_PRESETS.san_francisco.latitude, 37.7749)
  assert.equal(LOCATION_PRESETS.new_york.latitude, 40.7128)
  assert.equal(LOCATION_PRESETS.london.latitude, 51.5074)
  assert.equal(LOCATION_PRESETS.tokyo.latitude, 35.6762)

  assert.equal(haversineMeters(37.3346, -122.0090, 37.3346, -122.0090), 0)
  const cupertinoToSF = haversineMeters(
    LOCATION_PRESETS.cupertino.latitude, LOCATION_PRESETS.cupertino.longitude,
    LOCATION_PRESETS.san_francisco.latitude, LOCATION_PRESETS.san_francisco.longitude
  )
  assert.ok(cupertinoToSF > 60000 && cupertinoToSF < 62000, `expected ~60.7km, got ${cupertinoToSF}`)

  const nyToLondon = haversineMeters(
    LOCATION_PRESETS.new_york.latitude, LOCATION_PRESETS.new_york.longitude,
    LOCATION_PRESETS.london.latitude, LOCATION_PRESETS.london.longitude
  )
  assert.ok(nyToLondon > 5550000 && nyToLondon < 5590000, `expected ~5570km, got ${nyToLondon}`)
})

// ============================================================================
// 2. CoreLocation C Helpers, CLLocation HFA Coordinates & Haversine Distance
// ============================================================================
test('CoreLocation C coordinate helpers and CLLocation ARM64 HFA coordinate/distance ABI', t => {
  const { guest, cls, str, send, sendWithDoubles, callImportWithDoubles } = fixture(t)

  // _CLLocationCoordinate2DMake returns {lat, lon} in D0, D1
  const made = callImportWithDoubles('_CLLocationCoordinate2DMake', [37.3346, -122.0090])
  assert.equal(made.d0, 37.3346)
  assert.equal(made.d1, -122.0090)

  // _CLLocationCoordinate2DIsValid
  assert.equal(callImportWithDoubles('_CLLocationCoordinate2DIsValid', [37.3346, -122.0090]).x0, 1)
  assert.equal(callImportWithDoubles('_CLLocationCoordinate2DIsValid', [91.0, 0.0]).x0, 0)
  assert.equal(callImportWithDoubles('_CLLocationCoordinate2DIsValid', [0.0, -181.0]).x0, 0)
  assert.equal(callImportWithDoubles('_CLLocationCoordinate2DIsValid', [NaN, 0.0]).x0, 0)

  // CLLocation initWithLatitude:longitude:
  const locA = sendWithDoubles(send(cls('CLLocation'), 'alloc'), 'initWithLatitude:longitude:', [37.3346, -122.0090]).x0
  const coordA = sendWithDoubles(locA, 'coordinate')
  assert.equal(coordA.d0, 37.3346)
  assert.equal(coordA.d1, -122.0090)

  // CLLocation initWithCoordinate:altitude:horizontalAccuracy:verticalAccuracy:timestamp:
  const refTime = 750000000
  const ts = guest.object('NSDate', refTime)
  const locB = sendWithDoubles(
    send(cls('CLLocation'), 'alloc'),
    'initWithCoordinate:altitude:horizontalAccuracy:verticalAccuracy:timestamp:',
    [37.7749, -122.4194, 42.5, 8.0, 12.0],
    [ts]
  ).x0
  const coordB = sendWithDoubles(locB, 'coordinate')
  assert.equal(coordB.d0, 37.7749)
  assert.equal(coordB.d1, -122.4194)
  assert.equal(sendWithDoubles(locB, 'altitude').d0, 42.5)
  assert.equal(sendWithDoubles(locB, 'horizontalAccuracy').d0, 8.0)
  assert.equal(sendWithDoubles(locB, 'verticalAccuracy').d0, 12.0)
  assert.equal(sendWithDoubles(locB, 'speed').d0, -1)
  assert.equal(sendWithDoubles(locB, 'course').d0, -1)
  const gotTs = send(locB, 'timestamp')
  assert.equal(guest.objects.get(gotTs)?.value, refTime)

  // distanceFromLocation: matches Haversine exactly
  const dist = sendWithDoubles(locA, 'distanceFromLocation:', [], [locB]).d0
  const expected = haversineMeters(37.3346, -122.0090, 37.7749, -122.4194)
  assert.ok(Math.abs(dist - expected) < 1e-6)

  // CLCircularRegion containment check
  const region = sendWithDoubles(
    send(cls('CLCircularRegion'), 'alloc'),
    'initWithCenter:radius:identifier:',
    [37.3346, -122.0090, 500],
    [str('apple-park')]
  ).x0
  assert.equal(sendWithDoubles(region, 'containsCoordinate:', [37.3350, -122.0090]).x0, 1)
  assert.equal(sendWithDoubles(region, 'containsCoordinate:', [37.7749, -122.4194]).x0, 0)
})

// ============================================================================
// 3. CLLocationManager Authorization, Live Updates, Presets & Denied Mode
// ============================================================================
test('CLLocationManager authorizes, delivers live updates on setSimulatedLocation and respects distanceFilter', t => {
  const { guest, cls, prop, send, sendWithDoubles, makeDelegate, drainWork } = fixture(t)

  assert.equal(send(cls('CLLocationManager'), 'locationServicesEnabled'), 1)
  assert.equal(send(cls('CLLocationManager'), 'authorizationStatus'), 0) // notDetermined

  const mgr = send(send(cls('CLLocationManager'), 'alloc'), 'init')
  assert.equal(send(mgr, 'accuracyAuthorization'), 0) // fullAccuracy

  sendWithDoubles(mgr, 'setDesiredAccuracy:', [10.0])
  assert.equal(sendWithDoubles(mgr, 'desiredAccuracy').d0, 10.0)
  sendWithDoubles(mgr, 'setDistanceFilter:', [1000.0])
  assert.equal(sendWithDoubles(mgr, 'distanceFilter').d0, 1000.0)

  const authDelegate = makeDelegate(['locationManagerDidChangeAuthorization:'])
  send(mgr, 'setDelegate:', authDelegate.target)
  assert.equal(send(mgr, 'delegate'), authDelegate.target)

  send(mgr, 'requestWhenInUseAuthorization')
  assert.equal(send(mgr, 'authorizationStatus'), 4) // authorizedWhenInUse
  assert.equal(send(cls('CLLocationManager'), 'authorizationStatus'), 4)
  drainWork()
  assert.equal(authDelegate.count(), 1)
  assert.equal(authDelegate.lastSel(), 'locationManagerDidChangeAuthorization:')
  assert.equal(authDelegate.lastArg0(), mgr)

  // Upgrade to Always authorization
  send(mgr, 'requestAlwaysAuthorization')
  assert.equal(send(mgr, 'authorizationStatus'), 3) // authorizedAlways
  drainWork()
  assert.equal(authDelegate.count(), 2)

  // Switch to update delegate and start updating location
  const updateDelegate = makeDelegate(['locationManager:didUpdateLocations:', 'locationManager:didUpdateHeading:'])
  send(mgr, 'setDelegate:', updateDelegate.target)
  send(mgr, 'startUpdatingLocation')
  drainWork()
  assert.equal(updateDelegate.count(), 1)
  assert.equal(updateDelegate.lastSel(), 'locationManager:didUpdateLocations:')
  const firstArr = prop(updateDelegate.lastArg1())
  assert.equal(firstArr.length, 1)
  const firstCoord = sendWithDoubles(firstArr[0], 'coordinate')
  assert.equal(firstCoord.d0, LOCATION_PRESETS.cupertino.latitude)
  assert.equal(firstCoord.d1, LOCATION_PRESETS.cupertino.longitude)

  // Small move (< 1000m distanceFilter) should be filtered out
  setSimulatedLocation(guest, { latitude: 37.3347, longitude: -122.0091 })
  drainWork()
  assert.equal(updateDelegate.count(), 1)

  // Large move to San Francisco preset should fire delegate update
  setSimulatedLocation(guest, 'san_francisco')
  drainWork()
  assert.equal(updateDelegate.count(), 2)
  const sfArr = prop(updateDelegate.lastArg1())
  const sfCoord = sendWithDoubles(sfArr[0], 'coordinate')
  assert.equal(sfCoord.d0, LOCATION_PRESETS.san_francisco.latitude)
  assert.equal(sfCoord.d1, LOCATION_PRESETS.san_francisco.longitude)

  // Stop updating -> further moves do not trigger delegate
  send(mgr, 'stopUpdatingLocation')
  setSimulatedLocation(guest, 'tokyo')
  drainWork()
  assert.equal(updateDelegate.count(), 2)

  // One-shot requestLocation still delivers current Tokyo location
  send(mgr, 'requestLocation')
  drainWork()
  assert.equal(updateDelegate.count(), 3)
  const tokyoArr = prop(updateDelegate.lastArg1())
  const tokyoCoord = sendWithDoubles(tokyoArr[0], 'coordinate')
  assert.equal(tokyoCoord.d0, LOCATION_PRESETS.tokyo.latitude)
  assert.equal(tokyoCoord.d1, LOCATION_PRESETS.tokyo.longitude)

  // Heading updates
  send(mgr, 'startUpdatingHeading')
  drainWork()
  assert.equal(updateDelegate.count(), 4)
  assert.equal(updateDelegate.lastSel(), 'locationManager:didUpdateHeading:')
  send(mgr, 'stopUpdatingHeading')
})

test('CLLocationManager honors denied and granted permissions options', t => {
  const { cls, prop, send, makeDelegate, drainWork } = fixture(t, {
    permissions: { location: 'denied' },
  })

  assert.equal(send(cls('CLLocationManager'), 'authorizationStatus'), 2) // denied
  const mgr = send(cls('CLLocationManager'), 'new')
  const del = makeDelegate(['locationManagerDidChangeAuthorization:', 'locationManager:didFailWithError:'])
  send(mgr, 'setDelegate:', del.target)

  assert.equal(send(mgr, 'location'), 0)

  send(mgr, 'requestWhenInUseAuthorization')
  assert.equal(send(mgr, 'authorizationStatus'), 2)
  drainWork()
  assert.equal(del.count(), 1)
  assert.equal(del.lastSel(), 'locationManagerDidChangeAuthorization:')

  send(mgr, 'startUpdatingLocation')
  drainWork()
  assert.equal(del.count(), 2)
  assert.equal(del.lastSel(), 'locationManager:didFailWithError:')
  const err = prop(del.lastArg1())
  assert.equal(err.domain, 'kCLErrorDomain')
  assert.equal(err.code, 1)
})

// ============================================================================
// 4. CLGeocoder & CLPlacemark
// ============================================================================
test('CLGeocoder performs reverse and forward geocoding into CLPlacemark objects', t => {
  const { cls, str, prop, send, sendWithDoubles, makeBlock, drainWork } = fixture(t)

  const geocoder = send(cls('CLGeocoder'), 'new')

  // Reverse geocode Apple Park
  const cupertinoLoc = sendWithDoubles(
    send(cls('CLLocation'), 'alloc'),
    'initWithLatitude:longitude:',
    [37.3346, -122.0090]
  ).x0
  const revBlock = makeBlock(true)
  send(geocoder, 'reverseGeocodeLocation:completionHandler:', cupertinoLoc, revBlock.block)
  revBlock.wipe() // verify stack block retention
  drainWork()
  assert.equal(revBlock.count(), 1)
  assert.equal(revBlock.arg2(), 0)
  const revArr = prop(revBlock.arg1())
  assert.equal(revArr.length, 1)
  const pm = revArr[0]
  assert.equal(prop(send(pm, 'name')), 'Apple Park')
  assert.equal(prop(send(pm, 'locality')), 'Cupertino')
  assert.equal(prop(send(pm, 'administrativeArea')), 'CA')
  assert.equal(prop(send(pm, 'country')), 'United States')
  assert.equal(prop(send(pm, 'ISOcountryCode')), 'US')
  assert.equal(prop(send(pm, 'postalCode')), '95014')
  const pmLoc = send(pm, 'location')
  assert.equal(sendWithDoubles(pmLoc, 'coordinate').d0, 37.3346)

  // Forward geocode "London"
  const fwdBlock = makeBlock(false)
  send(geocoder, 'geocodeAddressString:completionHandler:', str('London, UK'), fwdBlock.block)
  drainWork()
  assert.equal(fwdBlock.count(), 1)
  assert.equal(fwdBlock.arg2(), 0)
  const londonPm = prop(fwdBlock.arg1())[0]
  assert.equal(prop(send(londonPm, 'locality')), 'London')
  assert.equal(prop(send(londonPm, 'ISOcountryCode')), 'GB')
  assert.equal(sendWithDoubles(send(londonPm, 'location'), 'coordinate').d0, LOCATION_PRESETS.london.latitude)

  // Forward geocode unknown address -> error
  const failBlock = makeBlock(false)
  send(geocoder, 'geocodeAddressString:completionHandler:', str('Atlantis Nowhere 99999'), failBlock.block)
  drainWork()
  assert.equal(failBlock.count(), 1)
  assert.equal(failBlock.arg1(), 0)
  const geoErr = prop(failBlock.arg2())
  assert.equal(geoErr.domain, 'kCLErrorDomain')
  assert.equal(geoErr.code, 8)
})

// ============================================================================
// 5. LocalAuthentication (LAContext)
// ============================================================================
test('LAContext supports Face ID, Touch ID, deferred deliverBiometricsResult and auto-match', t => {
  // Deferred async resolution (default Face ID)
  const f1 = fixture(t)
  const ctx = f1.send(f1.send(f1.cls('LAContext'), 'alloc'), 'init')
  assert.equal(f1.send(ctx, 'biometryType'), 2) // FaceID
  const errOut = f1.guest.alloc(8)
  f1.guest.put(errOut, 0)
  assert.equal(f1.send(ctx, 'canEvaluatePolicy:error:', 1, errOut), 1)
  assert.equal(f1.guest.ptr(errOut), 0)

  f1.send(ctx, 'setLocalizedFallbackTitle:', f1.str('Use Passcode'))
  f1.send(ctx, 'setLocalizedCancelTitle:', f1.str('Not Now'))
  assert.equal(f1.prop(f1.send(ctx, 'localizedFallbackTitle')), 'Use Passcode')
  assert.equal(f1.prop(f1.send(ctx, 'localizedCancelTitle')), 'Not Now')

  // Deferred match
  const matchBlock = f1.makeBlock(true)
  f1.send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, f1.str('Unlock Vault'), matchBlock.block)
  matchBlock.wipe()
  assert.equal(matchBlock.count(), 0)
  assert.equal(deliverBiometricsResult(f1.guest, true), true)
  assert.equal(deliverBiometricsResult(f1.guest, false), false) // nothing else pending
  assert.equal(matchBlock.count(), 1)
  assert.equal(matchBlock.arg1(), 1)
  assert.equal(matchBlock.arg2(), 0)

  // Deferred mismatch -> LAErrorAuthenticationFailed (-1)
  const failBlock = f1.makeBlock(false)
  f1.send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, f1.str('Confirm Transfer'), failBlock.block)
  assert.equal(deliverBiometricsResult(f1.guest, false), true)
  assert.equal(failBlock.count(), 1)
  assert.equal(failBlock.arg1(), 0)
  const authErr = f1.prop(failBlock.arg2())
  assert.equal(authErr.domain, 'LAErrorDomain')
  assert.equal(authErr.code, -1)
  assert.equal(f1.prop(f1.send(failBlock.arg2(), 'domain')), 'LAErrorDomain')

  // The user closes the sheet -> LAErrorUserCancel (-2)
  const dismissBlock = f1.makeBlock(false)
  f1.send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, f1.str('Confirm Transfer'), dismissBlock.block)
  assert.equal(deliverBiometricsResult(f1.guest, 'cancelled'), true)
  assert.equal(dismissBlock.count(), 1)
  assert.equal(dismissBlock.arg1(), 0)
  assert.equal(f1.prop(dismissBlock.arg2()).code, -2)

  // Pending prompt cancelled when context is invalidated -> LAErrorAppCancel (-9)
  const cancelBlock = f1.makeBlock(false)
  f1.send(ctx, 'evaluatePolicy:localizedReason:reply:', 1, f1.str('Pending Prompt'), cancelBlock.block)
  f1.send(ctx, 'invalidate')
  f1.drainWork()
  assert.equal(cancelBlock.count(), 1)
  assert.equal(cancelBlock.arg1(), 0)
  assert.equal(f1.prop(cancelBlock.arg2()).domain, 'LAErrorDomain')
  assert.equal(f1.prop(cancelBlock.arg2()).code, -9)

  // Invalidated context -> subsequent canEvaluatePolicy returns 0 with LAErrorInvalidContext (-10)
  assert.equal(f1.send(ctx, 'canEvaluatePolicy:error:', 1, errOut), 0)
  assert.equal(f1.prop(f1.guest.ptr(errOut)).code, -10)

  // Touch ID + biometricsAutoMatch: true & false
  const f2 = fixture(t, { biometricsKind: 'touchid', biometricsAutoMatch: true })
  const ctx2 = f2.send(f2.cls('LAContext'), 'new')
  assert.equal(f2.send(ctx2, 'biometryType'), 1) // TouchID
  const autoBlock = f2.makeBlock(false)
  f2.send(ctx2, 'evaluatePolicy:localizedReason:reply:', 1, f2.str('Sign In'), autoBlock.block)
  f2.drainWork()
  assert.equal(autoBlock.count(), 1)
  assert.equal(autoBlock.arg1(), 1)
  assert.equal(autoBlock.arg2(), 0)

  const f2Fail = fixture(t, { biometricsKind: 'touchid', biometricsAutoMatch: false })
  const ctx2Fail = f2Fail.send(f2Fail.cls('LAContext'), 'new')
  const autoFailBlock = f2Fail.makeBlock(false)
  f2Fail.send(ctx2Fail, 'evaluatePolicy:localizedReason:reply:', 1, f2Fail.str('Sign In'), autoFailBlock.block)
  f2Fail.drainWork()
  assert.equal(autoFailBlock.count(), 1)
  assert.equal(autoFailBlock.arg1(), 0)
  assert.equal(f2Fail.prop(autoFailBlock.arg2()).domain, 'LAErrorDomain')
  assert.equal(f2Fail.prop(autoFailBlock.arg2()).code, -1)

  // Biometrics not enrolled -> biometryType 0, canEvaluatePolicy returns 0 with LAErrorBiometryNotEnrolled (-7)
  const f3 = fixture(t, { biometricsEnrolled: false })
  const ctx3 = f3.send(f3.cls('LAContext'), 'new')
  assert.equal(f3.send(ctx3, 'biometryType'), 0)
  const errOut3 = f3.guest.alloc(8)
  f3.guest.put(errOut3, 0)
  assert.equal(f3.send(ctx3, 'canEvaluatePolicy:error:', 1, errOut3), 0)
  const notEnrolledErr = f3.prop(f3.guest.ptr(errOut3))
  assert.equal(notEnrolledErr.domain, 'LAErrorDomain')
  assert.equal(notEnrolledErr.code, -7)
})

// ============================================================================
// 6. StoreKit Sandbox Simulator + Swift StoreKit 2 Helpers
// ============================================================================
test('StoreKit executes product requests, sandbox purchases, transaction finishing, restores and StoreKit 2 helpers', t => {
  const { guest, events, cls, str, prop, send, sendWithDoubles, callImportWithDoubles, makeDelegate, drainWork } = fixture(t, {
    storeKitProducts: [
      {
        productIdentifier: 'com.example.pro',
        localizedTitle: 'Pro Unlock',
        localizedDescription: 'Unlock all Pro features',
        price: 9.99,
        priceLocale: 'en-US',
      },
      {
        productIdentifier: 'com.example.coins100',
        localizedTitle: '100 Coins',
        localizedDescription: 'Pack of 100 coins',
        price: 1.99,
      },
    ],
  })

  // Product request with 1 valid + 1 invalid ID
  const idsSet = guest.object('NSSet', [str('com.example.pro'), str('com.example.nonexistent')])
  const req = send(send(cls('SKProductsRequest'), 'alloc'), 'initWithProductIdentifiers:', idsSet)
  const reqDelegate = makeDelegate(['productsRequest:didReceiveResponse:'])
  send(req, 'setDelegate:', reqDelegate.target)
  assert.equal(send(req, 'delegate'), reqDelegate.target)
  send(req, 'start')
  drainWork()
  assert.equal(reqDelegate.count(), 1)
  assert.equal(reqDelegate.lastSel(), 'productsRequest:didReceiveResponse:')

  const resp = reqDelegate.lastArg1()
  const productsArr = prop(send(resp, 'products'))
  const invalidArr = prop(send(resp, 'invalidProductIdentifiers'))
  assert.equal(productsArr.length, 1)
  assert.equal(invalidArr.length, 1)
  assert.equal(prop(invalidArr[0]), 'com.example.nonexistent')

  const proProduct = productsArr[0]
  assert.equal(prop(send(proProduct, 'productIdentifier')), 'com.example.pro')
  assert.equal(prop(send(proProduct, 'localizedTitle')), 'Pro Unlock')
  assert.equal(prop(send(proProduct, 'localizedDescription')), 'Unlock all Pro features')
  const priceObj = send(proProduct, 'price')
  assert.equal(sendWithDoubles(priceObj, 'doubleValue').d0, 9.99)
  assert.equal(prop(send(proProduct, 'priceLocale')), 'en-US')

  // Cancelled SKProductsRequest delivers nothing
  const cancelledReq = send(send(cls('SKProductsRequest'), 'alloc'), 'initWithProductIdentifiers:', idsSet)
  const cancelledDel = makeDelegate(['productsRequest:didReceiveResponse:'])
  send(cancelledReq, 'setDelegate:', cancelledDel.target)
  send(cancelledReq, 'start')
  send(cancelledReq, 'cancel')
  drainWork()
  assert.equal(cancelledDel.count(), 0)

  // SKPaymentQueue sandbox purchase + observer + finishTransaction + restore
  assert.equal(send(cls('SKPaymentQueue'), 'canMakePayments'), 1)
  const queue = send(cls('SKPaymentQueue'), 'defaultQueue')
  const txObserver = makeDelegate(['paymentQueue:updatedTransactions:'])
  send(queue, 'addTransactionObserver:', txObserver.target)

  const payment = send(cls('SKPayment'), 'paymentWithProduct:', proProduct)
  assert.equal(prop(send(payment, 'productIdentifier')), 'com.example.pro')
  assert.equal(send(payment, 'quantity'), 1)

  send(queue, 'addPayment:', payment)
  assert.equal(prop(send(queue, 'transactions')).length, 1)
  drainWork()
  assert.equal(txObserver.count(), 1)
  assert.equal(txObserver.lastSel(), 'paymentQueue:updatedTransactions:')
  const purchasedTx = prop(txObserver.lastArg1())[0]
  assert.equal(send(purchasedTx, 'transactionState'), 1) // purchased
  assert.match(prop(send(purchasedTx, 'transactionIdentifier')), /^sim-tx-/)
  assert.equal(send(purchasedTx, 'payment'), payment)
  assert.equal(send(purchasedTx, 'error'), 0)

  // Finish transaction removes it from active queue
  send(queue, 'finishTransaction:', purchasedTx)
  assert.equal(prop(send(queue, 'transactions')).length, 0)

  // Restore completed transactions delivers state=3 (restored)
  send(queue, 'restoreCompletedTransactions')
  drainWork()
  assert.equal(txObserver.count(), 2)
  const restoredTx = prop(txObserver.lastArg1())[0]
  assert.equal(send(restoredTx, 'transactionState'), 3) // restored
  assert.equal(prop(send(send(restoredTx, 'payment'), 'productIdentifier')), 'com.example.pro')

  // Remove observer stops notifications
  send(queue, 'removeTransactionObserver:', txObserver.target)
  send(queue, 'addPayment:', payment)
  drainWork()
  assert.equal(txObserver.count(), 2)

  // SKStoreReviewController
  send(cls('SKStoreReviewController'), 'requestReview')
  send(cls('SKStoreReviewController'), 'requestReviewInScene:', 0)
  const reviewEvents = events.filter(e => e.kind === 'storekit.reviewRequested')
  assert.equal(reviewEvents.length, 2)

  // Swift StoreKit 2 helpers: Product.products & Transaction.currentEntitlements
  const sk2Ids = guest.object('NSArray', [str('com.example.pro'), str('com.example.coins100')])
  const sk2ProductsPtr = callImportWithDoubles('StoreKit.Product.products', [], [sk2Ids]).x0
  const sk2Products = prop(sk2ProductsPtr)
  assert.equal(sk2Products.length, 2)
  assert.equal(prop(send(sk2Products[1], 'localizedTitle')), '100 Coins')

  const entitlementsPtr = callImportWithDoubles('StoreKit.Transaction.currentEntitlements').x0
  const entitlements = prop(entitlementsPtr)
  assert.ok(entitlements.length >= 1)
  assert.equal(prop(send(send(entitlements[0], 'payment'), 'productIdentifier')), 'com.example.pro')
})

// ============================================================================
// 7. CoreMotion (CMMotionManager)
// ============================================================================
test('CMMotionManager reports sensor availability, active state, D0-D2 acceleration/gyro/deviceMotion and block updates', t => {
  const { cls, send, sendWithDoubles, makeBlock, drainWork } = fixture(t)

  const mm = send(send(cls('CMMotionManager'), 'alloc'), 'init')
  assert.equal(send(mm, 'isAccelerometerAvailable'), 1)
  assert.equal(send(mm, 'isGyroAvailable'), 1)
  assert.equal(send(mm, 'isDeviceMotionAvailable'), 1)
  assert.equal(send(mm, 'isAccelerometerActive'), 0)

  sendWithDoubles(mm, 'setAccelerometerUpdateInterval:', [0.02])
  assert.equal(sendWithDoubles(mm, 'accelerometerUpdateInterval').d0, 0.02)

  send(mm, 'startAccelerometerUpdates')
  assert.equal(send(mm, 'isAccelerometerActive'), 1)

  const accelData = send(mm, 'accelerometerData')
  const accel = sendWithDoubles(accelData, 'acceleration')
  assert.equal(accel.d0, 0)
  assert.equal(accel.d1, -1)
  assert.equal(accel.d2, 0)

  const accelBlock = makeBlock(true)
  send(mm, 'startAccelerometerUpdatesToQueue:withHandler:', 0, accelBlock.block)
  accelBlock.wipe()
  drainWork()
  assert.equal(accelBlock.count(), 1)
  assert.equal(accelBlock.arg2(), 0)
  const blockAccel = sendWithDoubles(accelBlock.arg1(), 'acceleration')
  assert.equal(blockAccel.d0, 0)
  assert.equal(blockAccel.d1, -1)
  assert.equal(blockAccel.d2, 0)

  send(mm, 'stopAccelerometerUpdates')
  assert.equal(send(mm, 'isAccelerometerActive'), 0)

  // Gyro and DeviceMotion
  const gyro = sendWithDoubles(send(mm, 'gyroData'), 'rotationRate')
  assert.equal(gyro.d0, 0)
  assert.equal(gyro.d1, 0)
  assert.equal(gyro.d2, 0)

  send(mm, 'startDeviceMotionUpdates')
  const dm = send(mm, 'deviceMotion')
  const grav = sendWithDoubles(dm, 'gravity')
  assert.equal(grav.d0, 0)
  assert.equal(grav.d1, -1)
  assert.equal(grav.d2, 0)
  const att = send(dm, 'attitude')
  assert.equal(sendWithDoubles(att, 'roll').d0, 0)
  send(mm, 'stopDeviceMotionUpdates')
})

// ============================================================================
// 8. GameKit (GKLocalPlayer)
// ============================================================================
test('GKLocalPlayer provides a clean Simulator sandbox player and invokes authenticateHandler', t => {
  const { cls, prop, send, makeBlock, drainWork } = fixture(t)

  const player = send(cls('GKLocalPlayer'), 'localPlayer')
  assert.equal(send(player, 'isAuthenticated'), 1)
  assert.equal(prop(send(player, 'alias')), 'SimulatorPlayer')
  assert.equal(prop(send(player, 'displayName')), 'Simulator Player')
  assert.equal(prop(send(player, 'gamePlayerID')), 'G:simulator-game-player-0001')
  assert.equal(prop(send(player, 'teamPlayerID')), 'T:simulator-team-player-0001')

  const authBlock = makeBlock(true)
  send(player, 'setAuthenticateHandler:', authBlock.block)
  authBlock.wipe()
  assert.notEqual(send(player, 'authenticateHandler'), 0)
  drainWork()
  assert.equal(authBlock.count(), 1)
  assert.equal(authBlock.arg1(), 0) // no sign-in VC needed
  assert.equal(authBlock.arg2(), 0) // no error

  // Unauthenticated GameKit mode delivers GKErrorDomain error
  const fUnauth = fixture(t, { gameKitAuthenticated: false })
  const unauthPlayer = fUnauth.send(fUnauth.cls('GKLocalPlayer'), 'localPlayer')
  assert.equal(fUnauth.send(unauthPlayer, 'isAuthenticated'), 0)
  const unauthBlock = fUnauth.makeBlock(false)
  fUnauth.send(unauthPlayer, 'setAuthenticateHandler:', unauthBlock.block)
  fUnauth.drainWork()
  assert.equal(unauthBlock.count(), 1)
  assert.equal(fUnauth.prop(unauthBlock.arg2()).domain, 'GKErrorDomain')
})

// ============================================================================
// 9. Edge Cases: Permission Prompts, Validation, Disabled Payments & 4-Arg Hooks
// ============================================================================
test('handles location permission grant/ask, coordinate validation, disabled StoreKit payments and 4-arg message hooks', t => {
  // Pre-granted location permission starts at status 4
  const fGranted = fixture(t, { permissions: { location: 'granted' } })
  assert.equal(fGranted.send(fGranted.cls('CLLocationManager'), 'authorizationStatus'), 4)
  assert.throws(() => setSimulatedLocation(fGranted.guest, 'atlantis'), RangeError)
  assert.throws(() => setSimulatedLocation(fGranted.guest, { latitude: 120, longitude: 0 }), RangeError)
  const ny = setSimulatedLocation(fGranted.guest, 'New York')
  assert.equal(ny.latitude, LOCATION_PRESETS.new_york.latitude)

  // Explicit 'ask' permission invokes host permission prompt
  const prompts = []
  const fAsk = fixture(t, {
    permissions: { location: 'ask' },
    permission: key => prompts.push(key),
  })
  const askMgr = fAsk.send(fAsk.cls('CLLocationManager'), 'new')
  fAsk.send(askMgr, 'requestWhenInUseAuthorization')
  assert.deepEqual(prompts, ['location'])
  assert.equal(fAsk.send(askMgr, 'authorizationStatus'), 0)

  // Disabled StoreKit payments produces failed transaction (state=2, SKErrorDomain)
  const fNoPay = fixture(t, { canMakePayments: false })
  assert.equal(fNoPay.send(fNoPay.cls('SKPaymentQueue'), 'canMakePayments'), 0)
  const q = fNoPay.send(fNoPay.cls('SKPaymentQueue'), 'defaultQueue')
  const obs = fNoPay.makeDelegate(['paymentQueue:updatedTransactions:'])
  fNoPay.send(q, 'addTransactionObserver:', obs.target)
  const pay = fNoPay.send(fNoPay.cls('SKPayment'), 'paymentWithProductIdentifier:', fNoPay.str('com.example.pro'))
  fNoPay.send(q, 'addPayment:', pay)
  fNoPay.drainWork()
  assert.equal(obs.count(), 1)
  const failedTx = fNoPay.prop(obs.lastArg1())[0]
  assert.equal(fNoPay.send(failedTx, 'transactionState'), 2) // failed
  assert.equal(fNoPay.prop(fNoPay.send(failedTx, 'error')).domain, 'SKErrorDomain')

  // Verify 4-arg message signature compatibility: locationMessage(g, obj, name, selector) & storeKitMessage(g, obj, name, selector)
  assert.equal(locationMessage(fGranted.guest, fGranted.cls('CLLocationManager'), 'CLLocationManager', 'locationServicesEnabled'), true)
  assert.equal(storeKitMessage(fGranted.guest, fGranted.cls('SKPaymentQueue'), 'SKPaymentQueue', 'canMakePayments'), true)
})
