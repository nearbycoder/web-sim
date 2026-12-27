import makeOilBridge from './wasm/ios-oil-bridge.mjs'

// Host references belong to a single synchronous Oil entry. Keep the stack
// per module so an exception or nested guest call cannot retire an outer
// frame's values. Zero denotes absence. A serializer can keep null distinct
// from undefined. Never retain a handle across await.
const oilBridge=makeOilBridge({})
export function oilRefs({ preserveNull = false } = {}) {
  /** @type {any[]} */
  const refs = [undefined]
  const pin = value => {
    const handle=oilBridge.ref_handle(
      preserveNull?1:0,
      value===undefined?1:0,
      value===null?1:0,
      refs.length)
    if(!handle)return 0
    refs.push(value)
    return handle
  }
  function call(fn, ...args) {
    const mark = refs.length
    try { return fn(...args.map(pin)) } finally { refs.length = mark }
  }
  function value(fn, ...args) {
    return call((...handles) => refs[fn(...handles)], ...args)
  }

  // Method names and property names for writes are compiled literals. Only
  // synchronous adapters opt into invocation. The caller owns async work.
  const invoke = (i, key, ...args) => pin(refs[i][key](...args.map(j => refs[j])))
  const methods = {invoke0:invoke, invoke1:invoke, invoke2:invoke, invoke3:invoke}

  // Domain-specific operations stay with their respective adapters.
  const access = {
    prop: (i, k) => pin(refs[i]?.[k]),
    put: (i, k, v) => { refs[i][k] = refs[v] },
    number: (i, k) => Number.isSafeInteger(refs[i]?.[k]) ? refs[i][k] : 0,
    put_number: (i, k, n) => { refs[i][k] = n },
    text: pin,
    boolean_ref: pin,
    signed_ref: pin,
    is_boolean: i => typeof refs[i] === 'boolean',
    format: (pattern, ...args) => pin(pattern.replace(/%([1-3])/g, (_, n) => refs[args[n-1]])),
    is_text: (i, s) => refs[i] === s,
    truth: i => !!refs[i],
    same: (a, b) => refs[a] === refs[b],
    same_field: (a, b, k) => refs[a]?.[k] === refs[b]?.[k],
    replace: (i, j, v) => { refs[i][j] = refs[v] },
    size: i => refs[i]?.length ?? 0,
    item: (i, j) => pin(refs[i][j]),
    object: () => pin({}),
    new_map: () => pin(new Map()),
    map_get: (i, key) => pin(refs[i].get(refs[key])),
    map_set: (i, key, value) => refs[i].set(refs[key], refs[value]),
    map_delete: (i, key) => refs[i].delete(refs[key]),
    map_clear: i => refs[i].clear(),
    map_keys: i => pin([...refs[i].keys()]),
    map_values: i => pin([...refs[i].values()]),
    map_size: i => refs[i].size,
    concat: (a, b) => pin(refs[a] + refs[b]),
    map_has: (i, key) => refs[i].has(refs[key]),
    entries: i => pin(Object.fromEntries(refs[i])),
    put_bool: (i, k, v) => { refs[i][k] = v },
    put_null: (i, k) => { refs[i][k] = null },
    includes: (i, term) => refs[i].includes(refs[term]),
    copy: i => pin({ ...refs[i] }),
    keys: i => pin(Object.keys(refs[i])),
    drop_key: (i, k) => { delete refs[i][refs[k]] },
    has_prefix: (i, s) => refs[i].startsWith(s),
    array: () => pin([]),
    join: (i, s) => pin(refs[i].join(s)),
    integer: pin,
    is_integer: i => Number.isSafeInteger(refs[i]),
    is_date: i => refs[i] instanceof Date,
    is_array: i => Array.isArray(refs[i]),
    is_string: i => typeof refs[i] === 'string',
    append: (i, v) => refs[i].push(refs[v]),
    slice: (i, start, end) => pin(refs[i].slice(start, end)),
    code_unit: (i, index) => refs[i].charCodeAt(index),
    lower: i => pin(refs[i].toLowerCase()),
    stringify: i => pin(String(refs[i])),
    by_key: (i, k) => pin(refs[i][refs[k]]),
  }
  return { refs, pin, call, value, access, methods }
}
