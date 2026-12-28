// OpenGL ES 3.0 -> WebGL2 bridge for Android ARM64 native apps.
// Supports both live WebGL2RenderingContext (browser/OffscreenCanvas) and
// a recording headless mock backend (for Node.js automated tests).

const GL_FALSE = 0
const GL_TRUE = 1
const GL_NO_ERROR = 0
const GL_VENDOR = 0x1F00
const GL_RENDERER = 0x1F01
const GL_VERSION = 0x1F02
const GL_SHADING_LANGUAGE_VERSION = 0x8B8C
const GL_EXTENSIONS = 0x1F03
const GL_NUM_EXTENSIONS = 0x821D
const GL_MAX_TEXTURE_SIZE = 0x0D33
const GL_MAX_3D_TEXTURE_SIZE = 0x8073
const GL_MAX_ARRAY_TEXTURE_LAYERS = 0x88FF
const GL_MAX_VERTEX_ATTRIBS = 0x8869
const GL_MAX_TEXTURE_IMAGE_UNITS = 0x8872
const GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS = 0x8B4D
const GL_MAX_COLOR_ATTACHMENTS = 0x8CDF
const GL_MAX_DRAW_BUFFERS = 0x8824
const GL_MAX_UNIFORM_BUFFER_BINDINGS = 0x8A2F
const GL_MAX_UNIFORM_BLOCK_SIZE = 0x8A30
const GL_UNIFORM_BUFFER_OFFSET_ALIGNMENT = 0x8A34
const GL_MAX_SAMPLES = 0x8D57
const GL_MAJOR_VERSION = 0x821B
const GL_MINOR_VERSION = 0x821C
const GL_VIEWPORT = 0x0BA2
const GL_SCISSOR_BOX = 0x0C10
const GL_FRAMEBUFFER_COMPLETE = 0x8CD5
const GL_ALREADY_SIGNALED = 0x911A
const GL_CONDITION_SATISFIED = 0x911C
const GL_MAP_WRITE_BIT = 0x0002
const GL_MAP_INVALIDATE_RANGE_BIT = 0x0004
const GL_MAP_INVALIDATE_BUFFER_BIT = 0x0008
const GL_UNPACK_ROW_LENGTH = 0x0CF2
const GL_UNPACK_SKIP_ROWS = 0x0CF3
const GL_UNPACK_SKIP_PIXELS = 0x0CF4
const GL_UNPACK_ALIGNMENT = 0x0CF5
const GL_PACK_ALIGNMENT = 0x0D05

const GL_BYTE = 0x1400
const GL_UNSIGNED_BYTE = 0x1401
const GL_SHORT = 0x1402
const GL_UNSIGNED_SHORT = 0x1403
const GL_INT = 0x1404
const GL_UNSIGNED_INT = 0x1405
const GL_FLOAT = 0x1406
const GL_HALF_FLOAT = 0x140B
const GL_UNSIGNED_SHORT_5_6_5 = 0x8363
const GL_UNSIGNED_SHORT_4_4_4_4 = 0x8033
const GL_UNSIGNED_SHORT_5_5_5_1 = 0x8034
const GL_UNSIGNED_INT_2_10_10_10_REV = 0x8368
const GL_UNSIGNED_INT_10F_11F_11F_REV = 0x8C3B
const GL_UNSIGNED_INT_24_8 = 0x84FA
const GL_FLOAT_32_UNSIGNED_INT_24_8_REV = 0x8DAD

const GL_RED = 0x1903
const GL_RED_INTEGER = 0x8D94
const GL_RG = 0x8227
const GL_RG_INTEGER = 0x8228
const GL_RGB = 0x1907
const GL_RGB_INTEGER = 0x8D98
const GL_RGBA = 0x1908
const GL_RGBA_INTEGER = 0x8D99
const GL_DEPTH_COMPONENT = 0x1902
const GL_DEPTH_STENCIL = 0x84F9
const GL_LUMINANCE = 0x1909
const GL_ALPHA = 0x1906
const GL_LUMINANCE_ALPHA = 0x190A

const GL_ARRAY_BUFFER = 0x8892
const GL_ELEMENT_ARRAY_BUFFER = 0x8893
const GL_PIXEL_UNPACK_BUFFER = 0x88EC
const GL_PIXEL_PACK_BUFFER = 0x88EB

function pixelComponents(format) {
  switch (format) {
    case GL_RED: case GL_RED_INTEGER: case GL_DEPTH_COMPONENT: case GL_ALPHA: case GL_LUMINANCE: return 1
    case GL_RG: case GL_RG_INTEGER: case GL_LUMINANCE_ALPHA: return 2
    case GL_RGB: case GL_RGB_INTEGER: return 3
    case GL_RGBA: case GL_RGBA_INTEGER: return 4
    case GL_DEPTH_STENCIL: return 1
    default: return 4
  }
}

function typedViewForGL(type, bytes) {
  const buf = bytes.buffer, off = bytes.byteOffset, len = bytes.byteLength
  switch (type) {
    case GL_BYTE: return new Int8Array(buf, off, len)
    case GL_UNSIGNED_BYTE: return bytes
    case GL_SHORT: return new Int16Array(buf, off, len >> 1)
    case GL_UNSIGNED_SHORT:
    case GL_HALF_FLOAT:
    case GL_UNSIGNED_SHORT_5_6_5:
    case GL_UNSIGNED_SHORT_4_4_4_4:
    case GL_UNSIGNED_SHORT_5_5_5_1: return new Uint16Array(buf, off, len >> 1)
    case GL_INT: return new Int32Array(buf, off, len >> 2)
    case GL_UNSIGNED_INT:
    case GL_UNSIGNED_INT_2_10_10_10_REV:
    case GL_UNSIGNED_INT_10F_11F_11F_REV:
    case GL_UNSIGNED_INT_24_8: return new Uint32Array(buf, off, len >> 2)
    case GL_FLOAT: return new Float32Array(buf, off, len >> 2)
    default: return bytes
  }
}

