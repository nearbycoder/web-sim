import { invokeGuestBlock, retainGuestBlock } from './services.mjs'

const encoder = new TextEncoder()
const MAX_NW_BUFFER_LEN = 16777216

// ============================================================================
// 1. Apple Network.framework Constants
// ============================================================================

export const NW_PATH_STATUS = Object.freeze({
  invalid: 0,
  satisfied: 1,
  unsatisfied: 2,
  satisfiable: 3,
})

export const NW_INTERFACE_TYPE = Object.freeze({
  other: 0,
  wifi: 1,
  cellular: 2,
  wired: 3,
  loopback: 4,
})

export const NW_CONNECTION_STATE = Object.freeze({
  invalid: 0,
  waiting: 1,
  preparing: 2,
  ready: 3,
  failed: 4,
  cancelled: 5,
})

export const NW_LISTENER_STATE = Object.freeze({
  invalid: 0,
  waiting: 1,
  ready: 2,
  failed: 3,
  cancelled: 4,
})

export const NW_BROWSER_STATE = Object.freeze({
  invalid: 0,
  ready: 1,
  failed: 2,
  cancelled: 3,
  waiting: 4,
})

export const NW_ENDPOINT_TYPE = Object.freeze({
  invalid: 0,
  address: 1,
  host: 2,
  bonjourService: 3,
  url: 4,
})

export const NW_BROWSE_RESULT_CHANGE = Object.freeze({
  invalid: 0x00,
  identical: 0x01,
  resultAdded: 0x02,
  resultRemoved: 0x04,
  interfaceAdded: 0x08,
  interfaceRemoved: 0x10,
  txtRecordChanged: 0x20,
})

const NW_ERROR_DOMAIN_POSIX = 1

const NETWORK_CLASSES = new Set([
  'NWPathMonitor',
  'NWPath',
  'NWInterface',
  'NWEndpoint',
  'NWParameters',
  'NWProtocolStack',
  'NWConnection',
  'NWListener',
  'NWBrowser',
  'NWBrowseDescriptor',
  'NWAdvertiseDescriptor',
  'NWBrowseResult',
  'NWTXTRecord',
  'NWContentContext',
  'NWError',
  'OS_nw_path_monitor',
  'OS_nw_path',
  'OS_nw_interface',
  'OS_nw_endpoint',
  'OS_nw_parameters',
  'OS_nw_protocol_stack',
  'OS_nw_connection',
  'OS_nw_listener',
  'OS_nw_browser',
  'OS_nw_browse_descriptor',
  'OS_nw_advertise_descriptor',
  'OS_nw_browse_result',
  'OS_nw_txt_record',
  'OS_nw_content_context',
  'OS_nw_error',
  'OS_dispatch_data',
])

export const networkHostNames = new Set([
  // C API — NWPathMonitor & NWPath
  '_nw_path_monitor_create',
  '_nw_path_monitor_create_with_type',
  '_nw_path_monitor_prohibit_interface_type',
  '_nw_path_monitor_set_update_handler',
  '_nw_path_monitor_set_cancel_handler',
  '_nw_path_monitor_set_queue',
  '_nw_path_monitor_start',
  '_nw_path_monitor_cancel',
  '_nw_path_get_status',
  '_nw_path_is_expensive',
  '_nw_path_is_constrained',
  '_nw_path_uses_interface_type',
  '_nw_path_supports_ipv4',
  '_nw_path_supports_ipv6',
  '_nw_path_supports_dns',
  '_nw_path_is_equal',
  '_nw_path_enumerate_interfaces',
  '_nw_interface_get_type',
  '_nw_interface_get_name',
  '_nw_interface_get_index',

  // C API — NWEndpoint & NWParameters
  '_nw_endpoint_create_host',
  '_nw_endpoint_create_bonjour_service',
  '_nw_endpoint_create_url',
  '_nw_endpoint_get_hostname',
  '_nw_endpoint_get_port',
  '_nw_endpoint_get_port_string',
  '_nw_endpoint_get_type',
  '_nw_endpoint_get_url',
  '_nw_endpoint_get_bonjour_service_name',
  '_nw_endpoint_get_bonjour_service_type',
  '_nw_endpoint_get_bonjour_service_domain',
  '_nw_parameters_create',
  '_nw_parameters_create_secure_tcp',
  '_nw_parameters_create_secure_udp',
  '_nw_parameters_create_legacy_tcp_socket',
  '_nw_parameters_set_include_peer_to_peer',
  '_nw_parameters_get_include_peer_to_peer',
  '_nw_parameters_set_allow_local_endpoint_reuse',
  '_nw_parameters_set_required_interface_type',
  '_nw_parameters_set_prohibit_expensive',
  '_nw_parameters_set_prohibit_constrained',
  '_nw_parameters_set_local_endpoint',
  '_nw_parameters_copy_default_protocol_stack',
  '_nw_parameters_set_service_class',

  // C API — NWConnection
  '_nw_connection_create',
  '_nw_connection_set_queue',
  '_nw_connection_set_state_changed_handler',
  '_nw_connection_set_viability_changed_handler',
  '_nw_connection_set_better_path_available_handler',
  '_nw_connection_start',
  '_nw_connection_send',
  '_nw_connection_receive',
  '_nw_connection_receive_message',
  '_nw_connection_cancel',
  '_nw_connection_force_cancel',
  '_nw_connection_copy_endpoint',
  '_nw_connection_copy_parameters',
  '_nw_connection_copy_current_path',

  // C API — NWBrowser & Bonjour Descriptors
  '_nw_browser_create',
  '_nw_browser_create_descriptor',
  '_nw_browse_descriptor_create_bonjour_service',
  '_nw_browse_descriptor_set_include_txt_record',
  '_nw_browse_descriptor_get_include_txt_record',
  '_nw_browse_descriptor_get_bonjour_service_type',
  '_nw_browse_descriptor_get_bonjour_service_domain',
  '_nw_browser_set_browse_results_changed_handler',
  '_nw_browser_set_state_changed_handler',
  '_nw_browser_set_queue',
  '_nw_browser_start',
  '_nw_browser_cancel',
  '_nw_browse_result_copy_endpoint',
  '_nw_browse_result_get_changes',
  '_nw_browse_result_copy_txt_record_object',
  '_nw_advertise_descriptor_create_bonjour_service',

  // C API — NWListener
  '_nw_listener_create',
  '_nw_listener_create_with_port',
  '_nw_listener_set_queue',
  '_nw_listener_set_state_changed_handler',
  '_nw_listener_set_new_connection_handler',
  '_nw_listener_set_advertise_descriptor',
  '_nw_listener_start',
  '_nw_listener_cancel',
  '_nw_listener_get_port',

  // C API — Errors, ContentContext, Retain/Release & dispatch_data
  '_nw_error_get_error_domain',
  '_nw_error_get_error_code',
  '_nw_content_context_create',
  '_nw_content_context_get_is_final',
  '_nw_retain',
  '_nw_release',
  '_dispatch_data_create',
  '_dispatch_data_get_size',
  '_dispatch_data_create_map',
  '_dispatch_data_apply',
  '_dispatch_data_create_concat',
  '_dispatch_data_create_subrange',

  // Swift Network mangled entrypoints
  '_$s7Network13NWPathMonitorCMa',
  '_$s7Network13NWPathMonitorCACycfC',
  '_$s7Network13NWPathMonitorC21requiredInterfaceTypeAcA11NWInterfaceV0eF0O_tcfC',
  '_$s7Network13NWPathMonitorC18pathUpdateHandleryAA0B0VcSgvs',
  '_$s7Network13NWPathMonitorC18pathUpdateHandleryAA0B0VcSgvg',
  '_$s7Network13NWPathMonitorC5start5queueySo17OS_dispatch_queueC_tF',
  '_$s7Network13NWPathMonitorC6cancelyyF',
  '_$s7Network13NWPathMonitorC11currentPathAA0B0Vvg',
  '_$s7Network6NWPathVMa',
  '_$s7Network6NWPathV6statusAC6StatusOvg',
  '_$s7Network6NWPathV11isExpensiveSbvg',
  '_$s7Network6NWPathV13isConstrainedSbvg',
  '_$s7Network6NWPathV17usesInterfaceTypeySbAA11NWInterfaceV0eF0OF',
  '_$s7Network6NWPathV12supportsIPv4Sbvg',
  '_$s7Network6NWPathV12supportsIPv6Sbvg',
  '_$s7Network6NWPathV11supportsDNSSbvg',
  '_$s7Network12NWParametersCMa',
  '_$s7Network12NWParametersC3tcpACvgZ',
  '_$s7Network12NWParametersC3tlsACvgZ',
  '_$s7Network12NWParametersC3udpACvgZ',
  '_$s7Network12NWParametersC4dtlsACvgZ',
  '_$s7Network12NWParametersC17includePeerToPeerSbvs',
  '_$s7Network12NWParametersC17includePeerToPeerSbvg',
  '_$s7Network10NWEndpointOMa',
  '_$s7Network12NWConnectionCMa',
  '_$s7Network12NWConnectionC4host4port5usingAcA10NWEndpointO4HostO_AF4PortVAA12NWParametersCtcfC',
  '_$s7Network12NWConnectionC2to5usingAcA10NWEndpointO_AA12NWParametersCtcfC',
  '_$s7Network12NWConnectionC18stateUpdateHandleryAC5StateOcSgvs',
  '_$s7Network12NWConnectionC5start5queueySo17OS_dispatch_queueC_tF',
  '_$s7Network12NWConnectionC4send7content0E7Context10isComplete10completiony10Foundation4DataVSg_AC07ContentG0CSbAC14SendCompletionOtF',
  '_$s7Network12NWConnectionC7receive13minimumLength07maximumE010completionySi_Siy10Foundation4DataVSg_AC14ContentContextCSgSbAA7NWErrorOSgtctF',
  '_$s7Network12NWConnectionC14receiveMessage10completionyy10Foundation4DataVSg_AC14ContentContextCSgSbAA7NWErrorOSgtc_tF',
  '_$s7Network12NWConnectionC6cancelyyF',
  '_$s7Network12NWConnectionC5stateAC5StateOvg',
  '_$s7Network9NWBrowserCMa',
  '_$s7Network9NWBrowserC3for5usingA2C10DescriptorO_AA12NWParametersCtcfC',
  '_$s7Network9NWBrowserC18stateUpdateHandleryAC5StateOcSgvs',
  '_$s7Network9NWBrowserC26browseResultsChangedHandleryShyAC6ResultVG_ShyAF6ChangeOGtcSgvs',
  '_$s7Network9NWBrowserC5start5queueySo17OS_dispatch_queueC_tF',
  '_$s7Network9NWBrowserC6cancelyyF',
  '_$s7Network9NWBrowserC13browseResultsShyAC6ResultVGvg',
  '_$s7Network10NWListenerCMa',
  '_$s7Network10NWListenerC5using2onAcA12NWParametersC_AA10NWEndpointO4PortVSgtKcfC',
  '_$s7Network10NWListenerC18stateUpdateHandleryAC5StateOcSgvs',
  '_$s7Network10NWListenerC20newConnectionHandleryAA12NWConnectionCcSgvs',
  '_$s7Network10NWListenerC7serviceAC7ServiceVSgvs',
  '_$s7Network10NWListenerC7serviceAC7ServiceVSgvg',
  '_$s7Network10NWListenerC5start5queueySo17OS_dispatch_queueC_tF',
  '_$s7Network10NWListenerC6cancelyyF',
  '_$s7Network10NWListenerC4portAA10NWEndpointO4PortVSgvg',
])

