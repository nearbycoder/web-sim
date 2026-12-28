// SDL3 High-Level Emulation (HLE) for Android ARM64 native apps.
// Bridges SDL3 windowing, OpenGL ES 3.0 context, events, input, audio streams,
// file I/O (APK assets + internal storage), timers, properties, and threads.

export const SDL_EVENT_QUIT = 0x100
export const SDL_EVENT_WINDOW_SHOWN = 0x202
export const SDL_EVENT_WINDOW_EXPOSED = 0x204
export const SDL_EVENT_WINDOW_RESIZED = 0x206
export const SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED = 0x207
export const SDL_EVENT_WINDOW_FOCUS_GAINED = 0x20E
export const SDL_EVENT_WINDOW_FOCUS_LOST = 0x20F
export const SDL_EVENT_KEY_DOWN = 0x300
export const SDL_EVENT_KEY_UP = 0x301
export const SDL_EVENT_TEXT_INPUT = 0x303
export const SDL_EVENT_MOUSE_MOTION = 0x400
export const SDL_EVENT_MOUSE_BUTTON_DOWN = 0x401
export const SDL_EVENT_MOUSE_BUTTON_UP = 0x402
export const SDL_EVENT_MOUSE_WHEEL = 0x403
export const SDL_EVENT_FINGER_DOWN = 0x700
export const SDL_EVENT_FINGER_UP = 0x701
export const SDL_EVENT_FINGER_MOTION = 0x702
export const SDL_EVENT_FINGER_CANCELED = 0x703

const SDL_AUDIO_S16 = 0x8010
const SDL_AUDIO_F32 = 0x8120
const SDL_PIXELFORMAT_ABGR8888 = 0x16762004

export class Sdl3Bridge {
  constructor(rt, gles, fs, {
    width = 1280,
    height = 720,
    pixelDensity = 2.0,
    onSwap = null,
    onAudio = null,
    onLog = null,
  } = {}) {
    this.rt = rt
    this.gles = gles
    this.fs = fs
    this.width = width
    this.height = height
    this.pixelDensity = pixelDensity
    this.onSwap = onSwap || (() => {})
    this.onAudio = onAudio || (() => {})
    this.onLog = onLog || (() => {})

    this.startMs = typeof performance !== 'undefined' ? performance.now() : Date.now()
    this.events = []
    this.eventWatches = []
    this.keyStatePtr = 0
    this.keyState = new Uint8Array(512)
    this.mouseX = 0
    this.mouseY = 0
    this.mouseButtons = 0
    this.relMouseX = 0
    this.relMouseY = 0
    this.relativeMouseMode = false
    this.textInputActive = false
    this.clipboardText = ''
    this.lastError = ''
    this.errorBufPtr = 0
    this.platformPtr = 0
    this.storagePathPtr = 0
    this.displayNamePtr = 0
    this.displayModePtr = 0
    this.glAttributes = new Map()
    this.swapInterval = 1
    this.windowHandle = 0x1001n
    this.glContextHandle = 0x2001n
    this.windowPropsId = 1
    this.nextPropId = 2
    this.properties = new Map([[1, new Map()]])
    this.audioStreams = new Map()
    this.nextAudioId = 1
    this.hints = new Map()
    this.frameCount = 0
    this.quitRequested = false
    this.yieldForSwap = false
    this.stringCache = new Map()
    this.jniEnvPtr = 0
    this.activityPtr = 0x7001n
  }