function elementBytes(type) {
  switch (type) {
    case GL_BYTE: case GL_UNSIGNED_BYTE: return 1
    case GL_SHORT: case GL_UNSIGNED_SHORT: case GL_HALF_FLOAT:
    case GL_UNSIGNED_SHORT_5_6_5: case GL_UNSIGNED_SHORT_4_4_4_4: case GL_UNSIGNED_SHORT_5_5_5_1: return 2
    case GL_INT: case GL_UNSIGNED_INT: case GL_FLOAT:
    case GL_UNSIGNED_INT_2_10_10_10_REV: case GL_UNSIGNED_INT_10F_11F_11F_REV: case GL_UNSIGNED_INT_24_8: return 4
    case GL_FLOAT_32_UNSIGNED_INT_24_8_REV: return 8
    default: return 1
  }
}

function isPackedType(type) {
  return type === GL_UNSIGNED_SHORT_5_6_5 || type === GL_UNSIGNED_SHORT_4_4_4_4 ||
    type === GL_UNSIGNED_SHORT_5_5_5_1 || type === GL_UNSIGNED_INT_2_10_10_10_REV ||
    type === GL_UNSIGNED_INT_10F_11F_11F_REV || type === GL_UNSIGNED_INT_24_8
}

function textureByteSize(width, height, depth, format, type, unpackRowLength, unpackAlignment) {
  const bpp = isPackedType(type) ? elementBytes(type) : pixelComponents(format) * elementBytes(type)
  const rowPixels = unpackRowLength > 0 ? unpackRowLength : width
  const rowBytes = Math.ceil((rowPixels * bpp) / unpackAlignment) * unpackAlignment
  return rowBytes * Math.max(1, height) * Math.max(1, depth)
}

export class Gles3Bridge {
  constructor(rt, gl = null, { width = 1280, height = 720 } = {}) {
    this.rt = rt
    this.gl = gl
    this.width = width
    this.height = height
    this.stats = {
      shadersCompiled: 0,
      programsLinked: 0,
      texturesUploaded: 0,
      buffersUploaded: 0,
      drawCalls: 0,
      clears: 0,
      swaps: 0,
      shaderErrors: [],
      programErrors: [],
      lastCalls: [],
    }

    this.nextId = 1
    this.shaders = new Map()
    this.programs = new Map()
    this.buffers = new Map()
    this.textures = new Map()
    this.vaos = new Map()
    this.fbos = new Map()
    this.samplers = new Map()
    this.queries = new Map()
    this.syncs = new Map()
    // programId -> Map<locId, WebGLUniformLocation>
    this.uniformLocs = new Map()
    this.nextUniformLoc = 1
    this.currentProgram = 0
    this.boundBuffers = new Map()
    this.mappedBuffers = new Map()
    this.unpackRowLength = 0
    this.unpackAlignment = 4
    this.packAlignment = 4
    this.viewport = [0, 0, width, height]
    this.scissor = [0, 0, width, height]
    this.enabledCaps = new Set()
    this.stringCache = new Map()
    // Headless mock shader/program metadata
    this.mockShaders = new Map()
    this.mockPrograms = new Map()
  }