export function isNetworkClass(name) {
  if (typeof name !== 'string' || !name.length) return false
  if (NETWORK_CLASSES.has(name)) return true
  if (name.startsWith('Network.') || name.startsWith('_TtC7Network') || name.startsWith('_TtV7Network')) {
    return true
  }
  return false
}

// ============================================================================
// 2. Per-Guest Network State & Helpers
// ============================================================================

function ensureNetworkState(g) {
  if (!g._network) {
    g._network = {
      nextId: 1,
      nextEphemeralPort: 49152,
      monitors: new Set(),
      connections: new Set(),
      listeners: new Set(),
      listenersByPort: new Map(),
      browsers: new Set(),
      advertisedServices: new Map(), // key -> { name, type, domain, port, listener, txtRecord }
      pathOverride: null,
    }
  }
  return g._network
}

function safeCString(g, ptr) {
  if (!ptr) return ''
  const rec = g.objects?.get(ptr)
  if (rec && typeof rec.value === 'string') return rec.value
  try { return g.string(ptr) } catch { return '' }
}

function allocCString(g, str) {
  const bytes = encoder.encode(String(str ?? ''))
  const ptr = g.alloc(bytes.length + 1)
  const buf = new Uint8Array(bytes.length + 1)
  buf.set(bytes, 0)
  buf[bytes.length] = 0
  g.write(ptr, buf)
  return ptr
}

function isSentinelBlock(addr) {
  if (!addr) return true
  if (typeof addr === 'bigint') {
    return addr === 0n || addr === 0xffffffffffffffffn || addr < 0x1000n
  }
  if (typeof addr === 'number') {
    return addr <= 0 || addr < 0x1000 || !Number.isSafeInteger(addr)
  }
  return false
}

function retainCallback(g, cb, ctx = 0) {
  if (!cb) return null
  if (typeof cb === 'function') return cb
  if (typeof cb === 'object' && cb.fn) return cb
  if (isSentinelBlock(cb)) return null
  // Check if ObjC block (isa starts with __NSConcrete)
  try {
    const isa = g.ptr(cb)
    const sym = g.names?.get(isa)
    if (typeof sym === 'string' && sym.startsWith('__NSConcrete')) {
      return { kind: 'block', ptr: retainGuestBlock(g, cb) }
    }
  } catch { /* fall through */ }
  // Otherwise treat as Swift function pointer + optional context or block
  if (ctx) return { kind: 'swiftClosure', fn: cb, ctx }
  try {
    const imp = g.ptr(cb + 16)
    if (imp) return { kind: 'block', ptr: retainGuestBlock(g, cb) }
  } catch { /* ignore */ }
  return { kind: 'swiftClosure', fn: cb, ctx: 0 }
}

function invokeCallback(g, cb, ...args) {
  if (!cb) return 0n
  if (typeof cb === 'function') return cb(...args)
  if (cb.kind === 'block') return invokeGuestBlock(g, cb.ptr, ...args)
  if (cb.kind === 'swiftClosure') {
    const regs = { 20: cb.ctx || 0, 21: 0 }
    for (let i = 0; i < args.length; i++) regs[i] = args[i]
    return g.call(cb.fn, regs)[0]
  }
  return 0n
}

function scheduleWork(g, fn) {
  if (Array.isArray(g.workQueue)) g.workQueue.push(fn)
  else fn()
}

function makeNWError(g, code, domain = NW_ERROR_DOMAIN_POSIX, description = '') {
  return g.object('NWError', {
    kind: 'nwError',
    domain,
    code,
    description: description || `POSIX error ${code}`,
  })
}

function makeDispatchData(g, bytes) {
  const copy = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(0)
  return g.object('OS_dispatch_data', copy)
}

function extractNWBytes(g, handle) {
  if (!handle) return new Uint8Array(0)
  const rec = g.objects.get(handle)
  if (!rec) return new Uint8Array(0)
  if (rec.value instanceof Uint8Array) return rec.value
  if (typeof rec.value === 'string') return encoder.encode(rec.value)
  if (rec.value?.bytes instanceof Uint8Array) return rec.value.bytes
  return new Uint8Array(0)
}

function parseInterfaceType(raw) {
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string') {
    const s = raw.toLowerCase()
    if (s === 'wifi' || s === 'wi-fi') return NW_INTERFACE_TYPE.wifi
    if (s === 'cellular' || s === 'cell' || s === '5g' || s === 'lte') return NW_INTERFACE_TYPE.cellular
    if (s === 'wired' || s === 'ethernet') return NW_INTERFACE_TYPE.wired
    if (s === 'loopback' || s === 'lo') return NW_INTERFACE_TYPE.loopback
  }
  return NW_INTERFACE_TYPE.wifi
}

function isLoopbackHost(hostname) {
  if (!hostname) return false
  const h = String(hostname).toLowerCase()
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '0.0.0.0' || h === '::'
}

function writeOutOrRet(g, handle) {
  if (g.x(8)) g.put(g.x(8), handle)
  g.ret(handle)
}

function resolveSelfObj(g, fallbackReg = 0) {
  const s = g.x(20)
  if (s && g.objects.has(s)) return s
  if (s) {
    try {
      const d = g.ptr(s)
      if (d && g.objects.has(d)) return d
    } catch { /* ignore */ }
  }
  const fb = g.x(fallbackReg)
  if (fb && g.objects.has(fb)) return fb
  return 0
}

// ============================================================================
// 3. NWPath & NWPathMonitor
// ============================================================================

function computeCurrentPathState(g, monitor = null) {
  const state = ensureNetworkState(g)
  const opts = g.options || {}
  const ov = state.pathOverride || {}

  const online = ov.online !== undefined ? ov.online : (opts.online !== false)
  const airplane = ov.airplane !== undefined ? ov.airplane : Boolean(opts.airplane)
  const ifaceRaw = ov.interfaceType ?? opts.interfaceType ?? opts.networkType ?? NW_INTERFACE_TYPE.wifi
  const activeInterface = parseInterfaceType(ifaceRaw)

  let status
  if (ov.status !== undefined) {
    status = ov.status
  } else if (!online || airplane) {
    status = NW_PATH_STATUS.unsatisfied
  } else {
    status = NW_PATH_STATUS.satisfied
  }

  // Apply monitor required/prohibited interface filters
  if (monitor && status === NW_PATH_STATUS.satisfied) {
    if (monitor.requiredInterfaceType != null && monitor.requiredInterfaceType !== activeInterface) {
      status = NW_PATH_STATUS.unsatisfied
    }
    if (monitor.prohibitedInterfaceTypes?.has(activeInterface)) {
      status = NW_PATH_STATUS.unsatisfied
    }
  }

  const satisfied = status === NW_PATH_STATUS.satisfied
  const isExpensive = satisfied && (
    ov.expensive !== undefined
      ? Boolean(ov.expensive)
      : (opts.expensive !== undefined ? Boolean(opts.expensive) : activeInterface === NW_INTERFACE_TYPE.cellular)
  )
  const isConstrained = satisfied && (
    ov.constrained !== undefined
      ? Boolean(ov.constrained)
      : Boolean(opts.constrained ?? opts.lowDataMode)
  )
  const supportsIPv4 = satisfied && (ov.ipv4 ?? opts.ipv4) !== false
  const supportsIPv6 = satisfied && (ov.ipv6 ?? opts.ipv6) !== false
  const supportsDNS = satisfied && (ov.dns ?? opts.dns) !== false

  const interfaces = satisfied
    ? [{ type: activeInterface, name: activeInterface === NW_INTERFACE_TYPE.cellular ? 'pdp_ip0' : (activeInterface === NW_INTERFACE_TYPE.wired ? 'en1' : 'en0'), index: 1 }]
    : []

  return {
    kind: 'nwPath',
    status,
    isExpensive,
    isConstrained,
    activeInterface: satisfied ? activeInterface : NW_INTERFACE_TYPE.other,
    interfaces,
    supportsIPv4,
    supportsIPv6,
    supportsDNS,
  }
}

function makePathObject(g, monitor = null) {
  return g.object('NWPath', computeCurrentPathState(g, monitor))
}

function createPathMonitor(g, requiredInterfaceType = null) {
  const state = ensureNetworkState(g)
  const monitor = {
    kind: 'nwPathMonitor',
    id: state.nextId++,
    requiredInterfaceType,
    prohibitedInterfaceTypes: new Set(),
    queue: 0,
    updateHandler: null,
    cancelHandler: null,
    started: false,
    cancelled: false,
    currentPath: 0,
    obj: 0,
  }
  const obj = g.object('NWPathMonitor', monitor)
  monitor.obj = obj
  monitor.currentPath = makePathObject(g, monitor)
  return obj
}