  nowNs() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    return BigInt(Math.max(0, Math.round((now - this.startMs) * 1e6)))
  }

  nowMs() {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    return BigInt(Math.max(0, Math.floor(now - this.startMs)))
  }

  resize(width, height, pixelDensity = this.pixelDensity) {
    this.width = Math.max(1, Math.round(width))
    this.height = Math.max(1, Math.round(height))
    this.pixelDensity = pixelDensity
    this.gles.resize(this.width, this.height)
    this.updateDisplayModeStruct()
    this.pushEvent({ type: SDL_EVENT_WINDOW_RESIZED, data1: this.width, data2: this.height })
    this.pushEvent({ type: SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED, data1: this.width, data2: this.height })
  }

  pushEvent(ev) {
    this.events.push({ timestamp: this.nowNs(), ...ev })
  }

  setKey(scancode, keycode, down, mod = 0, repeat = false) {
    if (scancode >= 0 && scancode < 512) {
      this.keyState[scancode] = down ? 1 : 0
      if (this.keyStatePtr) this.rt.writeU8(this.keyStatePtr + scancode, down ? 1 : 0)
    }
    this.pushEvent({
      type: down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP,
      scancode, key: keycode, mod, down, repeat,
    })
  }

  pushTextInput(text) {
    if (!text) return
    this.pushEvent({ type: SDL_EVENT_TEXT_INPUT, text })
  }

  pushMouseMotion(x, y, dx = 0, dy = 0, buttons = this.mouseButtons) {
    this.mouseX = x
    this.mouseY = y
    this.relMouseX += dx
    this.relMouseY += dy
    this.mouseButtons = buttons
    this.pushEvent({ type: SDL_EVENT_MOUSE_MOTION, x, y, dx, dy, state: buttons })
  }

  pushMouseButton(button, down, x, y, clicks = 1) {
    this.mouseX = x
    this.mouseY = y
    const mask = 1 << (Math.max(1, button) - 1)
    if (down) this.mouseButtons |= mask
    else this.mouseButtons &= ~mask
    this.pushEvent({
      type: down ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP,
      button, down, clicks, x, y,
    })
  }

  pushMouseWheel(dx, dy, mouseX = this.mouseX, mouseY = this.mouseY) {
    this.pushEvent({ type: SDL_EVENT_MOUSE_WHEEL, x: dx, y: dy, mouseX, mouseY })
  }

  pushFinger(kind, fingerId, normX, normY, dx = 0, dy = 0, pressure = 1.0) {
    const type = kind === 'down' ? SDL_EVENT_FINGER_DOWN
      : kind === 'up' ? SDL_EVENT_FINGER_UP
      : kind === 'cancel' ? SDL_EVENT_FINGER_CANCELED
      : SDL_EVENT_FINGER_MOTION
    this.pushEvent({ type, touchId: 1n, fingerId: BigInt(fingerId), x: normX, y: normY, dx, dy, pressure })
  }

  updateDisplayModeStruct() {
    if (!this.displayModePtr) this.displayModePtr = this.rt.malloc(64)
    const p = this.displayModePtr
    this.rt.writeU32(p + 0, 1) // displayID
    this.rt.writeU32(p + 4, SDL_PIXELFORMAT_ABGR8888)
    this.rt.writeI32(p + 8, Math.round(this.width / this.pixelDensity))
    this.rt.writeI32(p + 12, Math.round(this.height / this.pixelDensity))
    this.rt.writeF32(p + 16, this.pixelDensity)
    this.rt.writeF32(p + 20, 60.0)
    this.rt.writeI32(p + 24, 60)
    this.rt.writeI32(p + 28, 1)
    this.rt.writeU64(p + 32, 0n)
  }

  writeEventToGuest(evPtr, ev) {
    const rt = this.rt
    const p = Number(evPtr)
    rt.zeroGuest(p, 128)
    rt.writeU32(p + 0, ev.type >>> 0)
    rt.writeU32(p + 4, 0)
    rt.writeU64(p + 8, BigInt(ev.timestamp ?? this.nowNs()))
    if (ev.type >= 0x200 && ev.type < 0x300) {
      rt.writeU32(p + 16, 1) // windowID
      rt.writeI32(p + 20, ev.data1 | 0)
      rt.writeI32(p + 24, ev.data2 | 0)
    } else if (ev.type === SDL_EVENT_KEY_DOWN || ev.type === SDL_EVENT_KEY_UP) {
      rt.writeU32(p + 16, 1) // windowID
      rt.writeU32(p + 20, 1) // keyboard which
      rt.writeU32(p + 24, ev.scancode >>> 0)
      rt.writeU32(p + 28, ev.key >>> 0)
      rt.writeU16(p + 32, (ev.mod ?? 0) & 0xffff)
      rt.writeU16(p + 34, 0)
      rt.writeU8(p + 36, ev.down ? 1 : 0)
      rt.writeU8(p + 37, ev.repeat ? 1 : 0)
    } else if (ev.type === SDL_EVENT_TEXT_INPUT) {
      rt.writeU32(p + 16, 1)
      const tp = rt.allocTempCString(ev.text || '')
      rt.writeU64(p + 24, BigInt(tp))
    } else if (ev.type === SDL_EVENT_MOUSE_MOTION) {
      rt.writeU32(p + 16, 1)
      rt.writeU32(p + 20, 1)
      rt.writeU32(p + 24, (ev.state ?? 0) >>> 0)
      rt.writeF32(p + 28, ev.x ?? 0)
      rt.writeF32(p + 32, ev.y ?? 0)
      rt.writeF32(p + 36, ev.dx ?? 0)
      rt.writeF32(p + 40, ev.dy ?? 0)
    } else if (ev.type === SDL_EVENT_MOUSE_BUTTON_DOWN || ev.type === SDL_EVENT_MOUSE_BUTTON_UP) {
      rt.writeU32(p + 16, 1)
      rt.writeU32(p + 20, 1)
      rt.writeU8(p + 24, (ev.button ?? 1) & 0xff)
      rt.writeU8(p + 25, ev.down ? 1 : 0)
      rt.writeU8(p + 26, (ev.clicks ?? 1) & 0xff)
      rt.writeF32(p + 28, ev.x ?? 0)
      rt.writeF32(p + 32, ev.y ?? 0)
    } else if (ev.type === SDL_EVENT_MOUSE_WHEEL) {
      rt.writeU32(p + 16, 1)
      rt.writeU32(p + 20, 1)
      rt.writeF32(p + 24, ev.x ?? 0)
      rt.writeF32(p + 28, ev.y ?? 0)
      rt.writeU32(p + 32, 0)
      rt.writeF32(p + 36, ev.mouseX ?? 0)
      rt.writeF32(p + 40, ev.mouseY ?? 0)
      rt.writeI32(p + 44, Math.trunc(ev.x ?? 0))
      rt.writeI32(p + 48, Math.trunc(ev.y ?? 0))
    } else if (ev.type >= SDL_EVENT_FINGER_DOWN && ev.type <= SDL_EVENT_FINGER_CANCELED) {
      rt.writeU64(p + 16, ev.touchId ?? 1n)
      rt.writeU64(p + 24, ev.fingerId ?? 1n)
      rt.writeF32(p + 32, ev.x ?? 0)
      rt.writeF32(p + 36, ev.y ?? 0)
      rt.writeF32(p + 40, ev.dx ?? 0)
      rt.writeF32(p + 44, ev.dy ?? 0)
      rt.writeF32(p + 48, ev.pressure ?? 1.0)
      rt.writeU32(p + 52, 1)
    }
  }

  cachedCString(str) {
    let ptr = this.stringCache.get(str)
    if (!ptr) {
      ptr = this.rt.allocCString(str)
      this.stringCache.set(str, ptr)
    }
    return ptr
  }

  ensureJniEnv() {
    if (this.jniEnvPtr) return this.jniEnvPtr
    // Provide a safe stub JNINativeInterface table so any JNI probe returns null/0 cleanly.
    const tablePtr = this.rt.malloc(256 * 8)
    const stubAddr = this.rt.symbolAddress('__web_sim_jni_stub')
    for (let i = 0; i < 256; i++) this.rt.writeU64(tablePtr + i * 8, stubAddr)
    const envPtr = this.rt.malloc(16)
    this.rt.writeU64(envPtr, BigInt(tablePtr))
    this.jniEnvPtr = envPtr
    return envPtr
  }

  register(table) {
    const rt = this.rt
    const self = this

    const fns = {
      SDL_Init: () => 1n,
      SDL_InitSubSystem: () => 1n,
      SDL_Quit: () => { this.quitRequested = true; return 0n },
      SDL_SetAppMetadata: () => 1n,
      SDL_SetHint: (namePtr, valPtr) => {
        if (Number(namePtr) && Number(valPtr)) {
          this.hints.set(rt.readCString(Number(namePtr)), rt.readCString(Number(valPtr)))
        }
        return 1n
      },
      SDL_GetPlatform: () => BigInt(this.cachedCString('Android')),
      SDL_GetError: () => {
        if (!this.errorBufPtr) this.errorBufPtr = rt.malloc(512)
        rt.writeCString(this.errorBufPtr, this.lastError, 512)
        return BigInt(this.errorBufPtr)
      },
      SDL_Log: (fmtPtr, a1, a2, a3, a4, a5, a6, a7, fargs, stackArgs) => {
        const msg = rt.formatPrintf(Number(fmtPtr), [a1, a2, a3, a4, a5, a6, a7], fargs, stackArgs)
        this.onLog(msg)
        return 0n
      },
      SDL_GetNumLogicalCPUCores: () => 1n,
      SDL_GetSystemRAM: () => 2048n,
      SDL_GetSystemTheme: () => 2n, // SDL_SYSTEM_THEME_DARK
      SDL_GetPowerInfo: (secsPtr, pctPtr) => {
        if (Number(secsPtr)) rt.writeI32(Number(secsPtr), -1)
        if (Number(pctPtr)) rt.writeI32(Number(pctPtr), 100)
        return 4n // SDL_POWERSTATE_CHARGED
      },

      // Time
      SDL_GetTicks: () => this.nowMs(),
      SDL_GetTicksNS: () => this.nowNs(),
      SDL_DelayPrecise: (ns) => {
        // Yield cooperatively so other fibers can run; never block for long in headless/frame loop.
        rt.yieldCurrentFiber()
        return 0n
      },

      // Display & Window
      SDL_GetDisplays: (countPtr) => {
        if (Number(countPtr)) rt.writeI32(Number(countPtr), 1)
        const arr = rt.malloc(8)
        rt.writeU32(arr, 1)
        rt.writeU32(arr + 4, 0)
        return BigInt(arr)
      },
      SDL_GetDisplayForWindow: () => 1n,
      SDL_GetDisplayName: () => BigInt(this.cachedCString('Web Sim Display')),
      SDL_GetCurrentDisplayMode: () => { this.updateDisplayModeStruct(); return BigInt(this.displayModePtr) },
      SDL_GetDesktopDisplayMode: () => { this.updateDisplayModeStruct(); return BigInt(this.displayModePtr) },
      SDL_GetFullscreenDisplayModes: (_disp, countPtr) => {
        this.updateDisplayModeStruct()
        if (Number(countPtr)) rt.writeI32(Number(countPtr), 1)
        const arr = rt.malloc(16)
        rt.writeU64(arr, BigInt(this.displayModePtr))
        rt.writeU64(arr + 8, 0n)
        return BigInt(arr)
      },
      SDL_CreateWindow: (_titlePtr, _w, _h, _flags) => {
        this.gles.resize(this.width, this.height)
        return this.windowHandle
      },
      SDL_DestroyWindow: () => 0n,
      SDL_GetWindowFlags: () => 0x0000000000000002n | 0x0000000000000200n | 0x0000000000002000n, // OPENGL | INPUT_FOCUS | HIGH_PIXEL_DENSITY
      SDL_GetWindowSize: (_win, wPtr, hPtr) => {
        if (Number(wPtr)) rt.writeI32(Number(wPtr), Math.round(this.width / this.pixelDensity))
        if (Number(hPtr)) rt.writeI32(Number(hPtr), Math.round(this.height / this.pixelDensity))
        return 1n
      },
      SDL_GetWindowSizeInPixels: (_win, wPtr, hPtr) => {
        if (Number(wPtr)) rt.writeI32(Number(wPtr), this.width)
        if (Number(hPtr)) rt.writeI32(Number(hPtr), this.height)
        return 1n
      },
      SDL_GetWindowPixelDensity: () => rt.returnF32(this.pixelDensity),
      SDL_GetWindowDisplayScale: () => rt.returnF32(this.pixelDensity),
      SDL_GetWindowSafeArea: (_win, rectPtr) => {
        const p = Number(rectPtr)
        if (p) {
          rt.writeI32(p + 0, 0)
          rt.writeI32(p + 4, 0)
          rt.writeI32(p + 8, Math.round(this.width / this.pixelDensity))
          rt.writeI32(p + 12, Math.round(this.height / this.pixelDensity))
        }
        return 1n
      },
      SDL_GetWindowFullscreenMode: () => { this.updateDisplayModeStruct(); return BigInt(this.displayModePtr) },
      SDL_GetWindowProperties: () => BigInt(this.windowPropsId),

      // OpenGL ES 3.0 Context
      SDL_GL_SetAttribute: (attr, val) => {
        this.glAttributes.set(Number(attr) >>> 0, Number(BigInt.asIntN(32, val)))
        return 1n
      },
      SDL_GL_CreateContext: () => this.glContextHandle,
      SDL_GL_GetCurrentContext: () => this.glContextHandle,
      SDL_GL_GetCurrentWindow: () => this.windowHandle,
      SDL_GL_MakeCurrent: () => 1n,
      SDL_GL_SetSwapInterval: (iv) => { this.swapInterval = Number(BigInt.asIntN(32, iv)); return 1n },
      SDL_GL_GetSwapInterval: (outPtr) => {
        if (Number(outPtr)) rt.writeI32(Number(outPtr), this.swapInterval)
        return 1n
      },
      SDL_GL_ExtensionSupported: (extPtr) => {
        const name = rt.readCString(Number(extPtr))
        // Keep core WebGL2 path cleanly active; only advertise color_buffer_float if WebGL2 supports it.
        if (this.gles.gl) {
          if (name === 'GL_EXT_color_buffer_float' && this.gles.gl.getExtension('EXT_color_buffer_float')) return 1n
          if (name === 'GL_EXT_color_buffer_half_float' && this.gles.gl.getExtension('EXT_color_buffer_half_float')) return 1n
        }
        return 0n
      },
      SDL_GL_GetProcAddress: (namePtr) => {
        const name = rt.readCString(Number(namePtr))
        if (rt.hasHandler(name)) return rt.symbolAddress(name)
        return 0n
      },
      SDL_GL_SwapWindow: () => {
        this.frameCount++
        this.gles.stats.swaps++
        this.onSwap(this.frameCount, this.gles.stats)
        this.yieldForSwap = true
        return 1n
      },

      // Events & Input
      SDL_PollEvent: (evPtr) => {
        if (!this.events.length) return 0n
        const ev = this.events.shift()
        if (Number(evPtr)) this.writeEventToGuest(evPtr, ev)
        return 1n
      },
      SDL_PushEvent: (evPtr) => {
        const p = Number(evPtr)
        if (!p) return 0n
        const type = rt.readU32(p)
        this.events.push({ type, timestamp: this.nowNs() })
        return 1n
      },
      SDL_FlushEvents: (minT, maxT) => {
        const lo = Number(minT) >>> 0, hi = Number(maxT) >>> 0
        this.events = this.events.filter(e => e.type < lo || e.type > hi)
        return 0n
      },
      SDL_AddEventWatch: (cb, userdata) => {
        this.eventWatches.push({ cb, userdata })
        return 1n
      },
      SDL_GetKeyboardState: (numPtr) => {
        if (!this.keyStatePtr) {
          this.keyStatePtr = rt.malloc(512)
          rt.writeBytes(this.keyStatePtr, this.keyState)
        }
        if (Number(numPtr)) rt.writeI32(Number(numPtr), 512)
        return BigInt(this.keyStatePtr)
      },
      SDL_ResetKeyboard: () => {
        this.keyState.fill(0)
        if (this.keyStatePtr) rt.zeroGuest(this.keyStatePtr, 512)
        return 0n
      },
      SDL_GetMouseState: (xPtr, yPtr) => {
        if (Number(xPtr)) rt.writeF32(Number(xPtr), this.mouseX)
        if (Number(yPtr)) rt.writeF32(Number(yPtr), this.mouseY)
        return BigInt(this.mouseButtons >>> 0)
      },
      SDL_GetRelativeMouseState: (xPtr, yPtr) => {
        if (Number(xPtr)) rt.writeF32(Number(xPtr), this.relMouseX)
        if (Number(yPtr)) rt.writeF32(Number(yPtr), this.relMouseY)
        this.relMouseX = 0
        this.relMouseY = 0
        return BigInt(this.mouseButtons >>> 0)
      },
      SDL_SetWindowRelativeMouseMode: (_win, enabled) => { this.relativeMouseMode = !!enabled; return 1n },
      SDL_ShowCursor: () => 1n,
      SDL_HideCursor: () => 1n,
      SDL_GetTouchDeviceType: () => 1n, // SDL_TOUCH_DEVICE_DIRECT
      SDL_HasScreenKeyboardSupport: () => 1n,
      SDL_StartTextInput: () => { this.textInputActive = true; return 1n },
      SDL_StopTextInput: () => { this.textInputActive = false; return 1n },
      SDL_TextInputActive: () => BigInt(this.textInputActive ? 1 : 0),
      SDL_SetTextInputArea: () => 1n,
      SDL_HasClipboardText: () => BigInt(this.clipboardText.length ? 1 : 0),
      SDL_GetClipboardText: () => BigInt(rt.allocCString(this.clipboardText)),
      SDL_SetClipboardText: (p) => { this.clipboardText = Number(p) ? rt.readCString(Number(p)) : ''; return 1n },

      // Gamepad / Joystick / Haptics (no physical gamepad by default; virtual joystick supported)
      SDL_GetGamepads: (countPtr) => { if (Number(countPtr)) rt.writeI32(Number(countPtr), 0); return BigInt(rt.calloc(1, 8)) },
      SDL_OpenGamepad: () => 0n,
      SDL_CloseGamepad: () => 0n,
      SDL_GetGamepadName: () => BigInt(this.cachedCString('Virtual Gamepad')),
      SDL_GetGamepadType: () => 1n,
      SDL_GetGamepadAxis: () => 0n,
      SDL_GetGamepadButton: () => 0n,
      SDL_GamepadHasAxis: () => 0n,
      SDL_GetGamepadPowerInfo: () => 0n,
      SDL_RumbleGamepad: () => 1n,
      SDL_UpdateJoysticks: () => 0n,
      SDL_AttachVirtualJoystick: () => 1n,
      SDL_DetachVirtualJoystick: () => 1n,
      SDL_OpenJoystick: () => 0x3001n,
      SDL_CloseJoystick: () => 0n,
      SDL_IsJoystickVirtual: () => 1n,
      SDL_SetJoystickVirtualAxis: () => 1n,
      SDL_SetJoystickVirtualButton: () => 1n,
      SDL_GetHaptics: (countPtr) => { if (Number(countPtr)) rt.writeI32(Number(countPtr), 0); return BigInt(rt.calloc(1, 8)) },
      SDL_OpenHaptic: () => 0n,
      SDL_InitHapticRumble: () => 0n,
      SDL_PlayHapticRumble: () => 0n,

      // Audio Streams
      SDL_GetAudioPlaybackDevices: (countPtr) => {
        if (Number(countPtr)) rt.writeI32(Number(countPtr), 1)
        const arr = rt.malloc(8)
        rt.writeU32(arr, 1)
        rt.writeU32(arr + 4, 0)
        return BigInt(arr)
      },
      SDL_GetAudioDeviceName: () => BigInt(this.cachedCString('Web Audio Output')),
      SDL_OpenAudioDeviceStream: (_devId, specPtr, _cb, _userdata) => {
        const p = Number(specPtr)
        const format = p ? rt.readI32(p) : SDL_AUDIO_F32
        const channels = p ? (rt.readI32(p + 4) || 2) : 2
        const freq = p ? (rt.readI32(p + 8) || 48000) : 48000
        const id = this.nextAudioId++
        this.audioStreams.set(id, { id, format, channels, freq, paused: true, queuedBytes: 0, lastPushMs: Date.now() })
        return BigInt(0x4000 + id)
      },
      SDL_DestroyAudioStream: (handle) => {
        this.audioStreams.delete(Number(handle) - 0x4000)
        return 0n
      },
      SDL_ResumeAudioStreamDevice: (handle) => {
        const s = this.audioStreams.get(Number(handle) - 0x4000)
        if (s) s.paused = false
        return 1n
      },
      SDL_PauseAudioStreamDevice: (handle) => {
        const s = this.audioStreams.get(Number(handle) - 0x4000)
        if (s) s.paused = true
        return 1n
      },
      SDL_PutAudioStreamData: (handle, bufPtr, len) => {
        const s = this.audioStreams.get(Number(handle) - 0x4000)
        const n = Number(BigInt.asIntN(32, len))
        if (!s || n <= 0 || !Number(bufPtr)) return 1n
        const raw = rt.readBytes(Number(bufPtr), n)
        if (!s.paused) {
          this.onAudio({ format: s.format, channels: s.channels, freq: s.freq, bytes: raw.slice() })
        }
        return 1n
      },
      SDL_GetAudioStreamQueued: () => 0n,

      // Android & File I/O
      SDL_GetAndroidInternalStoragePath: () => BigInt(this.cachedCString(this.fs.internalStoragePath)),
      SDL_GetAndroidActivity: () => this.activityPtr,
      SDL_GetAndroidJNIEnv: () => BigInt(this.ensureJniEnv()),
      SDL_LoadFile: (filePtr, datasizePtr) => {
        const path = rt.readCString(Number(filePtr))
        const data = this.fs.loadFile(path)
        if (!data) {
          this.lastError = `Couldn't open ${path}`
          if (Number(datasizePtr)) rt.writeU64(Number(datasizePtr), 0n)
          return 0n
        }
        const buf = rt.malloc(data.length + 1)
        rt.writeBytes(buf, data)
        rt.writeU8(buf + data.length, 0)
        if (Number(datasizePtr)) rt.writeU64(Number(datasizePtr), BigInt(data.length))
        return BigInt(buf)
      },
      SDL_SaveFile: (filePtr, dataPtr, datasize) => {
        const path = rt.readCString(Number(filePtr))
        const sz = Number(datasize)
        const data = sz > 0 && Number(dataPtr) ? rt.readBytes(Number(dataPtr), sz) : new Uint8Array(0)
        this.fs.saveFile(path, data)
        return 1n
      },

      // Properties
      SDL_CreateProperties: () => {
        const id = this.nextPropId++
        this.properties.set(id, new Map())
        return BigInt(id)
      },
      SDL_DestroyProperties: (id) => { this.properties.delete(Number(id) >>> 0); return 0n },
      SDL_SetPointerProperty: (id, namePtr, val) => {
        const m = this.properties.get(Number(id) >>> 0)
        if (m) m.set(rt.readCString(Number(namePtr)), val)
        return 1n
      },
      SDL_GetPointerProperty: (id, namePtr, defVal) => {
        const m = this.properties.get(Number(id) >>> 0)
        const name = rt.readCString(Number(namePtr))
        if (m && m.has(name)) return BigInt(m.get(name))
        return defVal
      },
      SDL_SetStringProperty: (id, namePtr, valPtr) => {
        const m = this.properties.get(Number(id) >>> 0)
        if (m) m.set(rt.readCString(Number(namePtr)), Number(valPtr) ? rt.readCString(Number(valPtr)) : '')
        return 1n
      },
      SDL_SetNumberProperty: (id, namePtr, val) => {
        const m = this.properties.get(Number(id) >>> 0)
        if (m) m.set(rt.readCString(Number(namePtr)), val)
        return 1n
      },

      // Memory, Strings, Environment
      SDL_malloc: (sz) => BigInt(rt.malloc(Number(sz))),
      SDL_free: (p) => { rt.free(Number(p)); return 0n },
      SDL_strdup: (p) => BigInt(rt.allocCString(Number(p) ? rt.readCString(Number(p)) : '')),
      SDL_strndup: (p, maxlen) => {
        const s = Number(p) ? rt.readCString(Number(p), Number(maxlen)) : ''
        return BigInt(rt.allocCString(s))
      },
      SDL_strlcpy: (dst, src, maxlen) => {
        const s = Number(src) ? rt.readCString(Number(src)) : ''
        const max = Number(maxlen)
        if (max > 0 && Number(dst)) rt.writeCString(Number(dst), s, max)
        return BigInt(s.length)
      },
      SDL_atoi: (p) => BigInt.asUintN(64, BigInt(parseInt(Number(p) ? rt.readCString(Number(p)) : '0', 10) || 0)),
      SDL_getenv: (p) => rt.libcGetenv(Number(p)),
      SDL_snprintf: (dst, maxlen, fmtPtr, a3, a4, a5, a6, a7, fargs, stackArgs) => {
        const text = rt.formatPrintf(Number(fmtPtr), [a3, a4, a5, a6, a7], fargs, stackArgs)
        const max = Number(maxlen)
        if (max > 0 && Number(dst)) rt.writeCString(Number(dst), text, max)
        return BigInt(text.length)
      },
      SDL_vsnprintf: (dst, maxlen, fmtPtr, vaListPtr) => {
        const text = rt.formatVPrintf(Number(fmtPtr), Number(vaListPtr))
        const max = Number(maxlen)
        if (max > 0 && Number(dst)) rt.writeCString(Number(dst), text, max)
        return BigInt(text.length)
      },

      // Synchronization & Cooperative Threads
      SDL_CreateMutex: () => BigInt(rt.createMutex()),
      SDL_LockMutex: (m) => { rt.lockMutex(Number(m)); return 0n },
      SDL_UnlockMutex: (m) => { rt.unlockMutex(Number(m)); return 0n },
      SDL_CreateCondition: () => BigInt(rt.createCond()),
      SDL_WaitCondition: (c, m) => { rt.waitCond(Number(c), Number(m)); return 0n },
      SDL_BroadcastCondition: (c) => { rt.broadcastCond(Number(c)); return 0n },
      SDL_LockSpinlock: (p) => { if (Number(p)) rt.writeU32(Number(p), 1); return 0n },
      SDL_UnlockSpinlock: (p) => { if (Number(p)) rt.writeU32(Number(p), 0); return 0n },
      SDL_CreateThreadWithPropertiesRuntime: (propsId) => {
        const m = this.properties.get(Number(propsId) >>> 0)
        const fn = m?.get('SDL.thread.create.entry_function') ?? 0n
        const userdata = m?.get('SDL.thread.create.userdata') ?? 0n
        const stackSize = Number(m?.get('SDL.thread.create.stacksize') ?? 0n) || 512 * 1024
        if (!fn) return 0n
        const tid = rt.spawnFiber(BigInt(fn), BigInt(userdata), stackSize)
        return BigInt(tid)
      },
      __web_sim_jni_stub: () => 0n,
    }

    for (const [name, fn] of Object.entries(fns)) table.set(name, fn)
  }
}