  resize(width, height) {
    this.width = width
    this.height = height
    if (this.gl?.canvas) {
      if (this.gl.canvas.width !== width) this.gl.canvas.width = width
      if (this.gl.canvas.height !== height) this.gl.canvas.height = height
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

  allocHandle(map, obj) {
    const id = this.nextId++
    map.set(id, obj)
    return id
  }

  // Install all OpenGL ES 3.0 host functions into a symbol table map.
  register(table) {
    const rt = this.rt
    const self = this
    const g = () => this.gl

    const genIds = (map, createFn) => (n, ptr) => {
      const count = Number(n) >>> 0
      const p = Number(ptr)
      for (let i = 0; i < count; i++) {
        const obj = g() ? createFn(g()) : { mock: true }
        const id = this.allocHandle(map, obj)
        rt.writeU32(p + i * 4, id)
      }
      return 0n
    }

    const delIds = (map, deleteFn) => (n, ptr) => {
      const count = Number(n) >>> 0
      const p = Number(ptr)
      for (let i = 0; i < count; i++) {
        const id = rt.readU32(p + i * 4)
        const obj = map.get(id)
        if (obj) {
          if (g() && deleteFn) deleteFn(g(), obj)
          map.delete(id)
        }
      }
      return 0n
    }

    const fns = {
      glGetError: () => BigInt(g() ? g().getError() : GL_NO_ERROR),
      glGetString: (name) => {
        const k = Number(name) >>> 0
        if (k === GL_VENDOR) return BigInt(this.cachedCString(g() ? (g().getParameter(GL_VENDOR) || 'Web Sim') : 'Web Sim'))
        if (k === GL_RENDERER) return BigInt(this.cachedCString(g() ? (g().getParameter(GL_RENDERER) || 'WebGL 2.0 (OpenGL ES 3.0)') : 'Web Sim Headless GLES 3.0'))
        if (k === GL_VERSION) return BigInt(this.cachedCString('OpenGL ES 3.0 Web Sim WebGL2'))
        if (k === GL_SHADING_LANGUAGE_VERSION) return BigInt(this.cachedCString('OpenGL ES GLSL ES 3.00'))
        if (k === GL_EXTENSIONS) return BigInt(this.cachedCString(''))
        return BigInt(this.cachedCString(''))
      },
      glGetStringi: (name, index) => {
        if ((Number(name) >>> 0) === GL_EXTENSIONS && g()) {
          const exts = g().getSupportedExtensions() || []
          const idx = Number(index) >>> 0
          if (idx < exts.length) return BigInt(this.cachedCString(exts[idx]))
        }
        return 0n
      },
      glGetIntegerv: (pname, outPtr) => {
        const k = Number(pname) >>> 0
        const p = Number(outPtr)
        if (!p) return 0n
        if (k === GL_MAJOR_VERSION) { rt.writeI32(p, 3); return 0n }
        if (k === GL_MINOR_VERSION) { rt.writeI32(p, 0); return 0n }
        if (k === GL_NUM_EXTENSIONS) { rt.writeI32(p, g() ? (g().getSupportedExtensions()?.length ?? 0) : 0); return 0n }
        if (k === GL_VIEWPORT) {
          for (let i = 0; i < 4; i++) rt.writeI32(p + i * 4, this.viewport[i])
          return 0n
        }
        if (k === GL_SCISSOR_BOX) {
          for (let i = 0; i < 4; i++) rt.writeI32(p + i * 4, this.scissor[i])
          return 0n
        }
        if (g()) {
          const v = g().getParameter(k)
          if (typeof v === 'number') rt.writeI32(p, v | 0)
          else if (typeof v === 'boolean') rt.writeI32(p, v ? 1 : 0)
          else if (v && typeof v.length === 'number') {
            for (let i = 0; i < v.length; i++) rt.writeI32(p + i * 4, v[i] | 0)
          } else rt.writeI32(p, 0)
          return 0n
        }
        const defaults = {
          [GL_MAX_TEXTURE_SIZE]: 4096,
          [GL_MAX_3D_TEXTURE_SIZE]: 512,
          [GL_MAX_ARRAY_TEXTURE_LAYERS]: 256,
          [GL_MAX_VERTEX_ATTRIBS]: 16,
          [GL_MAX_TEXTURE_IMAGE_UNITS]: 16,
          [0x8B4C]: 16, // GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS
          [GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS]: 32,
          [GL_MAX_COLOR_ATTACHMENTS]: 4,
          [GL_MAX_DRAW_BUFFERS]: 4,
          [GL_MAX_UNIFORM_BUFFER_BINDINGS]: 24,
          [GL_MAX_UNIFORM_BLOCK_SIZE]: 65536,
          [GL_UNIFORM_BUFFER_OFFSET_ALIGNMENT]: 256,
          [GL_MAX_SAMPLES]: 4,
        }
        rt.writeI32(p, defaults[k] ?? 0)
        return 0n
      },
      glGetFloatv: (pname, outPtr) => {
        const k = Number(pname) >>> 0
        const p = Number(outPtr)
        if (!p) return 0n
        if (g()) {
          const v = g().getParameter(k)
          if (typeof v === 'number') rt.writeF32(p, v)
          else if (v && typeof v.length === 'number') {
            for (let i = 0; i < v.length; i++) rt.writeF32(p + i * 4, v[i])
          } else rt.writeF32(p, 0)
        } else {
          rt.writeF32(p, 0)
        }
        return 0n
      },
      glGetBooleanv: (pname, outPtr) => {
        const k = Number(pname) >>> 0
        const p = Number(outPtr)
        if (!p) return 0n
        const v = g() ? g().getParameter(k) : false
        if (v && typeof v.length === 'number') {
          for (let i = 0; i < v.length; i++) rt.writeU8(p + i, v[i] ? 1 : 0)
        } else {
          rt.writeU8(p, v ? 1 : 0)
        }
        return 0n
      },
      glEnable: (cap) => {
        const c = Number(cap) >>> 0
        this.enabledCaps.add(c)
        if (g()) g().enable(c)
        return 0n
      },
      glDisable: (cap) => {
        const c = Number(cap) >>> 0
        this.enabledCaps.delete(c)
        if (g()) g().disable(c)
        return 0n
      },
      glIsEnabled: (cap) => {
        const c = Number(cap) >>> 0
        return BigInt((g() ? g().isEnabled(c) : this.enabledCaps.has(c)) ? GL_TRUE : GL_FALSE)
      },
      glViewport: (x, y, w, h) => {
        const xi = Number(BigInt.asIntN(32, x)), yi = Number(BigInt.asIntN(32, y))
        const wi = Number(BigInt.asIntN(32, w)), hi = Number(BigInt.asIntN(32, h))
        this.viewport = [xi, yi, wi, hi]
        if (g()) g().viewport(xi, yi, wi, hi)
        return 0n
      },
      glScissor: (x, y, w, h) => {
        const xi = Number(BigInt.asIntN(32, x)), yi = Number(BigInt.asIntN(32, y))
        const wi = Number(BigInt.asIntN(32, w)), hi = Number(BigInt.asIntN(32, h))
        this.scissor = [xi, yi, wi, hi]
        if (g()) g().scissor(xi, yi, wi, hi)
        return 0n
      },
      glClearColor: (_a0, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        if (g()) g().clearColor(fargs[0], fargs[1], fargs[2], fargs[3])
        return 0n
      },
      glClear: (mask) => {
        this.stats.clears++
        if (g()) g().clear(Number(mask) >>> 0)
        return 0n
      },
      glColorMask: (r, gg, b, a) => { if (g()) g().colorMask(!!r, !!gg, !!b, !!a); return 0n },
      glDepthMask: (flag) => { if (g()) g().depthMask(!!flag); return 0n },
      glDepthFunc: (func) => { if (g()) g().depthFunc(Number(func) >>> 0); return 0n },
      glBlendFunc: (s, d) => { if (g()) g().blendFunc(Number(s) >>> 0, Number(d) >>> 0); return 0n },
      glBlendFuncSeparate: (sr, dr, sa, da) => {
        if (g()) g().blendFuncSeparate(Number(sr) >>> 0, Number(dr) >>> 0, Number(sa) >>> 0, Number(da) >>> 0)
        return 0n
      },
      glBlendColor: (_a0, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        if (g()) g().blendColor(fargs[0], fargs[1], fargs[2], fargs[3])
        return 0n
      },
      glPolygonOffset: (_a0, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        if (g()) g().polygonOffset(fargs[0], fargs[1])
        return 0n
      },
      glPixelStorei: (pname, param) => {
        const k = Number(pname) >>> 0
        const v = Number(BigInt.asIntN(32, param))
        if (k === GL_UNPACK_ROW_LENGTH) this.unpackRowLength = v
        else if (k === GL_UNPACK_ALIGNMENT) this.unpackAlignment = v || 4
        else if (k === GL_PACK_ALIGNMENT) this.packAlignment = v || 4
        if (g()) g().pixelStorei(k, v)
        return 0n
      },
      glFlush: () => { if (g()) g().flush(); return 0n },
      glFinish: () => { if (g()) g().finish(); return 0n },

      // Shaders & Programs
      glCreateShader: (type) => {
        const t = Number(type) >>> 0
        const obj = g() ? g().createShader(t) : { type: t, src: '' }
        const id = this.allocHandle(this.shaders, obj)
        this.mockShaders.set(id, { type: t, src: '', compiled: false, log: '' })
        return BigInt(id)
      },
      glShaderSource: (shaderId, count, stringsPtr, lengthsPtr) => {
        const id = Number(shaderId) >>> 0
        const n = Number(BigInt.asIntN(32, count))
        const sp = Number(stringsPtr)
        const lp = Number(lengthsPtr)
        let full = ''
        for (let i = 0; i < n; i++) {
          const strPtr = Number(rt.readU64(sp + i * 8))
          const len = lp ? rt.readI32(lp + i * 4) : -1
          full += len >= 0 ? rt.readUtf8(strPtr, len) : rt.readCString(strPtr)
        }
        const meta = this.mockShaders.get(id)
        if (meta) meta.src = full
        const obj = this.shaders.get(id)
        if (g() && obj) g().shaderSource(obj, full)
        return 0n
      },
      glCompileShader: (shaderId) => {
        const id = Number(shaderId) >>> 0
        const obj = this.shaders.get(id)
        const meta = this.mockShaders.get(id)
        this.stats.shadersCompiled++
        if (g() && obj) {
          g().compileShader(obj)
          const ok = g().getShaderParameter(obj, g().COMPILE_STATUS)
          if (meta) {
            meta.compiled = !!ok
            meta.log = ok ? '' : (g().getShaderInfoLog(obj) || '')
          }
          if (!ok) this.stats.shaderErrors.push({ id, log: meta?.log, head: meta?.src?.slice(0, 200) })
        } else if (meta) {
          // Headless mock: honor `#error` directives just like a real GLSL compiler!
          const hasErr = /^\s*#error\b/m.test(meta.src)
          meta.compiled = !hasErr
          meta.log = hasErr ? 'mock: #error directive' : ''
        }
        return 0n
      },
      glGetShaderiv: (shaderId, pname, outPtr) => {
        const id = Number(shaderId) >>> 0
        const k = Number(pname) >>> 0
        const p = Number(outPtr)
        const obj = this.shaders.get(id)
        const meta = this.mockShaders.get(id)
        if (k === 0x8B81 /* GL_COMPILE_STATUS */) {
          const ok = g() && obj ? g().getShaderParameter(obj, g().COMPILE_STATUS) : (meta?.compiled ?? true)
          rt.writeI32(p, ok ? 1 : 0)
        } else if (k === 0x8B84 /* GL_INFO_LOG_LENGTH */) {
          const log = g() && obj ? (g().getShaderInfoLog(obj) || '') : (meta?.log || '')
          rt.writeI32(p, log.length ? log.length + 1 : 0)
        } else {
          rt.writeI32(p, g() && obj ? Number(g().getShaderParameter(obj, k)) : 0)
        }
        return 0n
      },
      glGetShaderInfoLog: (shaderId, maxLen, lenPtr, bufPtr) => {
        const id = Number(shaderId) >>> 0
        const obj = this.shaders.get(id)
        const meta = this.mockShaders.get(id)
        const log = g() && obj ? (g().getShaderInfoLog(obj) || '') : (meta?.log || '')
        const written = rt.writeCString(Number(bufPtr), log, Number(maxLen))
        if (Number(lenPtr)) rt.writeI32(Number(lenPtr), written)
        return 0n
      },
      glDeleteShader: (shaderId) => {
        const id = Number(shaderId) >>> 0
        const obj = this.shaders.get(id)
        if (g() && obj) g().deleteShader(obj)
        this.shaders.delete(id)
        this.mockShaders.delete(id)
        return 0n
      },

      glCreateProgram: () => {
        const obj = g() ? g().createProgram() : { shaders: [] }
        const id = this.allocHandle(this.programs, obj)
        this.mockPrograms.set(id, { shaders: [], linked: false, log: '', uniforms: new Map() })
        return BigInt(id)
      },
      glAttachShader: (progId, shaderId) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        const sObj = this.shaders.get(Number(shaderId) >>> 0)
        if (g() && pObj && sObj) g().attachShader(pObj, sObj)
        this.mockPrograms.get(Number(progId) >>> 0)?.shaders.push(Number(shaderId) >>> 0)
        return 0n
      },
      glDetachShader: (progId, shaderId) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        const sObj = this.shaders.get(Number(shaderId) >>> 0)
        if (g() && pObj && sObj) g().detachShader(pObj, sObj)
        return 0n
      },
      glLinkProgram: (progId) => {
        const id = Number(progId) >>> 0
        const pObj = this.programs.get(id)
        const meta = this.mockPrograms.get(id)
        this.stats.programsLinked++
        if (g() && pObj) {
          g().linkProgram(pObj)
          const ok = g().getProgramParameter(pObj, g().LINK_STATUS)
          if (meta) {
            meta.linked = !!ok
            meta.log = ok ? '' : (g().getProgramInfoLog(pObj) || '')
          }
          if (!ok) this.stats.programErrors.push({ id, log: meta?.log })
        } else if (meta) {
          meta.linked = true
        }
        return 0n
      },
      glValidateProgram: (progId) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        if (g() && pObj) g().validateProgram(pObj)
        return 0n
      },
      glIsProgram: (progId) => {
        const id = Number(progId) >>> 0
        const pObj = this.programs.get(id)
        return BigInt((g() ? (pObj ? g().isProgram(pObj) : false) : !!pObj) ? 1 : 0)
      },
      glGetProgramiv: (progId, pname, outPtr) => {
        const id = Number(progId) >>> 0
        const k = Number(pname) >>> 0
        const p = Number(outPtr)
        const pObj = this.programs.get(id)
        const meta = this.mockPrograms.get(id)
        if (k === 0x8B82 /* GL_LINK_STATUS */) {
          const ok = g() && pObj ? g().getProgramParameter(pObj, g().LINK_STATUS) : (meta?.linked ?? true)
          rt.writeI32(p, ok ? 1 : 0)
        } else if (k === 0x8B83 /* GL_VALIDATE_STATUS */) {
          const ok = g() && pObj ? g().getProgramParameter(pObj, g().VALIDATE_STATUS) : true
          rt.writeI32(p, ok ? 1 : 0)
        } else if (k === 0x8B84 /* GL_INFO_LOG_LENGTH */) {
          const log = g() && pObj ? (g().getProgramInfoLog(pObj) || '') : (meta?.log || '')
          rt.writeI32(p, log.length ? log.length + 1 : 0)
        } else if (g() && pObj) {
          rt.writeI32(p, Number(g().getProgramParameter(pObj, k)) | 0)
        } else {
          rt.writeI32(p, 0)
        }
        return 0n
      },
      glGetProgramInfoLog: (progId, maxLen, lenPtr, bufPtr) => {
        const id = Number(progId) >>> 0
        const pObj = this.programs.get(id)
        const meta = this.mockPrograms.get(id)
        const log = g() && pObj ? (g().getProgramInfoLog(pObj) || '') : (meta?.log || '')
        const written = rt.writeCString(Number(bufPtr), log, Number(maxLen))
        if (Number(lenPtr)) rt.writeI32(Number(lenPtr), written)
        return 0n
      },
      glUseProgram: (progId) => {
        const id = Number(progId) >>> 0
        this.currentProgram = id
        if (g()) g().useProgram(id ? (this.programs.get(id) ?? null) : null)
        return 0n
      },
      glDeleteProgram: (progId) => {
        const id = Number(progId) >>> 0
        const pObj = this.programs.get(id)
        if (g() && pObj) g().deleteProgram(pObj)
        this.programs.delete(id)
        this.mockPrograms.delete(id)
        return 0n
      },
      glGetUniformLocation: (progId, namePtr) => {
        const id = Number(progId) >>> 0
        const name = rt.readCString(Number(namePtr))
        if (g()) {
          const pObj = this.programs.get(id)
          if (!pObj) return BigInt.asUintN(64, -1n)
          const loc = g().getUniformLocation(pObj, name)
          if (!loc) return BigInt.asUintN(64, -1n)
          const locId = this.nextUniformLoc++
          this.uniformLocs.set(locId, loc)
          return BigInt(locId)
        }
        const meta = this.mockPrograms.get(id)
        if (!meta) return BigInt.asUintN(64, -1n)
        let locId = meta.uniforms.get(name)
        if (locId === undefined) {
          locId = this.nextUniformLoc++
          meta.uniforms.set(name, locId)
        }
        return BigInt(locId)
      },
      glGetUniformBlockIndex: (progId, namePtr) => {
        const id = Number(progId) >>> 0
        const name = rt.readCString(Number(namePtr))
        if (g()) {
          const pObj = this.programs.get(id)
          if (!pObj) return 0xffffffffn
          return BigInt(g().getUniformBlockIndex(pObj, name) >>> 0)
        }
        return 0n
      },
      glUniformBlockBinding: (progId, blockIdx, binding) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        if (g() && pObj) g().uniformBlockBinding(pObj, Number(blockIdx) >>> 0, Number(binding) >>> 0)
        return 0n
      },
      glGetActiveUniform: (progId, index, bufSize, lenPtr, sizePtr, typePtr, namePtr) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        if (g() && pObj) {
          const info = g().getActiveUniform(pObj, Number(index) >>> 0)
          if (info) {
            if (Number(sizePtr)) rt.writeI32(Number(sizePtr), info.size)
            if (Number(typePtr)) rt.writeU32(Number(typePtr), info.type)
            const n = rt.writeCString(Number(namePtr), info.name, Number(bufSize))
            if (Number(lenPtr)) rt.writeI32(Number(lenPtr), n)
          }
        }
        return 0n
      },
      glGetUniformiv: (progId, locId, outPtr) => {
        const pObj = this.programs.get(Number(progId) >>> 0)
        const loc = this.uniformLocs.get(Number(locId) >>> 0)
        if (g() && pObj && loc) {
          const v = g().getUniform(pObj, loc)
          if (typeof v === 'number') rt.writeI32(Number(outPtr), v | 0)
          else if (v && typeof v.length === 'number') {
            for (let i = 0; i < v.length; i++) rt.writeI32(Number(outPtr) + i * 4, v[i] | 0)
          }
        }
        return 0n
      },
      glUniform1i: (locId, v0) => {
        const loc = this.uniformLocs.get(Number(locId) >>> 0)
        if (g() && loc) g().uniform1i(loc, Number(BigInt.asIntN(32, v0)))
        return 0n
      },
      glUniform3i: (locId, v0, v1, v2) => {
        const loc = this.uniformLocs.get(Number(locId) >>> 0)
        if (g() && loc) g().uniform3i(loc, Number(BigInt.asIntN(32, v0)), Number(BigInt.asIntN(32, v1)), Number(BigInt.asIntN(32, v2)))
        return 0n
      },
      glUniform4f: (locId, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        const loc = this.uniformLocs.get(Number(locId) >>> 0)
        if (g() && loc) g().uniform4f(loc, fargs[0], fargs[1], fargs[2], fargs[3])
        return 0n
      },
      glUniformMatrix4fv: (locId, count, transpose, valuePtr) => {
        const loc = this.uniformLocs.get(Number(locId) >>> 0)
        const c = Number(BigInt.asIntN(32, count))
        if (g() && loc && c > 0) {
          const bytes = rt.readBytes(Number(valuePtr), c * 64)
          const f32 = new Float32Array(bytes.buffer, bytes.byteOffset, c * 16)
          g().uniformMatrix4fv(loc, !!transpose, f32)
        }
        return 0n
      },

      // Buffers & VAOs
      glGenBuffers: genIds(this.buffers, gl => gl.createBuffer()),
      glDeleteBuffers: delIds(this.buffers, (gl, obj) => gl.deleteBuffer(obj)),
      glBindBuffer: (target, bufId) => {
        const t = Number(target) >>> 0
        const id = Number(bufId) >>> 0
        this.boundBuffers.set(t, id)
        if (g()) g().bindBuffer(t, id ? (this.buffers.get(id) ?? null) : null)
        return 0n
      },
      glBindBufferBase: (target, index, bufId) => {
        const t = Number(target) >>> 0
        const id = Number(bufId) >>> 0
        if (g()) g().bindBufferBase(t, Number(index) >>> 0, id ? (this.buffers.get(id) ?? null) : null)
        return 0n
      },
      glBufferData: (target, size, dataPtr, usage) => {
        this.stats.buffersUploaded++
        const t = Number(target) >>> 0
        const sz = Number(size)
        const p = Number(dataPtr)
        const u = Number(usage) >>> 0
        if (g()) {
          if (p) g().bufferData(t, rt.readBytes(p, sz), u)
          else g().bufferData(t, sz, u)
        }
        return 0n
      },
      glBufferSubData: (target, offset, size, dataPtr) => {
        this.stats.buffersUploaded++
        const t = Number(target) >>> 0
        const off = Number(offset)
        const sz = Number(size)
        const p = Number(dataPtr)
        if (g() && sz > 0 && p) g().bufferSubData(t, off, rt.readBytes(p, sz))
        return 0n
      },
      glCopyBufferSubData: (readTarget, writeTarget, readOff, writeOff, size) => {
        if (g()) g().copyBufferSubData(Number(readTarget) >>> 0, Number(writeTarget) >>> 0, Number(readOff), Number(writeOff), Number(size))
        return 0n
      },
      glMapBufferRange: (target, offset, length, access) => {
        const t = Number(target) >>> 0
        const off = Number(offset)
        const len = Number(length)
        const acc = Number(access) >>> 0
        const guestPtr = rt.malloc(Math.max(16, len))
        if (!(acc & (GL_MAP_INVALIDATE_RANGE_BIT | GL_MAP_INVALIDATE_BUFFER_BIT)) && g() && len > 0) {
          const tmp = new Uint8Array(len)
          try { g().getBufferSubData(t, off, tmp) } catch {}
          rt.writeBytes(guestPtr, tmp)
        }
        this.mappedBuffers.set(t, { guestPtr, off, len, access: acc })
        return BigInt(guestPtr)
      },
      glUnmapBuffer: (target) => {
        const t = Number(target) >>> 0
        const m = this.mappedBuffers.get(t)
        if (!m) return BigInt(GL_FALSE)
        this.mappedBuffers.delete(t)
        if ((m.access & GL_MAP_WRITE_BIT) && g() && m.len > 0) {
          g().bufferSubData(t, m.off, rt.readBytes(m.guestPtr, m.len))
        }
        rt.free(m.guestPtr)
        return BigInt(GL_TRUE)
      },
      glGenVertexArrays: genIds(this.vaos, gl => gl.createVertexArray()),
      glDeleteVertexArrays: delIds(this.vaos, (gl, obj) => gl.deleteVertexArray(obj)),
      glBindVertexArray: (vaoId) => {
        const id = Number(vaoId) >>> 0
        if (g()) g().bindVertexArray(id ? (this.vaos.get(id) ?? null) : null)
        return 0n
      },
      glEnableVertexAttribArray: (idx) => { if (g()) g().enableVertexAttribArray(Number(idx) >>> 0); return 0n },
      glDisableVertexAttribArray: (idx) => { if (g()) g().disableVertexAttribArray(Number(idx) >>> 0); return 0n },
      glVertexAttribPointer: (idx, size, type, normalized, stride, pointer) => {
        if (g()) g().vertexAttribPointer(
          Number(idx) >>> 0, Number(BigInt.asIntN(32, size)), Number(type) >>> 0,
          !!normalized, Number(BigInt.asIntN(32, stride)), Number(pointer))
        return 0n
      },
      glVertexAttribIPointer: (idx, size, type, stride, pointer) => {
        if (g()) g().vertexAttribIPointer(
          Number(idx) >>> 0, Number(BigInt.asIntN(32, size)), Number(type) >>> 0,
          Number(BigInt.asIntN(32, stride)), Number(pointer))
        return 0n
      },
      glVertexAttribDivisor: (idx, divisor) => {
        if (g()) g().vertexAttribDivisor(Number(idx) >>> 0, Number(divisor) >>> 0)
        return 0n
      },
      glVertexAttrib4f: (idx, _a1, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        if (g()) g().vertexAttrib4f(Number(idx) >>> 0, fargs[0], fargs[1], fargs[2], fargs[3])
        return 0n
      },
      glGetVertexAttribiv: (idx, pname, outPtr) => {
        if (g()) {
          const v = g().getVertexAttrib(Number(idx) >>> 0, Number(pname) >>> 0)
          rt.writeI32(Number(outPtr), typeof v === 'boolean' ? (v ? 1 : 0) : (Number(v) | 0))
        } else {
          rt.writeI32(Number(outPtr), 0)
        }
        return 0n
      },

      // Textures & Samplers
      glActiveTexture: (tex) => { if (g()) g().activeTexture(Number(tex) >>> 0); return 0n },
      glGenTextures: genIds(this.textures, gl => gl.createTexture()),
      glDeleteTextures: delIds(this.textures, (gl, obj) => gl.deleteTexture(obj)),
      glBindTexture: (target, texId) => {
        const id = Number(texId) >>> 0
        if (g()) g().bindTexture(Number(target) >>> 0, id ? (this.textures.get(id) ?? null) : null)
        return 0n
      },
      glTexParameteri: (target, pname, param) => {
        if (g()) g().texParameteri(Number(target) >>> 0, Number(pname) >>> 0, Number(BigInt.asIntN(32, param)))
        return 0n
      },
      glTexParameterf: (target, pname, _a2, _a3, _a4, _a5, _a6, _a7, fargs) => {
        if (g()) g().texParameterf(Number(target) >>> 0, Number(pname) >>> 0, fargs[0])
        return 0n
      },
      glTexImage2D: (target, level, internalFormat, width, height, border, format, type, _fargs, stackArgs) => {
        this.stats.texturesUploaded++
        if (!g()) return 0n
        const t = Number(target) >>> 0
        const lvl = Number(BigInt.asIntN(32, level))
        const intFmt = Number(BigInt.asIntN(32, internalFormat))
        const w = Number(BigInt.asIntN(32, width))
        const h = Number(BigInt.asIntN(32, height))
        const b = Number(BigInt.asIntN(32, border))
        const fmt = Number(format) >>> 0
        const ty = Number(type) >>> 0
        const pixelPtr = Number(stackArgs(0))
        if (this.boundBuffers.get(GL_PIXEL_UNPACK_BUFFER)) {
          g().texImage2D(t, lvl, intFmt, w, h, b, fmt, ty, pixelPtr)
        } else if (pixelPtr) {
          const sz = textureByteSize(w, h, 1, fmt, ty, this.unpackRowLength, this.unpackAlignment)
          g().texImage2D(t, lvl, intFmt, w, h, b, fmt, ty, typedViewForGL(ty, rt.readBytes(pixelPtr, sz)))
        } else {
          g().texImage2D(t, lvl, intFmt, w, h, b, fmt, ty, null)
        }
        return 0n
      },
      glTexSubImage2D: (target, level, xoff, yoff, width, height, format, type, _fargs, stackArgs) => {
        this.stats.texturesUploaded++
        if (!g()) return 0n
        const t = Number(target) >>> 0
        const lvl = Number(BigInt.asIntN(32, level))
        const x = Number(BigInt.asIntN(32, xoff)), y = Number(BigInt.asIntN(32, yoff))
        const w = Number(BigInt.asIntN(32, width)), h = Number(BigInt.asIntN(32, height))
        const fmt = Number(format) >>> 0
        const ty = Number(type) >>> 0
        const pixelPtr = Number(stackArgs(0))
        if (this.boundBuffers.get(GL_PIXEL_UNPACK_BUFFER)) {
          g().texSubImage2D(t, lvl, x, y, w, h, fmt, ty, pixelPtr)
        } else if (pixelPtr) {
          const sz = textureByteSize(w, h, 1, fmt, ty, this.unpackRowLength, this.unpackAlignment)
          g().texSubImage2D(t, lvl, x, y, w, h, fmt, ty, typedViewForGL(ty, rt.readBytes(pixelPtr, sz)))
        }
        return 0n
      },
      glTexImage3D: (target, level, internalFormat, width, height, depth, border, format, _fargs, stackArgs) => {
        this.stats.texturesUploaded++
        if (!g()) return 0n
        const t = Number(target) >>> 0
        const lvl = Number(BigInt.asIntN(32, level))
        const intFmt = Number(BigInt.asIntN(32, internalFormat))
        const w = Number(BigInt.asIntN(32, width)), h = Number(BigInt.asIntN(32, height)), d = Number(BigInt.asIntN(32, depth))
        const b = Number(BigInt.asIntN(32, border))
        const fmt = Number(format) >>> 0
        const ty = Number(stackArgs(0)) >>> 0
        const pixelPtr = Number(stackArgs(1))
        if (this.boundBuffers.get(GL_PIXEL_UNPACK_BUFFER)) {
          g().texImage3D(t, lvl, intFmt, w, h, d, b, fmt, ty, pixelPtr)
        } else if (pixelPtr) {
          const sz = textureByteSize(w, h, d, fmt, ty, this.unpackRowLength, this.unpackAlignment)
          g().texImage3D(t, lvl, intFmt, w, h, d, b, fmt, ty, typedViewForGL(ty, rt.readBytes(pixelPtr, sz)))
        } else {
          g().texImage3D(t, lvl, intFmt, w, h, d, b, fmt, ty, null)
        }
        return 0n
      },
      glTexSubImage3D: (target, level, xoff, yoff, zoff, width, height, depth, _fargs, stackArgs) => {
        this.stats.texturesUploaded++
        if (!g()) return 0n
        const t = Number(target) >>> 0
        const lvl = Number(BigInt.asIntN(32, level))
        const x = Number(BigInt.asIntN(32, xoff)), y = Number(BigInt.asIntN(32, yoff)), z = Number(BigInt.asIntN(32, zoff))
        const w = Number(BigInt.asIntN(32, width)), h = Number(BigInt.asIntN(32, height)), d = Number(BigInt.asIntN(32, depth))
        const fmt = Number(stackArgs(0)) >>> 0
        const ty = Number(stackArgs(1)) >>> 0
        const pixelPtr = Number(stackArgs(2))
        if (this.boundBuffers.get(GL_PIXEL_UNPACK_BUFFER)) {
          g().texSubImage3D(t, lvl, x, y, z, w, h, d, fmt, ty, pixelPtr)
        } else if (pixelPtr) {
          const sz = textureByteSize(w, h, d, fmt, ty, this.unpackRowLength, this.unpackAlignment)
          g().texSubImage3D(t, lvl, x, y, z, w, h, d, fmt, ty, typedViewForGL(ty, rt.readBytes(pixelPtr, sz)))
        }
        return 0n
      },
      glCopyTexSubImage3D: (target, level, xoff, yoff, zoff, x, y, w, _fargs, stackArgs) => {
        if (g()) g().copyTexSubImage3D(
          Number(target) >>> 0, Number(BigInt.asIntN(32, level)),
          Number(BigInt.asIntN(32, xoff)), Number(BigInt.asIntN(32, yoff)), Number(BigInt.asIntN(32, zoff)),
          Number(BigInt.asIntN(32, x)), Number(BigInt.asIntN(32, y)),
          Number(BigInt.asIntN(32, w)), Number(BigInt.asIntN(32, stackArgs(0))))
        return 0n
      },
      glGenerateMipmap: (target) => { if (g()) g().generateMipmap(Number(target) >>> 0); return 0n },
      glGenSamplers: genIds(this.samplers, gl => gl.createSampler()),
      glDeleteSamplers: delIds(this.samplers, (gl, obj) => gl.deleteSampler(obj)),
      glBindSampler: (unit, samplerId) => {
        const id = Number(samplerId) >>> 0
        if (g()) g().bindSampler(Number(unit) >>> 0, id ? (this.samplers.get(id) ?? null) : null)
        return 0n
      },
      glSamplerParameteri: (samplerId, pname, param) => {
        const obj = this.samplers.get(Number(samplerId) >>> 0)
        if (g() && obj) g().samplerParameteri(obj, Number(pname) >>> 0, Number(BigInt.asIntN(32, param)))
        return 0n
      },

      // Framebuffers & Readback
      glGenFramebuffers: genIds(this.fbos, gl => gl.createFramebuffer()),
      glDeleteFramebuffers: delIds(this.fbos, (gl, obj) => gl.deleteFramebuffer(obj)),
      glBindFramebuffer: (target, fboId) => {
        const id = Number(fboId) >>> 0
        if (g()) g().bindFramebuffer(Number(target) >>> 0, id ? (this.fbos.get(id) ?? null) : null)
        return 0n
      },
      glFramebufferTexture2D: (target, attachment, texTarget, texId, level) => {
        const id = Number(texId) >>> 0
        if (g()) g().framebufferTexture2D(
          Number(target) >>> 0, Number(attachment) >>> 0, Number(texTarget) >>> 0,
          id ? (this.textures.get(id) ?? null) : null, Number(BigInt.asIntN(32, level)))
        return 0n
      },
      glFramebufferTextureLayer: (target, attachment, texId, level, layer) => {
        const id = Number(texId) >>> 0
        if (g()) g().framebufferTextureLayer(
          Number(target) >>> 0, Number(attachment) >>> 0,
          id ? (this.textures.get(id) ?? null) : null, Number(BigInt.asIntN(32, level)), Number(BigInt.asIntN(32, layer)))
        return 0n
      },
      glCheckFramebufferStatus: (target) => BigInt(g() ? g().checkFramebufferStatus(Number(target) >>> 0) : GL_FRAMEBUFFER_COMPLETE),
      glGetFramebufferAttachmentParameteriv: (target, attachment, pname, outPtr) => {
        if (g()) {
          const v = g().getFramebufferAttachmentParameter(Number(target) >>> 0, Number(attachment) >>> 0, Number(pname) >>> 0)
          rt.writeI32(Number(outPtr), Number(v) | 0)
        } else {
          rt.writeI32(Number(outPtr), 0)
        }
        return 0n
      },
      glDrawBuffers: (n, bufsPtr) => {
        const c = Number(BigInt.asIntN(32, n))
        const arr = []
        for (let i = 0; i < c; i++) arr.push(rt.readU32(Number(bufsPtr) + i * 4))
        if (g()) g().drawBuffers(arr)
        return 0n
      },
      glReadBuffer: (src) => { if (g()) g().readBuffer(Number(src) >>> 0); return 0n },
      glBlitFramebuffer: (sx0, sy0, sx1, sy1, dx0, dy0, dx1, dy1, _fargs, stackArgs) => {
        if (g()) g().blitFramebuffer(
          Number(BigInt.asIntN(32, sx0)), Number(BigInt.asIntN(32, sy0)),
          Number(BigInt.asIntN(32, sx1)), Number(BigInt.asIntN(32, sy1)),
          Number(BigInt.asIntN(32, dx0)), Number(BigInt.asIntN(32, dy0)),
          Number(BigInt.asIntN(32, dx1)), Number(BigInt.asIntN(32, dy1)),
          Number(stackArgs(0)) >>> 0, Number(stackArgs(1)) >>> 0)
        return 0n
      },
      glReadPixels: (x, y, w, h, format, type, pixelsPtr) => {
        if (!g()) return 0n
        const xi = Number(BigInt.asIntN(32, x)), yi = Number(BigInt.asIntN(32, y))
        const wi = Number(BigInt.asIntN(32, w)), hi = Number(BigInt.asIntN(32, h))
        const fmt = Number(format) >>> 0, ty = Number(type) >>> 0, p = Number(pixelsPtr)
        if (this.boundBuffers.get(GL_PIXEL_PACK_BUFFER)) {
          g().readPixels(xi, yi, wi, hi, fmt, ty, p)
        } else if (p) {
          const sz = textureByteSize(wi, hi, 1, fmt, ty, 0, this.packAlignment)
          const buf = new Uint8Array(sz)
          g().readPixels(xi, yi, wi, hi, fmt, ty, typedViewForGL(ty, buf))
          rt.writeBytes(p, buf)
        }
        return 0n
      },

      // Drawing
      glDrawArrays: (mode, first, count) => {
        this.stats.drawCalls++
        if (g()) g().drawArrays(Number(mode) >>> 0, Number(BigInt.asIntN(32, first)), Number(BigInt.asIntN(32, count)))
        return 0n
      },
      glDrawArraysInstanced: (mode, first, count, instCount) => {
        this.stats.drawCalls++
        if (g()) g().drawArraysInstanced(
          Number(mode) >>> 0, Number(BigInt.asIntN(32, first)),
          Number(BigInt.asIntN(32, count)), Number(BigInt.asIntN(32, instCount)))
        return 0n
      },
      glDrawElements: (mode, count, type, indices) => {
        this.stats.drawCalls++
        if (g()) g().drawElements(Number(mode) >>> 0, Number(BigInt.asIntN(32, count)), Number(type) >>> 0, Number(indices))
        return 0n
      },
      glDrawElementsInstanced: (mode, count, type, indices, instCount) => {
        this.stats.drawCalls++
        if (g()) g().drawElementsInstanced(
          Number(mode) >>> 0, Number(BigInt.asIntN(32, count)), Number(type) >>> 0,
          Number(indices), Number(BigInt.asIntN(32, instCount)))
        return 0n
      },

      // Queries & Syncs
      glGenQueries: genIds(this.queries, gl => gl.createQuery()),
      glDeleteQueries: delIds(this.queries, (gl, obj) => gl.deleteQuery(obj)),
      glBeginQuery: (target, id) => {
        const obj = this.queries.get(Number(id) >>> 0)
        if (g() && obj) g().beginQuery(Number(target) >>> 0, obj)
        return 0n
      },
      glEndQuery: (target) => { if (g()) g().endQuery(Number(target) >>> 0); return 0n },
      glGetQueryObjectuiv: (id, pname, outPtr) => {
        const obj = this.queries.get(Number(id) >>> 0)
        if (g() && obj) {
          const v = g().getQueryParameter(obj, Number(pname) >>> 0)
          rt.writeU32(Number(outPtr), typeof v === 'boolean' ? (v ? 1 : 0) : (Number(v) >>> 0))
        } else {
          rt.writeU32(Number(outPtr), 1)
        }
        return 0n
      },
      glFenceSync: (cond, flags) => {
        const obj = g() ? g().fenceSync(Number(cond) >>> 0, Number(flags) >>> 0) : { mock: true }
        return BigInt(this.allocHandle(this.syncs, obj))
      },
      glClientWaitSync: (syncId, flags, timeout) => {
        const obj = this.syncs.get(Number(syncId) >>> 0)
        if (g() && obj) return BigInt(g().clientWaitSync(obj, Number(flags) >>> 0, 0))
        return BigInt(GL_ALREADY_SIGNALED)
      },
      glDeleteSync: (syncId) => {
        const id = Number(syncId) >>> 0
        const obj = this.syncs.get(id)
        if (g() && obj) g().deleteSync(obj)
        this.syncs.delete(id)
        return 0n
      },
    }

    for (const [name, fn] of Object.entries(fns)) {
      table.set(name, (...args) => {
        if (this.stats.lastCalls.length >= 20) this.stats.lastCalls.shift()
        this.stats.lastCalls.push(name)
        return fn(...args)
      })
    }
  }
}