function startPathMonitor(g, monitor) {
  if (!monitor || monitor.cancelled) return
  const state = ensureNetworkState(g)
  monitor.started = true
  state.monitors.add(monitor)
  const pathObj = makePathObject(g, monitor)
  monitor.currentPath = pathObj
  if (monitor.updateHandler) {
    const handler = monitor.updateHandler
    scheduleWork(g, () => {
      if (monitor.cancelled) return
      invokeCallback(g, handler, pathObj)
    })
  }
}

function cancelPathMonitor(g, monitor) {
  if (!monitor || monitor.cancelled) return
  const state = ensureNetworkState(g)
  monitor.cancelled = true
  monitor.started = false
  state.monitors.delete(monitor)
  if (monitor.cancelHandler) {
    const handler = monitor.cancelHandler
    scheduleWork(g, () => invokeCallback(g, handler))
  }
}

export function notifyNetworkPathChange(g, status) {
  const state = ensureNetworkState(g)
  if (status !== undefined) {
    if (!g.options || typeof g.options !== 'object') g.options = {}
    if (typeof status === 'boolean') {
      g.options.online = status
      state.pathOverride = null
    } else if (typeof status === 'number') {
      state.pathOverride = { ...(state.pathOverride || {}), status }
      g.options.online = status === NW_PATH_STATUS.satisfied
    } else if (typeof status === 'string') {
      const s = status.toLowerCase()
      if (s === 'satisfied' || s === 'online') {
        g.options.online = true
        g.options.airplane = false
        state.pathOverride = null
      } else if (s === 'unsatisfied' || s === 'offline') {
        g.options.online = false
        state.pathOverride = null
      } else if (s === 'airplane') {
        g.options.airplane = true
        state.pathOverride = null
      }
    } else if (status && typeof status === 'object') {
      if (status.online !== undefined) g.options.online = status.online
      if (status.airplane !== undefined) g.options.airplane = status.airplane
      if (status.interfaceType !== undefined) g.options.interfaceType = status.interfaceType
      if (status.expensive !== undefined) g.options.expensive = status.expensive
      if (status.constrained !== undefined) g.options.constrained = status.constrained
      if (status.ipv4 !== undefined) g.options.ipv4 = status.ipv4
      if (status.ipv6 !== undefined) g.options.ipv6 = status.ipv6
      if (status.dns !== undefined) g.options.dns = status.dns
      state.pathOverride = status.status !== undefined ? { status: status.status } : null
    }
  }

  let notified = 0
  for (const monitor of [...state.monitors]) {
    if (monitor.cancelled || !monitor.started) continue
    const pathObj = makePathObject(g, monitor)
    monitor.currentPath = pathObj
    notified++
    if (monitor.updateHandler) {
      const handler = monitor.updateHandler
      scheduleWork(g, () => {
        if (monitor.cancelled) return
        invokeCallback(g, handler, pathObj)
      })
    }
  }
  return notified
}

// ============================================================================
// 4. NWEndpoint & NWParameters
// ============================================================================

function createHostEndpoint(g, hostname, port) {
  const portStr = String(port ?? '0')
  const portNum = Number.parseInt(portStr, 10) || 0
  return g.object('NWEndpoint', {
    kind: 'nwEndpoint',
    type: NW_ENDPOINT_TYPE.host,
    hostname: String(hostname ?? ''),
    port: portStr,
    portNumber: portNum & 0xffff,
    hostnameCStr: 0,
    portCStr: 0,
  })
}

function createBonjourEndpoint(g, name, serviceType, domain = 'local.') {
  return g.object('NWEndpoint', {
    kind: 'nwEndpoint',
    type: NW_ENDPOINT_TYPE.bonjourService,
    name: String(name ?? ''),
    serviceType: String(serviceType ?? ''),
    domain: String(domain || 'local.'),
    nameCStr: 0,
    typeCStr: 0,
    domainCStr: 0,
  })
}

function createUrlEndpoint(g, urlStr) {
  let hostname = ''
  let portNumber = 0
  try {
    const u = new URL(urlStr)
    hostname = u.hostname
    portNumber = Number.parseInt(u.port, 10) || (u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : 80)
  } catch { /* ignore */ }
  return g.object('NWEndpoint', {
    kind: 'nwEndpoint',
    type: NW_ENDPOINT_TYPE.url,
    url: String(urlStr ?? ''),
    hostname,
    port: String(portNumber),
    portNumber: portNumber & 0xffff,
    urlCStr: 0,
    hostnameCStr: 0,
    portCStr: 0,
  })
}

function createParameters(g, { protocol = 'tcp', tls = false, legacy = false } = {}) {
  return g.object('NWParameters', {
    kind: 'nwParameters',
    protocol,
    tls,
    legacy,
    includePeerToPeer: false,
    allowLocalEndpointReuse: false,
    requiredInterfaceType: NW_INTERFACE_TYPE.other,
    prohibitExpensive: false,
    prohibitConstrained: false,
    localEndpoint: 0,
    serviceClass: 0,
  })
}

// ============================================================================
// 5. NWConnection, NWListener & Loopback / Transport Pairing
// ============================================================================

function createConnection(g, endpointObj, paramsObj) {
  const state = ensureNetworkState(g)
  const conn = {
    kind: 'nwConnection',
    id: state.nextId++,
    endpointObj: endpointObj || 0,
    parametersObj: paramsObj || 0,
    queue: 0,
    state: NW_CONNECTION_STATE.invalid,
    stateChangedHandler: null,
    viabilityChangedHandler: null,
    betterPathAvailableHandler: null,
    peer: null,
    transport: null,
    incomingQueue: [], // Array<{ bytes: Uint8Array, isComplete: boolean }>
    pendingReceives: [], // Array<{ minLen, maxLen, completion, messageMode }>
    sentChunks: [],
    eofReceived: false,
    obj: 0,
  }
  const obj = g.object('NWConnection', conn)
  conn.obj = obj
  return obj
}

function transitionConnectionState(g, conn, nextState, errObj = 0) {
  if (!conn) return
  if (conn.state === NW_CONNECTION_STATE.cancelled && nextState !== NW_CONNECTION_STATE.cancelled) return
  conn.state = nextState
  if (conn.stateChangedHandler) {
    const handler = conn.stateChangedHandler
    scheduleWork(g, () => invokeCallback(g, handler, nextState, errObj))
  }
  if (nextState === NW_CONNECTION_STATE.ready && conn.viabilityChangedHandler) {
    const vh = conn.viabilityChangedHandler
    scheduleWork(g, () => invokeCallback(g, vh, 1))
  }
}

function makeDefaultContentContext(g, isFinal = false) {
  return g.object('NWContentContext', {
    kind: 'nwContentContext',
    identifier: isFinal ? 'final' : 'default',
    isFinal: Boolean(isFinal),
  })
}

function deliverIncomingToConnection(g, conn, bytes, isComplete = false) {
  if (!conn || conn.state === NW_CONNECTION_STATE.cancelled) return
  const payload = bytes instanceof Uint8Array ? bytes.slice() : new Uint8Array(0)
  if (isComplete) conn.eofReceived = true

  if (conn.pendingReceives.length > 0) {
    const req = conn.pendingReceives.shift()
    let toDeliver = payload
    let deliverComplete = isComplete
    if (!req.messageMode && req.maxLen > 0 && payload.length > req.maxLen) {
      toDeliver = payload.subarray(0, req.maxLen)
      const remainder = payload.subarray(req.maxLen)
      conn.incomingQueue.unshift({ bytes: remainder, isComplete })
      deliverComplete = false
    }
    const dataObj = toDeliver.length > 0 || !deliverComplete ? makeDispatchData(g, toDeliver) : 0
    const ctxObj = makeDefaultContentContext(g, deliverComplete)
    scheduleWork(g, () => invokeCallback(g, req.completion, dataObj, ctxObj, deliverComplete ? 1 : 0, 0))
    return
  }

  conn.incomingQueue.push({ bytes: payload, isComplete })
}

function flushConnectionReceives(g, conn) {
  while (conn.pendingReceives.length > 0 && conn.incomingQueue.length > 0) {
    const item = conn.incomingQueue.shift()
    deliverIncomingToConnection(g, conn, item.bytes, item.isComplete)
  }
}

function findMatchingListener(g, endpoint) {
  const state = ensureNetworkState(g)
  if (!endpoint) return null
  if (endpoint.type === NW_ENDPOINT_TYPE.host || endpoint.type === NW_ENDPOINT_TYPE.url) {
    if (isLoopbackHost(endpoint.hostname) && endpoint.portNumber > 0) {
      const listener = state.listenersByPort.get(endpoint.portNumber)
      if (listener && listener.state === NW_LISTENER_STATE.ready) return listener
    }
  } else if (endpoint.type === NW_ENDPOINT_TYPE.bonjourService) {
    for (const svc of state.advertisedServices.values()) {
      if (svc.name === endpoint.name && svc.type === endpoint.serviceType && svc.listener?.state === NW_LISTENER_STATE.ready) {
        return svc.listener
      }
    }
  }
  return null
}

function startConnection(g, conn) {
  if (!conn || conn.state === NW_CONNECTION_STATE.cancelled) return
  const state = ensureNetworkState(g)
  state.connections.add(conn)

  // Server-side peer created by NWListener
  if (conn.peer) {
    transitionConnectionState(g, conn, NW_CONNECTION_STATE.preparing, 0)
    transitionConnectionState(g, conn, NW_CONNECTION_STATE.ready, 0)
    flushConnectionReceives(g, conn)
    return
  }

  const endpoint = conn.endpointObj ? g.objects.get(conn.endpointObj)?.value : null
  const params = conn.parametersObj ? g.objects.get(conn.parametersObj)?.value : null

  transitionConnectionState(g, conn, NW_CONNECTION_STATE.preparing, 0)

  // 1. Loopback local listener pairing
  const listener = findMatchingListener(g, endpoint)
  if (listener) {
    const serverEndpoint = createHostEndpoint(g, '127.0.0.1', listener.port)
    const serverConnObj = createConnection(g, serverEndpoint, listener.parametersObj)
    const serverConn = g.objects.get(serverConnObj).value
    conn.peer = serverConn
    serverConn.peer = conn
    state.connections.add(serverConn)

    if (listener.newConnectionHandler) {
      const h = listener.newConnectionHandler
      scheduleWork(g, () => {
        if (listener.state === NW_LISTENER_STATE.cancelled) return
        invokeCallback(g, h, serverConnObj)
      })
    }
    transitionConnectionState(g, conn, NW_CONNECTION_STATE.ready, 0)
    return
  }

  // 2. Injectable g.options.nwTransport
  const transportFactory = g.options?.nwTransport
  if (transportFactory) {
    const api = {
      endpoint,
      parameters: params,
      connection: conn,
      onData: (bytes, isComplete = false) => {
        const buf = bytes instanceof Uint8Array ? bytes : encoder.encode(String(bytes ?? ''))
        deliverIncomingToConnection(g, conn, buf, isComplete)
      },
      onState: (st, errCode = 0) => {
        const err = errCode ? makeNWError(g, errCode) : 0
        transitionConnectionState(g, conn, st, err)
      },
      onError: (errCode = 54, desc = '') => {
        transitionConnectionState(g, conn, NW_CONNECTION_STATE.failed, makeNWError(g, errCode, NW_ERROR_DOMAIN_POSIX, desc))
      },
    }
    const handle = typeof transportFactory === 'function'
      ? transportFactory(api)
      : (typeof transportFactory.connect === 'function' ? transportFactory.connect(api) : null)
    conn.transport = handle || null
    if (conn.state === NW_CONNECTION_STATE.preparing && !handle?.manualState) {
      transitionConnectionState(g, conn, NW_CONNECTION_STATE.ready, 0)
    }
    return
  }

  // 3. Offline check (non-loopback)
  const path = computeCurrentPathState(g)
  if (path.status !== NW_PATH_STATUS.satisfied && !isLoopbackHost(endpoint?.hostname)) {
    transitionConnectionState(g, conn, NW_CONNECTION_STATE.waiting, makeNWError(g, 50, NW_ERROR_DOMAIN_POSIX, 'Network is down'))
    return
  }

  // 4. Default online simulated connection
  transitionConnectionState(g, conn, NW_CONNECTION_STATE.ready, 0)
}

function sendOnConnection(g, conn, contentHandle, contextHandle, isComplete, completionCb) {
  if (!conn) return
  if (conn.state === NW_CONNECTION_STATE.cancelled || conn.state === NW_CONNECTION_STATE.failed) {
    if (completionCb) {
      const err = makeNWError(g, 89, NW_ERROR_DOMAIN_POSIX, 'Operation canceled')
      scheduleWork(g, () => invokeCallback(g, completionCb, err))
    }
    return
  }

  const bytes = extractNWBytes(g, contentHandle)
  const ctxVal = contextHandle ? g.objects.get(contextHandle)?.value : null
  const finalFlag = Boolean(isComplete) && Boolean(ctxVal?.isFinal)
  conn.sentChunks.push(bytes.slice())

  if (conn.peer) {
    deliverIncomingToConnection(g, conn.peer, bytes, finalFlag)
    if (completionCb) scheduleWork(g, () => invokeCallback(g, completionCb, 0))
    return
  }

  if (conn.transport && typeof conn.transport.send === 'function') {
    try {
      conn.transport.send(bytes.slice(), { isComplete: Boolean(isComplete), isFinal: finalFlag })
      if (completionCb) scheduleWork(g, () => invokeCallback(g, completionCb, 0))
    } catch (err) {
      const nwErr = makeNWError(g, 54, NW_ERROR_DOMAIN_POSIX, err?.message || 'Send failed')
      if (completionCb) scheduleWork(g, () => invokeCallback(g, completionCb, nwErr))
    }
    return
  }

  if (completionCb) scheduleWork(g, () => invokeCallback(g, completionCb, 0))
}

function receiveOnConnection(g, conn, minLen, maxLen, completionCb, messageMode = false) {
  if (!conn || !completionCb) return
  if (conn.state === NW_CONNECTION_STATE.cancelled) {
    const err = makeNWError(g, 89, NW_ERROR_DOMAIN_POSIX, 'Operation canceled')
    scheduleWork(g, () => invokeCallback(g, completionCb, 0, 0, 1, err))
    return
  }

  if (conn.incomingQueue.length > 0) {
    const item = conn.incomingQueue.shift()
    let toDeliver = item.bytes
    let deliverComplete = item.isComplete
    if (!messageMode && maxLen > 0 && item.bytes.length > maxLen) {
      toDeliver = item.bytes.subarray(0, maxLen)
      conn.incomingQueue.unshift({ bytes: item.bytes.subarray(maxLen), isComplete: item.isComplete })
      deliverComplete = false
    }
    const dataObj = toDeliver.length > 0 || !deliverComplete ? makeDispatchData(g, toDeliver) : 0
    const ctxObj = makeDefaultContentContext(g, deliverComplete)
    scheduleWork(g, () => invokeCallback(g, completionCb, dataObj, ctxObj, deliverComplete ? 1 : 0, 0))
    return
  }

  if (conn.eofReceived) {
    const ctxObj = makeDefaultContentContext(g, true)
    scheduleWork(g, () => invokeCallback(g, completionCb, 0, ctxObj, 1, 0))
    return
  }

  conn.pendingReceives.push({ minLen, maxLen, completion: completionCb, messageMode })
}

function cancelConnection(g, conn) {
  if (!conn || conn.state === NW_CONNECTION_STATE.cancelled) return
  const state = ensureNetworkState(g)
  state.connections.delete(conn)
  conn.state = NW_CONNECTION_STATE.cancelled

  if (conn.transport && typeof conn.transport.cancel === 'function') {
    try { conn.transport.cancel() } catch { /* ignore */ }
  }

  // Notify pending receives of cancellation
  while (conn.pendingReceives.length > 0) {
    const req = conn.pendingReceives.shift()
    const err = makeNWError(g, 89, NW_ERROR_DOMAIN_POSIX, 'Operation canceled')
    scheduleWork(g, () => invokeCallback(g, req.completion, 0, 0, 1, err))
  }

  // Notify peer of EOF
  if (conn.peer && conn.peer.state !== NW_CONNECTION_STATE.cancelled) {
    const peer = conn.peer
    conn.peer = null
    peer.peer = null
    deliverIncomingToConnection(g, peer, new Uint8Array(0), true)
  }

  if (conn.stateChangedHandler) {
    const handler = conn.stateChangedHandler
    scheduleWork(g, () => invokeCallback(g, handler, NW_CONNECTION_STATE.cancelled, 0))
  }
}

// ============================================================================
// 6. NWListener & NWBrowser (Bonjour Service Discovery)
// ============================================================================

function serviceKey(svc) {
  return `${svc.type}|${svc.domain || 'local.'}|${svc.name}`
}

function matchesBrowserDescriptor(desc, svc) {
  if (!desc || !svc) return false
  if (desc.type && svc.type !== desc.type) return false
  const d1 = (desc.domain || 'local.').replace(/\.$/, '')
  const d2 = (svc.domain || 'local.').replace(/\.$/, '')
  if (d1 && d2 && d1 !== d2) return false
  return true
}

function makeBrowseResultObject(g, svc) {
  const epObj = createBonjourEndpoint(g, svc.name, svc.type, svc.domain || 'local.')
  return g.object('NWBrowseResult', {
    kind: 'nwBrowseResult',
    endpointObj: epObj,
    service: { ...svc },
    txtRecord: svc.txtRecord ? { ...svc.txtRecord } : null,
  })
}

function notifyBrowsersOfServiceChange(g, svc, added) {
  const state = ensureNetworkState(g)
  const key = serviceKey(svc)
  for (const browser of [...state.browsers]) {
    if (browser.state !== NW_BROWSER_STATE.ready) continue
    if (!matchesBrowserDescriptor(browser.descriptor, svc)) continue
    if (added) {
      const resObj = makeBrowseResultObject(g, svc)
      browser.results.set(key, resObj)
      if (browser.resultsChangedHandler) {
        const h = browser.resultsChangedHandler
        scheduleWork(g, () => {
          if (browser.state !== NW_BROWSER_STATE.ready) return
          invokeCallback(g, h, 0, resObj, 1)
        })
      }
    } else {
      const oldObj = browser.results.get(key)
      if (!oldObj) continue
      browser.results.delete(key)
      if (browser.resultsChangedHandler) {
        const h = browser.resultsChangedHandler
        scheduleWork(g, () => {
          if (browser.state !== NW_BROWSER_STATE.ready) return
          invokeCallback(g, h, oldObj, 0, 1)
        })
      }
    }
  }
}

function createListener(g, paramsObj, requestedPort = 0) {
  const state = ensureNetworkState(g)
  const listener = {
    kind: 'nwListener',
    id: state.nextId++,
    parametersObj: paramsObj || 0,
    requestedPort: Number(requestedPort) || 0,
    port: 0,
    queue: 0,
    state: NW_LISTENER_STATE.invalid,
    stateChangedHandler: null,
    newConnectionHandler: null,
    advertiseDescriptor: null,
    obj: 0,
  }
  const obj = g.object('NWListener', listener)
  listener.obj = obj
  return obj
}

function startListener(g, listener) {
  if (!listener || listener.state === NW_LISTENER_STATE.cancelled) return
  const state = ensureNetworkState(g)
  let port = listener.requestedPort
  if (port > 0) {
    if (state.listenersByPort.has(port) && state.listenersByPort.get(port) !== listener) {
      listener.state = NW_LISTENER_STATE.failed
      if (listener.stateChangedHandler) {
        const err = makeNWError(g, 48, NW_ERROR_DOMAIN_POSIX, 'Address already in use')
        const h = listener.stateChangedHandler
        scheduleWork(g, () => invokeCallback(g, h, NW_LISTENER_STATE.failed, err))
      }
      return
    }
  } else {
    while (state.listenersByPort.has(state.nextEphemeralPort)) {
      state.nextEphemeralPort++
      if (state.nextEphemeralPort > 65535) state.nextEphemeralPort = 49152
    }
    port = state.nextEphemeralPort++
  }

  listener.port = port
  listener.state = NW_LISTENER_STATE.ready
  state.listeners.add(listener)
  state.listenersByPort.set(port, listener)

  if (listener.stateChangedHandler) {
    const h = listener.stateChangedHandler
    scheduleWork(g, () => {
      if (listener.state === NW_LISTENER_STATE.cancelled) return
      invokeCallback(g, h, NW_LISTENER_STATE.ready, 0)
    })
  }

  if (listener.advertiseDescriptor) {
    const adv = listener.advertiseDescriptor
    const svc = {
      name: adv.name || `service-${listener.id}`,
      type: adv.type,
      domain: adv.domain || 'local.',
      port: listener.port,
      listener,
      txtRecord: adv.txtRecord || null,
    }
    state.advertisedServices.set(serviceKey(svc), svc)
    notifyBrowsersOfServiceChange(g, svc, true)
  }
}

function cancelListener(g, listener) {
  if (!listener || listener.state === NW_LISTENER_STATE.cancelled) return
  const state = ensureNetworkState(g)
  listener.state = NW_LISTENER_STATE.cancelled
  state.listeners.delete(listener)
  if (listener.port && state.listenersByPort.get(listener.port) === listener) {
    state.listenersByPort.delete(listener.port)
  }

  if (listener.advertiseDescriptor) {
    const adv = listener.advertiseDescriptor
    const svc = {
      name: adv.name || `service-${listener.id}`,
      type: adv.type,
      domain: adv.domain || 'local.',
    }
    const key = serviceKey(svc)
    if (state.advertisedServices.has(key)) {
      state.advertisedServices.delete(key)
      notifyBrowsersOfServiceChange(g, svc, false)
    }
  }

  if (listener.stateChangedHandler) {
    const h = listener.stateChangedHandler
    scheduleWork(g, () => invokeCallback(g, h, NW_LISTENER_STATE.cancelled, 0))
  }
}

function createBrowseDescriptor(g, type, domain = 'local.') {
  return g.object('NWBrowseDescriptor', {
    kind: 'nwBrowseDescriptor',
    type: String(type ?? ''),
    domain: String(domain || 'local.'),
    includeTxtRecord: false,
    typeCStr: 0,
    domainCStr: 0,
  })
}

function createAdvertiseDescriptor(g, name, type, domain = 'local.') {
  return g.object('NWAdvertiseDescriptor', {
    kind: 'nwAdvertiseDescriptor',
    name: String(name ?? ''),
    type: String(type ?? ''),
    domain: String(domain || 'local.'),
    txtRecord: null,
  })
}

function createBrowser(g, descriptorObj, paramsObj) {
  const state = ensureNetworkState(g)
  const desc = descriptorObj ? g.objects.get(descriptorObj)?.value : null
  const browser = {
    kind: 'nwBrowser',
    id: state.nextId++,
    descriptorObj: descriptorObj || 0,
    descriptor: desc || { type: '', domain: 'local.', includeTxtRecord: false },
    parametersObj: paramsObj || 0,
    queue: 0,
    state: NW_BROWSER_STATE.invalid,
    stateChangedHandler: null,
    resultsChangedHandler: null,
    results: new Map(), // serviceKey -> NWBrowseResult obj
    obj: 0,
  }
  const obj = g.object('NWBrowser', browser)
  browser.obj = obj
  return obj
}

function startBrowser(g, browser) {
  if (!browser || browser.state === NW_BROWSER_STATE.cancelled) return
  const state = ensureNetworkState(g)
  browser.state = NW_BROWSER_STATE.ready
  state.browsers.add(browser)

  if (browser.stateChangedHandler) {
    const h = browser.stateChangedHandler
    scheduleWork(g, () => {
      if (browser.state === NW_BROWSER_STATE.cancelled) return
      invokeCallback(g, h, NW_BROWSER_STATE.ready, 0)
    })
  }

  // Collect matching advertised services + any pre-seeded g.options.bonjourServices
  const matching = []
  for (const svc of state.advertisedServices.values()) {
    if (matchesBrowserDescriptor(browser.descriptor, svc)) matching.push(svc)
  }
  if (Array.isArray(g.options?.bonjourServices)) {
    for (const svc of g.options.bonjourServices) {
      if (matchesBrowserDescriptor(browser.descriptor, svc)) {
        const key = serviceKey(svc)
        if (!state.advertisedServices.has(key)) matching.push(svc)
      }
    }
  }

  for (let i = 0; i < matching.length; i++) {
    const svc = matching[i]
    const key = serviceKey(svc)
    const resObj = makeBrowseResultObject(g, svc)
    browser.results.set(key, resObj)
    const batchComplete = i === matching.length - 1 ? 1 : 0
    if (browser.resultsChangedHandler) {
      const h = browser.resultsChangedHandler
      scheduleWork(g, () => {
        if (browser.state !== NW_BROWSER_STATE.ready) return
        invokeCallback(g, h, 0, resObj, batchComplete)
      })
    }
  }
}

function cancelBrowser(g, browser) {
  if (!browser || browser.state === NW_BROWSER_STATE.cancelled) return
  const state = ensureNetworkState(g)
  browser.state = NW_BROWSER_STATE.cancelled
  state.browsers.delete(browser)
  if (browser.stateChangedHandler) {
    const h = browser.stateChangedHandler
    scheduleWork(g, () => invokeCallback(g, h, NW_BROWSER_STATE.cancelled, 0))
  }
}

// ============================================================================
// 7. Cleanup Hook
// ============================================================================

export function cleanupNetwork(g) {
  const state = g?._network
  if (!state) return
  for (const m of [...state.monitors]) {
    m.cancelled = true
    m.started = false
  }
  state.monitors.clear()

  for (const c of [...state.connections]) {
    c.state = NW_CONNECTION_STATE.cancelled
    if (c.transport && typeof c.transport.cancel === 'function') {
      try { c.transport.cancel() } catch { /* ignore */ }
    }
    c.pendingReceives.length = 0
    c.incomingQueue.length = 0
    c.peer = null
  }
  state.connections.clear()

  for (const l of [...state.listeners]) {
    l.state = NW_LISTENER_STATE.cancelled
  }
  state.listeners.clear()
  state.listenersByPort.clear()

  for (const b of [...state.browsers]) {
    b.state = NW_BROWSER_STATE.cancelled
    b.results.clear()
  }
  state.browsers.clear()
  state.advertisedServices.clear()
  state.pathOverride = null
}

// ============================================================================
// 8. C & Swift Import Dispatch (`networkImport`)
// ============================================================================

function dispatchSwiftNetwork(g, name) {
  // Metadata accessors (*Ma)
  if (name.endsWith('Ma')) {
    const key = name.slice(11, -2)
    const meta = typeof g.frameworkType === 'function'
      ? g.frameworkType('Network.' + key, 0, 8)
      : g.alloc(64)
    g.ret(meta, 0)
    return true
  }

  // --- NWPathMonitor ---
  if (name.includes('13NWPathMonitorC')) {
    if (name.includes('21requiredInterfaceType') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      g.ret(createPathMonitor(g, Number(g.x(0))))
      return true
    }
    if (name.endsWith('ycfC') || name.endsWith('ycfc')) {
      g.ret(createPathMonitor(g, null))
      return true
    }
    const obj = resolveSelfObj(g, 0)
    const monitor = g.objects.get(obj)?.value
    if (name.includes('18pathUpdateHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (monitor) monitor.updateHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('18pathUpdateHandler') && name.endsWith('vg')) {
      g.ret(monitor?.updateHandler?.ptr || monitor?.updateHandler?.fn || 0)
      return true
    }
    if (name.includes('5start')) {
      const queue = g.x(0) === obj ? g.x(1) : g.x(0)
      if (monitor) {
        monitor.queue = queue
        startPathMonitor(g, monitor)
      }
      g.ret(0)
      return true
    }
    if (name.includes('6cancel')) {
      if (monitor) cancelPathMonitor(g, monitor)
      g.ret(0)
      return true
    }
    if (name.includes('11currentPath')) {
      writeOutOrRet(g, monitor?.currentPath || makePathObject(g, monitor))
      return true
    }
  }

  // --- NWPath ---
  if (name.includes('6NWPathV')) {
    const obj = resolveSelfObj(g, 0)
    const path = g.objects.get(obj)?.value || computeCurrentPathState(g)
    if (name.includes('6status')) { g.ret(path.status); return true }
    if (name.includes('11isExpensive')) { g.ret(path.isExpensive ? 1 : 0); return true }
    if (name.includes('13isConstrained')) { g.ret(path.isConstrained ? 1 : 0); return true }
    if (name.includes('17usesInterfaceType')) {
      const t = Number(g.x(0) === obj ? g.x(1) : g.x(0))
      const uses = path.status === NW_PATH_STATUS.satisfied &&
        (path.activeInterface === t || (t === NW_INTERFACE_TYPE.loopback && path.activeInterface === NW_INTERFACE_TYPE.loopback))
      g.ret(uses ? 1 : 0)
      return true
    }
    if (name.includes('12supportsIPv4')) { g.ret(path.supportsIPv4 ? 1 : 0); return true }
    if (name.includes('12supportsIPv6')) { g.ret(path.supportsIPv6 ? 1 : 0); return true }
    if (name.includes('11supportsDNS')) { g.ret(path.supportsDNS ? 1 : 0); return true }
  }

  // --- NWParameters ---
  if (name.includes('12NWParametersC')) {
    if (name.includes('3tls') && name.endsWith('vgZ')) { g.ret(createParameters(g, { protocol: 'tcp', tls: true })); return true }
    if (name.includes('3tcp') && name.endsWith('vgZ')) { g.ret(createParameters(g, { protocol: 'tcp', tls: false })); return true }
    if (name.includes('4dtls') && name.endsWith('vgZ')) { g.ret(createParameters(g, { protocol: 'udp', tls: true })); return true }
    if (name.includes('3udp') && name.endsWith('vgZ')) { g.ret(createParameters(g, { protocol: 'udp', tls: false })); return true }
    const obj = resolveSelfObj(g, 0)
    const params = g.objects.get(obj)?.value
    if (name.includes('17includePeerToPeer') && name.endsWith('vs')) {
      const flag = g.x(0) === obj ? g.x(1) : g.x(0)
      if (params) params.includePeerToPeer = Boolean(flag & 1)
      g.ret(0)
      return true
    }
    if (name.includes('17includePeerToPeer') && name.endsWith('vg')) {
      g.ret(params?.includePeerToPeer ? 1 : 0)
      return true
    }
  }

  // --- NWConnection ---
  if (name.includes('12NWConnectionC')) {
    if (name.includes('4host4port') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      let host
      if (g.objects.has(g.x(0))) host = String(g.objects.get(g.x(0)).value ?? '')
      else if (typeof g.str === 'function') host = g.str(0)
      else host = safeCString(g, g.x(0))
      const port = g.objects.has(g.x(0)) ? g.x(1) : g.x(2)
      const params = g.objects.has(g.x(0)) ? g.x(2) : g.x(3)
      const ep = createHostEndpoint(g, host, String(port))
      g.ret(createConnection(g, ep, params))
      return true
    }
    if (name.includes('2to5using') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      g.ret(createConnection(g, g.x(0), g.x(1)))
      return true
    }
    const obj = resolveSelfObj(g, 0)
    const conn = g.objects.get(obj)?.value
    if (name.includes('18stateUpdateHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (conn) conn.stateChangedHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('5start')) {
      const queue = g.x(0) === obj ? g.x(1) : g.x(0)
      if (conn) {
        conn.queue = queue
        startConnection(g, conn)
      }
      g.ret(0)
      return true
    }
    if (name.includes('4send')) {
      const base = g.x(0) === obj ? 1 : 0
      const content = g.x(base)
      const ctx = g.x(base + 1)
      const isComplete = g.x(base + 2)
      const compFn = g.x(base + 3)
      const compCtx = g.x(base + 4)
      if (conn) sendOnConnection(g, conn, content, ctx, isComplete, retainCallback(g, compFn, compCtx))
      g.ret(0)
      return true
    }
    if (name.includes('14receiveMessage')) {
      const base = g.x(0) === obj ? 1 : 0
      const comp = retainCallback(g, g.x(base), g.x(base + 1))
      if (conn) receiveOnConnection(g, conn, 1, 0, comp, true)
      g.ret(0)
      return true
    }
    if (name.includes('7receive')) {
      const base = g.x(0) === obj ? 1 : 0
      const minLen = Number(g.x(base))
      const maxLen = Number(g.x(base + 1))
      const comp = retainCallback(g, g.x(base + 2), g.x(base + 3))
      if (conn) receiveOnConnection(g, conn, minLen, maxLen, comp, false)
      g.ret(0)
      return true
    }
    if (name.includes('6cancel')) {
      if (conn) cancelConnection(g, conn)
      g.ret(0)
      return true
    }
    if (name.includes('5state') && name.endsWith('vg')) {
      g.ret(conn ? conn.state : NW_CONNECTION_STATE.invalid)
      return true
    }
  }

  // --- NWBrowser ---
  if (name.includes('9NWBrowserC')) {
    if (name.includes('3for5using') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      g.ret(createBrowser(g, g.x(0), g.x(1)))
      return true
    }
    const obj = resolveSelfObj(g, 0)
    const browser = g.objects.get(obj)?.value
    if (name.includes('18stateUpdateHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (browser) browser.stateChangedHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('26browseResultsChangedHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (browser) browser.resultsChangedHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('5start')) {
      const queue = g.x(0) === obj ? g.x(1) : g.x(0)
      if (browser) {
        browser.queue = queue
        startBrowser(g, browser)
      }
      g.ret(0)
      return true
    }
    if (name.includes('6cancel')) {
      if (browser) cancelBrowser(g, browser)
      g.ret(0)
      return true
    }
    if (name.includes('13browseResults') && name.endsWith('vg')) {
      const arr = browser ? Array.from(browser.results.values()) : []
      g.ret(g.object('NSArray', arr))
      return true
    }
  }

  // --- NWListener ---
  if (name.includes('10NWListenerC')) {
    if (name.includes('5using2on') && (name.endsWith('cfC') || name.endsWith('cfc'))) {
      g.reg(21, 0n)
      const paramsObj = g.x(0)
      const port = Number(g.x(1)) || 0
      g.ret(createListener(g, paramsObj, port))
      return true
    }
    const obj = resolveSelfObj(g, 0)
    const listener = g.objects.get(obj)?.value
    if (name.includes('18stateUpdateHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (listener) listener.stateChangedHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('20newConnectionHandler') && name.endsWith('vs')) {
      const fn = g.x(0) === obj ? g.x(1) : g.x(0)
      const ctx = g.x(0) === obj ? g.x(2) : g.x(1)
      if (listener) listener.newConnectionHandler = retainCallback(g, fn, ctx)
      g.ret(0)
      return true
    }
    if (name.includes('7service') && name.endsWith('vs')) {
      const svcObj = g.x(0) === obj ? g.x(1) : g.x(0)
      if (listener) listener.advertiseDescriptor = g.objects.get(svcObj)?.value || null
      g.ret(0)
      return true
    }
    if (name.includes('5start')) {
      const queue = g.x(0) === obj ? g.x(1) : g.x(0)
      if (listener) {
        listener.queue = queue
        startListener(g, listener)
      }
      g.ret(0)
      return true
    }
    if (name.includes('6cancel')) {
      if (listener) cancelListener(g, listener)
      g.ret(0)
      return true
    }
    if (name.includes('4port') && name.endsWith('vg')) {
      g.ret(listener ? listener.port : 0)
      return true
    }
  }

  return false
}

export function networkImport(g, name) {
  if (typeof name !== 'string') return false

  if (name.startsWith('_$s7Network')) {
    return dispatchSwiftNetwork(g, name)
  }

  switch (name) {
    // --- NWPathMonitor ---
    case '_nw_path_monitor_create':
      g.ret(createPathMonitor(g, null))
      return true
    case '_nw_path_monitor_create_with_type':
      g.ret(createPathMonitor(g, Number(g.reg(0) & 0xffffffffn)))
      return true
    case '_nw_path_monitor_prohibit_interface_type': {
      const m = g.objects.get(g.x(0))?.value
      if (m?.prohibitedInterfaceTypes) m.prohibitedInterfaceTypes.add(Number(g.reg(1) & 0xffffffffn))
      g.ret(0)
      return true
    }
    case '_nw_path_monitor_set_update_handler': {
      const m = g.objects.get(g.x(0))?.value
      if (m) m.updateHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_path_monitor_set_cancel_handler': {
      const m = g.objects.get(g.x(0))?.value
      if (m) m.cancelHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_path_monitor_set_queue': {
      const m = g.objects.get(g.x(0))?.value
      if (m) m.queue = g.x(1)
      g.ret(0)
      return true
    }
    case '_nw_path_monitor_start': {
      const m = g.objects.get(g.x(0))?.value
      if (m) startPathMonitor(g, m)
      g.ret(0)
      return true
    }
    case '_nw_path_monitor_cancel': {
      const m = g.objects.get(g.x(0))?.value
      if (m) cancelPathMonitor(g, m)
      g.ret(0)
      return true
    }

    // --- NWPath & NWInterface ---
    case '_nw_path_get_status': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p ? p.status : NW_PATH_STATUS.invalid)
      return true
    }
    case '_nw_path_is_expensive': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.isExpensive ? 1 : 0)
      return true
    }
    case '_nw_path_is_constrained': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.isConstrained ? 1 : 0)
      return true
    }
    case '_nw_path_uses_interface_type': {
      const p = g.objects.get(g.x(0))?.value
      const type = Number(g.reg(1) & 0xffffffffn)
      const uses = Boolean(p && p.status === NW_PATH_STATUS.satisfied && p.activeInterface === type)
      g.ret(uses ? 1 : 0)
      return true
    }
    case '_nw_path_supports_ipv4': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.supportsIPv4 ? 1 : 0)
      return true
    }
    case '_nw_path_supports_ipv6': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.supportsIPv6 ? 1 : 0)
      return true
    }
    case '_nw_path_supports_dns': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.supportsDNS ? 1 : 0)
      return true
    }
    case '_nw_path_is_equal': {
      const a = g.objects.get(g.x(0))?.value
      const b = g.objects.get(g.x(1))?.value
      const eq = Boolean(
        a && b &&
        a.status === b.status &&
        a.isExpensive === b.isExpensive &&
        a.isConstrained === b.isConstrained &&
        a.activeInterface === b.activeInterface
      )
      g.ret(eq ? 1 : 0)
      return true
    }
    case '_nw_path_enumerate_interfaces': {
      const p = g.objects.get(g.x(0))?.value
      const blk = retainCallback(g, g.x(1))
      if (p?.interfaces && blk) {
        for (const iface of p.interfaces) {
          const ifaceObj = g.object('NWInterface', { ...iface, nameCStr: 0 })
          const cont = invokeCallback(g, blk, ifaceObj)
          if (cont === 0n) break
        }
      }
      g.ret(0)
      return true
    }
    case '_nw_interface_get_type': {
      const iface = g.objects.get(g.x(0))?.value
      g.ret(iface?.type ?? NW_INTERFACE_TYPE.other)
      return true
    }
    case '_nw_interface_get_name': {
      const iface = g.objects.get(g.x(0))?.value
      if (!iface) { g.ret(0); return true }
      if (!iface.nameCStr) iface.nameCStr = allocCString(g, iface.name || 'en0')
      g.ret(iface.nameCStr)
      return true
    }
    case '_nw_interface_get_index': {
      const iface = g.objects.get(g.x(0))?.value
      g.ret(iface?.index ?? 0)
      return true
    }

    // --- NWEndpoint ---
    case '_nw_endpoint_create_host': {
      const hostname = safeCString(g, g.x(0))
      const port = safeCString(g, g.x(1))
      g.ret(createHostEndpoint(g, hostname, port))
      return true
    }
    case '_nw_endpoint_create_bonjour_service': {
      const svcName = safeCString(g, g.x(0))
      const svcType = safeCString(g, g.x(1))
      const domain = safeCString(g, g.x(2)) || 'local.'
      g.ret(createBonjourEndpoint(g, svcName, svcType, domain))
      return true
    }
    case '_nw_endpoint_create_url': {
      g.ret(createUrlEndpoint(g, safeCString(g, g.x(0))))
      return true
    }
    case '_nw_endpoint_get_hostname': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.hostnameCStr) ep.hostnameCStr = allocCString(g, ep.hostname || '')
      g.ret(ep.hostnameCStr)
      return true
    }
    case '_nw_endpoint_get_port': {
      const ep = g.objects.get(g.x(0))?.value
      g.ret(ep ? (ep.portNumber & 0xffff) : 0)
      return true
    }
    case '_nw_endpoint_get_port_string': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.portCStr) ep.portCStr = allocCString(g, ep.port || String(ep.portNumber || 0))
      g.ret(ep.portCStr)
      return true
    }
    case '_nw_endpoint_get_type': {
      const ep = g.objects.get(g.x(0))?.value
      g.ret(ep ? ep.type : NW_ENDPOINT_TYPE.invalid)
      return true
    }
    case '_nw_endpoint_get_url': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.urlCStr) ep.urlCStr = allocCString(g, ep.url || '')
      g.ret(ep.urlCStr)
      return true
    }
    case '_nw_endpoint_get_bonjour_service_name': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.nameCStr) ep.nameCStr = allocCString(g, ep.name || '')
      g.ret(ep.nameCStr)
      return true
    }
    case '_nw_endpoint_get_bonjour_service_type': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.typeCStr) ep.typeCStr = allocCString(g, ep.serviceType || '')
      g.ret(ep.typeCStr)
      return true
    }
    case '_nw_endpoint_get_bonjour_service_domain': {
      const ep = g.objects.get(g.x(0))?.value
      if (!ep) { g.ret(0); return true }
      if (!ep.domainCStr) ep.domainCStr = allocCString(g, ep.domain || 'local.')
      g.ret(ep.domainCStr)
      return true
    }

    // --- NWParameters ---
    case '_nw_parameters_create':
      g.ret(createParameters(g, { protocol: 'tcp', tls: false }))
      return true
    case '_nw_parameters_create_secure_tcp': {
      const tlsBlock = g.reg(0)
      const disabled = tlsBlock === 0xffffffffffffffffn ||
        g.names?.get(Number(tlsBlock)) === '_nw_parameters_configure_protocol_disable'
      g.ret(createParameters(g, { protocol: 'tcp', tls: !disabled }))
      return true
    }
    case '_nw_parameters_create_secure_udp': {
      const dtlsBlock = g.reg(0)
      const disabled = dtlsBlock === 0xffffffffffffffffn ||
        g.names?.get(Number(dtlsBlock)) === '_nw_parameters_configure_protocol_disable'
      g.ret(createParameters(g, { protocol: 'udp', tls: !disabled }))
      return true
    }
    case '_nw_parameters_create_legacy_tcp_socket':
      g.ret(createParameters(g, { protocol: 'tcp', tls: false, legacy: true }))
      return true
    case '_nw_parameters_set_include_peer_to_peer': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.includePeerToPeer = Boolean(g.x(1) & 1)
      g.ret(0)
      return true
    }
    case '_nw_parameters_get_include_peer_to_peer': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(p?.includePeerToPeer ? 1 : 0)
      return true
    }
    case '_nw_parameters_set_allow_local_endpoint_reuse': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.allowLocalEndpointReuse = Boolean(g.x(1) & 1)
      g.ret(0)
      return true
    }
    case '_nw_parameters_set_required_interface_type': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.requiredInterfaceType = Number(g.reg(1) & 0xffffffffn)
      g.ret(0)
      return true
    }
    case '_nw_parameters_set_prohibit_expensive': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.prohibitExpensive = Boolean(g.x(1) & 1)
      g.ret(0)
      return true
    }
    case '_nw_parameters_set_prohibit_constrained': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.prohibitConstrained = Boolean(g.x(1) & 1)
      g.ret(0)
      return true
    }
    case '_nw_parameters_set_local_endpoint': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.localEndpoint = g.x(1)
      g.ret(0)
      return true
    }
    case '_nw_parameters_copy_default_protocol_stack': {
      const p = g.objects.get(g.x(0))?.value
      g.ret(g.object('NWProtocolStack', { protocol: p?.protocol || 'tcp', tls: Boolean(p?.tls) }))
      return true
    }
    case '_nw_parameters_set_service_class': {
      const p = g.objects.get(g.x(0))?.value
      if (p) p.serviceClass = Number(g.reg(1) & 0xffffffffn)
      g.ret(0)
      return true
    }

    // --- NWConnection ---
    case '_nw_connection_create':
      g.ret(createConnection(g, g.x(0), g.x(1)))
      return true
    case '_nw_connection_set_queue': {
      const c = g.objects.get(g.x(0))?.value
      if (c) c.queue = g.x(1)
      g.ret(0)
      return true
    }
    case '_nw_connection_set_state_changed_handler': {
      const c = g.objects.get(g.x(0))?.value
      if (c) c.stateChangedHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_connection_set_viability_changed_handler': {
      const c = g.objects.get(g.x(0))?.value
      if (c) c.viabilityChangedHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_connection_set_better_path_available_handler': {
      const c = g.objects.get(g.x(0))?.value
      if (c) c.betterPathAvailableHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_connection_start': {
      const c = g.objects.get(g.x(0))?.value
      if (c) startConnection(g, c)
      g.ret(0)
      return true
    }
    case '_nw_connection_send': {
      const c = g.objects.get(g.x(0))?.value
      const content = g.x(1)
      const context = g.x(2)
      const isComplete = g.x(3)
      const completionRaw = g.reg(4)
      const completion = isSentinelBlock(completionRaw) ? null : retainCallback(g, Number(completionRaw))
      if (c) sendOnConnection(g, c, content, context, isComplete, completion)
      g.ret(0)
      return true
    }
    case '_nw_connection_receive': {
      const c = g.objects.get(g.x(0))?.value
      const minLen = Number(g.reg(1) & 0xffffffffn)
      const maxLen = Number(g.reg(2) & 0xffffffffn)
      const completion = retainCallback(g, g.x(3))
      if (c) receiveOnConnection(g, c, minLen, maxLen, completion, false)
      g.ret(0)
      return true
    }
    case '_nw_connection_receive_message': {
      const c = g.objects.get(g.x(0))?.value
      const completion = retainCallback(g, g.x(1))
      if (c) receiveOnConnection(g, c, 1, 0, completion, true)
      g.ret(0)
      return true
    }
    case '_nw_connection_cancel':
    case '_nw_connection_force_cancel': {
      const c = g.objects.get(g.x(0))?.value
      if (c) cancelConnection(g, c)
      g.ret(0)
      return true
    }
    case '_nw_connection_copy_endpoint': {
      const c = g.objects.get(g.x(0))?.value
      g.ret(c?.endpointObj || 0)
      return true
    }
    case '_nw_connection_copy_parameters': {
      const c = g.objects.get(g.x(0))?.value
      g.ret(c?.parametersObj || 0)
      return true
    }
    case '_nw_connection_copy_current_path':
      g.ret(makePathObject(g, null))
      return true

    // --- NWBrowser & Descriptors ---
    case '_nw_browse_descriptor_create_bonjour_service':
    case '_nw_browser_create_descriptor': {
      const type = safeCString(g, g.x(0))
      const domain = safeCString(g, g.x(1)) || 'local.'
      g.ret(createBrowseDescriptor(g, type, domain))
      return true
    }
    case '_nw_browse_descriptor_set_include_txt_record': {
      const d = g.objects.get(g.x(0))?.value
      if (d) d.includeTxtRecord = Boolean(g.x(1) & 1)
      g.ret(0)
      return true
    }
    case '_nw_browse_descriptor_get_include_txt_record': {
      const d = g.objects.get(g.x(0))?.value
      g.ret(d?.includeTxtRecord ? 1 : 0)
      return true
    }
    case '_nw_browse_descriptor_get_bonjour_service_type': {
      const d = g.objects.get(g.x(0))?.value
      if (!d) { g.ret(0); return true }
      if (!d.typeCStr) d.typeCStr = allocCString(g, d.type || '')
      g.ret(d.typeCStr)
      return true
    }
    case '_nw_browse_descriptor_get_bonjour_service_domain': {
      const d = g.objects.get(g.x(0))?.value
      if (!d) { g.ret(0); return true }
      if (!d.domainCStr) d.domainCStr = allocCString(g, d.domain || 'local.')
      g.ret(d.domainCStr)
      return true
    }
    case '_nw_advertise_descriptor_create_bonjour_service': {
      const svcName = safeCString(g, g.x(0))
      const svcType = safeCString(g, g.x(1))
      const domain = safeCString(g, g.x(2)) || 'local.'
      g.ret(createAdvertiseDescriptor(g, svcName, svcType, domain))
      return true
    }
    case '_nw_browser_create':
      g.ret(createBrowser(g, g.x(0), g.x(1)))
      return true
    case '_nw_browser_set_queue': {
      const b = g.objects.get(g.x(0))?.value
      if (b) b.queue = g.x(1)
      g.ret(0)
      return true
    }
    case '_nw_browser_set_state_changed_handler': {
      const b = g.objects.get(g.x(0))?.value
      if (b) b.stateChangedHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_browser_set_browse_results_changed_handler': {
      const b = g.objects.get(g.x(0))?.value
      if (b) b.resultsChangedHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_browser_start': {
      const b = g.objects.get(g.x(0))?.value
      if (b) startBrowser(g, b)
      g.ret(0)
      return true
    }
    case '_nw_browser_cancel': {
      const b = g.objects.get(g.x(0))?.value
      if (b) cancelBrowser(g, b)
      g.ret(0)
      return true
    }
    case '_nw_browse_result_copy_endpoint': {
      const r = g.objects.get(g.x(0))?.value
      g.ret(r?.endpointObj || 0)
      return true
    }
    case '_nw_browse_result_get_changes': {
      const oldRes = g.x(0)
      const newRes = g.x(1)
      if (!oldRes && newRes) g.ret(NW_BROWSE_RESULT_CHANGE.resultAdded)
      else if (oldRes && !newRes) g.ret(NW_BROWSE_RESULT_CHANGE.resultRemoved)
      else if (oldRes === newRes) g.ret(NW_BROWSE_RESULT_CHANGE.identical)
      else g.ret(NW_BROWSE_RESULT_CHANGE.txtRecordChanged)
      return true
    }
    case '_nw_browse_result_copy_txt_record_object': {
      const r = g.objects.get(g.x(0))?.value
      g.ret(r?.txtRecord ? g.object('NWTXTRecord', { ...r.txtRecord }) : 0)
      return true
    }

    // --- NWListener ---
    case '_nw_listener_create':
      g.ret(createListener(g, g.x(0), 0))
      return true
    case '_nw_listener_create_with_port': {
      const portStr = safeCString(g, g.x(0))
      const port = Number.parseInt(portStr, 10) || 0
      g.ret(createListener(g, g.x(1), port))
      return true
    }
    case '_nw_listener_set_queue': {
      const l = g.objects.get(g.x(0))?.value
      if (l) l.queue = g.x(1)
      g.ret(0)
      return true
    }
    case '_nw_listener_set_state_changed_handler': {
      const l = g.objects.get(g.x(0))?.value
      if (l) l.stateChangedHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_listener_set_new_connection_handler': {
      const l = g.objects.get(g.x(0))?.value
      if (l) l.newConnectionHandler = retainCallback(g, g.x(1))
      g.ret(0)
      return true
    }
    case '_nw_listener_set_advertise_descriptor': {
      const l = g.objects.get(g.x(0))?.value
      const adv = g.objects.get(g.x(1))?.value
      if (l) {
        l.advertiseDescriptor = adv || null
        if (l.state === NW_LISTENER_STATE.ready && adv) {
          const st = ensureNetworkState(g)
          const svc = {
            name: adv.name || `service-${l.id}`,
            type: adv.type,
            domain: adv.domain || 'local.',
            port: l.port,
            listener: l,
            txtRecord: adv.txtRecord || null,
          }
          st.advertisedServices.set(serviceKey(svc), svc)
          notifyBrowsersOfServiceChange(g, svc, true)
        }
      }
      g.ret(0)
      return true
    }
    case '_nw_listener_start': {
      const l = g.objects.get(g.x(0))?.value
      if (l) startListener(g, l)
      g.ret(0)
      return true
    }
    case '_nw_listener_cancel': {
      const l = g.objects.get(g.x(0))?.value
      if (l) cancelListener(g, l)
      g.ret(0)
      return true
    }
    case '_nw_listener_get_port': {
      const l = g.objects.get(g.x(0))?.value
      g.ret(l ? (l.port & 0xffff) : 0)
      return true
    }

    // --- Errors, ContentContext, Retain/Release ---
    case '_nw_error_get_error_domain': {
      const e = g.objects.get(g.x(0))?.value
      g.ret(e?.domain ?? 0)
      return true
    }
    case '_nw_error_get_error_code': {
      const e = g.objects.get(g.x(0))?.value
      g.ret(e?.code ?? 0)
      return true
    }
    case '_nw_content_context_create': {
      const id = safeCString(g, g.x(0)) || 'custom'
      g.ret(g.object('NWContentContext', { kind: 'nwContentContext', identifier: id, isFinal: false }))
      return true
    }
    case '_nw_content_context_get_is_final': {
      const ctx = g.objects.get(g.x(0))?.value
      g.ret(ctx?.isFinal ? 1 : 0)
      return true
    }
    case '_nw_retain':
      g.ret(g.x(0))
      return true
    case '_nw_release':
      g.ret(0)
      return true

    // --- dispatch_data_t helpers for Network.framework send/receive ---
    case '_dispatch_data_create': {
      const ptr = g.x(0)
      const size = Number(g.x(1))
      if (!Number.isSafeInteger(size) || size < 0 || size > MAX_NW_BUFFER_LEN) {
        g.ret(makeDispatchData(g, new Uint8Array(0)))
        return true
      }
      const bytes = size > 0 && ptr ? g.read(ptr, size) : new Uint8Array(0)
      g.ret(makeDispatchData(g, bytes))
      return true
    }
    case '_dispatch_data_get_size': {
      const bytes = extractNWBytes(g, g.x(0))
      g.ret(bytes.length)
      return true
    }
    case '_dispatch_data_create_map': {
      const bytes = extractNWBytes(g, g.x(0))
      const bufOutPtr = g.x(1)
      const sizeOutPtr = g.x(2)
      const mem = bytes.length ? g.alloc(bytes.length) : 0
      if (bytes.length) g.write(mem, bytes)
      if (bufOutPtr) g.put(bufOutPtr, mem)
      if (sizeOutPtr) g.put(sizeOutPtr, bytes.length)
      g.ret(makeDispatchData(g, bytes))
      return true
    }
    case '_dispatch_data_apply': {
      const bytes = extractNWBytes(g, g.x(0))
      const applier = retainCallback(g, g.x(1))
      if (applier && bytes.length > 0) {
        const mem = g.alloc(bytes.length)
        g.write(mem, bytes)
        const ok = invokeCallback(g, applier, g.x(0), 0, mem, bytes.length)
        g.ret(ok ? 1 : 0)
        return true
      }
      g.ret(1)
      return true
    }
    case '_dispatch_data_create_concat': {
      const a = extractNWBytes(g, g.x(0))
      const b = extractNWBytes(g, g.x(1))
      const out = new Uint8Array(a.length + b.length)
      out.set(a, 0)
      out.set(b, a.length)
      g.ret(makeDispatchData(g, out))
      return true
    }
    case '_dispatch_data_create_subrange': {
      const src = extractNWBytes(g, g.x(0))
      const offset = Math.min(src.length, Math.max(0, Number(g.x(1))))
      const length = Math.min(src.length - offset, Math.max(0, Number(g.x(2))))
      g.ret(makeDispatchData(g, src.subarray(offset, offset + length)))
      return true
    }
  }

  return false
}

// ============================================================================
// 9. Objective-C / Runtime Message Dispatch (`networkMessage`)
// ============================================================================

export function networkMessage(g, obj, selector) {
  const rec = g.objects.get(obj)
  const name = rec?.name || g.objName?.(obj) || ''
  if (!isNetworkClass(name)) return false
  const val = rec?.value

  // dispatch_data_t bridges to NSData in Objective-C / Swift!
  if (name === 'OS_dispatch_data') {
    if (selector === 'length') { g.ret(val instanceof Uint8Array ? val.length : 0); return true }
    if (selector === 'bytes') {
      const b = val instanceof Uint8Array ? val : new Uint8Array(0)
      const mem = b.length ? g.alloc(b.length) : 0
      if (b.length) g.write(mem, b)
      g.ret(mem)
      return true
    }
  }

  switch (selector) {
    case 'status':
      g.ret(val?.status ?? 0)
      return true
    case 'isExpensive':
      g.ret(val?.isExpensive ? 1 : 0)
      return true
    case 'isConstrained':
      g.ret(val?.isConstrained ? 1 : 0)
      return true
    case 'supportsIPv4':
      g.ret(val?.supportsIPv4 ? 1 : 0)
      return true
    case 'supportsIPv6':
      g.ret(val?.supportsIPv6 ? 1 : 0)
      return true
    case 'supportsDNS':
      g.ret(val?.supportsDNS ? 1 : 0)
      return true
    case 'usesInterfaceType:': {
      const t = Number(g.reg(2) & 0xffffffffn)
      g.ret(val?.status === NW_PATH_STATUS.satisfied && val?.activeInterface === t ? 1 : 0)
      return true
    }
    case 'currentPath':
      g.ret(val?.currentPath || makePathObject(g, val?.kind === 'nwPathMonitor' ? val : null))
      return true
    case 'start':
    case 'startWithQueue:': {
      if (val?.kind === 'nwPathMonitor') {
        if (selector === 'startWithQueue:') val.queue = g.x(2)
        startPathMonitor(g, val)
        return true
      }
      if (val?.kind === 'nwConnection') {
        if (selector === 'startWithQueue:') val.queue = g.x(2)
        startConnection(g, val)
        return true
      }
      if (val?.kind === 'nwListener') {
        if (selector === 'startWithQueue:') val.queue = g.x(2)
        startListener(g, val)
        return true
      }
      if (val?.kind === 'nwBrowser') {
        if (selector === 'startWithQueue:') val.queue = g.x(2)
        startBrowser(g, val)
        return true
      }
      return false
    }
    case 'cancel': {
      if (val?.kind === 'nwPathMonitor') { cancelPathMonitor(g, val); return true }
      if (val?.kind === 'nwConnection') { cancelConnection(g, val); return true }
      if (val?.kind === 'nwListener') { cancelListener(g, val); return true }
      if (val?.kind === 'nwBrowser') { cancelBrowser(g, val); return true }
      return false
    }
    case 'state':
      g.ret(val?.state ?? 0)
      return true
    case 'port':
      g.ret(val?.portNumber ?? val?.port ?? 0)
      return true
    case 'hostname':
      g.ret(g.object('NSString', val?.hostname || ''))
      return true
    case 'endpoint':
      g.ret(val?.endpointObj || 0)
      return true
    case 'parameters':
      g.ret(val?.parametersObj || 0)
      return true
    case 'includePeerToPeer':
      g.ret(val?.includePeerToPeer ? 1 : 0)
      return true
    case 'setIncludePeerToPeer:':
      if (val) val.includePeerToPeer = Boolean(g.x(2) & 1)
      return true
    case 'browseResults':
      g.ret(g.object('NSArray', val?.results ? Array.from(val.results.values()) : []))
      return true
    case 'code':
      g.ret(val?.code ?? 0)
      return true
    case 'domain':
      g.ret(g.object('NSString', String(val?.domain ?? '')))
      return true
    case 'description':
      g.ret(g.object('NSString', `<${name}>`))
      return true
  }

  return false
}
