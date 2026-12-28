// Virtual POSIX filesystem for Android native ARM64 apps.
// Mounts APK assets/ (read-only) and writable internal storage (/data/user/0/<pkg>/files).
import { extractApkEntry } from './elf64.mjs'

const encoder = new TextEncoder()

export const S_IFDIR = 0o040000
export const S_IFREG = 0o100000
export const S_IFCHR = 0o020000

const O_WRONLY = 0x1
const O_RDWR = 0x2
const O_CREAT = 0x40
const O_EXCL = 0x80
const O_TRUNC = 0x200
const O_APPEND = 0x400

const ENOENT = 2
const EBADF = 9
const EEXIST = 17
const ENOTDIR = 20
const EISDIR = 21
const EINVAL = 22

export class NativeFS {
  constructor(apkIndex, { packageName = 'app.bloodcraft', onStdout = null, onStderr = null } = {}) {
    this.apkIndex = apkIndex
    this.packageName = packageName
    this.internalStoragePath = `/data/user/0/${packageName}/files`
    this.cwd = this.internalStoragePath
    this.onStdout = onStdout || (() => {})
    this.onStderr = onStderr || (() => {})

    // In-memory RW filesystem tree: path -> { dir: true } | { dir: false, data: Uint8Array, mtime: number }
    this.nodes = new Map()
    this.mkdirp('/')
    this.mkdirp('/data/user/0')
    this.mkdirp(`/data/user/0/${packageName}`)
    this.mkdirp(this.internalStoragePath)
    this.mkdirp('/tmp')
    this.mkdirp('/dev')

    // Cache decoded APK assets on demand
    this.assetCache = new Map()
    this.assetDirs = new Set([''])
    if (apkIndex?.entries) {
      for (const name of apkIndex.entries.keys()) {
        if (!name.startsWith('assets/')) continue
        const rel = name.slice('assets/'.length)
        let slash = rel.indexOf('/')
        while (slash >= 0) {
          this.assetDirs.add(rel.slice(0, slash))
          slash = rel.indexOf('/', slash + 1)
        }
      }
    }

    // Open file descriptors (0=stdin, 1=stdout, 2=stderr)
    this.fds = new Map()
    this.fds.set(0, { kind: 'stdin', pos: 0 })
    this.fds.set(1, { kind: 'stdout', pos: 0 })
    this.fds.set(2, { kind: 'stderr', pos: 0 })
    this.nextFd = 10

    // Open DIR* streams
    this.dirs = new Map()
    this.nextDirId = 1

    // Open FILE* streams (handle -> { fd, eof, err, path })
    this.files = new Map()
    this.nextFileId = 100
  }

  normalize(rawPath, baseDir = this.cwd) {
    if (!rawPath) return ''
    let p = rawPath.startsWith('/') ? rawPath : `${baseDir}/${rawPath}`
    const parts = []
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { if (parts.length) parts.pop() }
      else parts.push(seg)
    }
    return '/' + parts.join('/')
  }

  mkdirp(rawPath) {
    const norm = this.normalize(rawPath, '/')
    if (norm === '/') {
      if (!this.nodes.has('/')) this.nodes.set('/', { dir: true, mtime: Date.now() })
      return
    }
    const parts = norm.slice(1).split('/')
    let cur = ''
    for (const seg of parts) {
      cur += '/' + seg
      if (!this.nodes.has(cur)) this.nodes.set(cur, { dir: true, mtime: Date.now() })
    }
  }

  // Read an APK asset by relative path (as SDL_LoadFile does on Android).
  readAsset(relPath) {
    if (!this.apkIndex) return null
    let clean = relPath.replace(/^\/+/, '')
    if (clean.startsWith('assets/')) clean = clean.slice('assets/'.length)
    // Normalize any ./ or foo/../bar inside asset path
    const parts = []
    for (const seg of clean.split('/')) {
      if (!seg || seg === '.') continue
      if (seg === '..') { if (parts.length) parts.pop() }
      else parts.push(seg)
    }
    clean = parts.join('/')
    if (this.assetCache.has(clean)) return this.assetCache.get(clean)
    const entryName = 'assets/' + clean
    const data = extractApkEntry(this.apkIndex, entryName)
    if (data) this.assetCache.set(clean, data)
    return data
  }

  // Read either RW filesystem file or APK asset fallback.
  loadFile(rawPath) {
    if (!rawPath) return null
    // First check exact RW path if absolute or relative to cwd
    const norm = this.normalize(rawPath)
    const node = this.nodes.get(norm)
    if (node && !node.dir) return node.data.slice()
    // If relative path (Android SDL_LoadFile convention), check APK assets
    if (!rawPath.startsWith('/')) {
      const asset = this.readAsset(rawPath)
      if (asset) return asset.slice()
    }
    // Also check /assets/... or <internal>/assets/...
    if (norm.startsWith('/assets/')) {
      const asset = this.readAsset(norm.slice('/assets/'.length))
      if (asset) return asset.slice()
    }
    return null
  }

  saveFile(rawPath, data) {
    const norm = this.normalize(rawPath)
    const slash = norm.lastIndexOf('/')
    if (slash > 0) this.mkdirp(norm.slice(0, slash))
    this.nodes.set(norm, { dir: false, data: new Uint8Array(data), mtime: Date.now() })
    return true
  }

  statPath(rawPath, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    if (norm === '/dev/null' || norm === '/dev/urandom' || norm === '/dev/random') {
      return { mode: S_IFCHR | 0o666, size: 0, mtime: Date.now() }
    }
    const node = this.nodes.get(norm)
    if (node) {
      return {
        mode: node.dir ? (S_IFDIR | 0o755) : (S_IFREG | 0o644),
        size: node.dir ? 4096 : node.data.length,
        mtime: node.mtime,
      }
    }
    // Check APK assets for relative paths or /assets/...
    let assetRel = null
    if (!rawPath.startsWith('/')) assetRel = rawPath.replace(/^\.\//, '')
    else if (norm.startsWith('/assets/')) assetRel = norm.slice('/assets/'.length)
    if (assetRel !== null && this.apkIndex) {
      const entry = this.apkIndex.entries.get('assets/' + assetRel)
      if (entry) return { mode: S_IFREG | 0o444, size: entry.size, mtime: Date.now() }
      if (this.assetDirs.has(assetRel)) return { mode: S_IFDIR | 0o555, size: 4096, mtime: Date.now() }
    }
    return null
  }

  open(rawPath, flags, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    if (norm === '/dev/null') {
      const fd = this.nextFd++
      this.fds.set(fd, { kind: 'null', path: norm, pos: 0 })
      return { fd, errno: 0 }
    }
    if (norm === '/dev/urandom' || norm === '/dev/random') {
      const fd = this.nextFd++
      this.fds.set(fd, { kind: 'urandom', path: norm, pos: 0 })
      return { fd, errno: 0 }
    }

    const writeMode = (flags & (O_WRONLY | O_RDWR)) !== 0
    const create = (flags & O_CREAT) !== 0
    const excl = (flags & O_EXCL) !== 0
    const trunc = (flags & O_TRUNC) !== 0
    const append = (flags & O_APPEND) !== 0

    let node = this.nodes.get(norm)
    if (node && create && excl) return { fd: -1, errno: EEXIST }
    if (node && node.dir) {
      if (writeMode) return { fd: -1, errno: EISDIR }
      const fd = this.nextFd++
      this.fds.set(fd, { kind: 'dir', path: norm, pos: 0 })
      return { fd, errno: 0 }
    }

    if (!node) {
      // Check APK asset if read-only
      if (!writeMode) {
        const asset = !rawPath.startsWith('/') ? this.readAsset(rawPath)
          : norm.startsWith('/assets/') ? this.readAsset(norm.slice('/assets/'.length)) : null
        if (asset) {
          const fd = this.nextFd++
          this.fds.set(fd, { kind: 'readonly', path: norm, data: asset, pos: 0 })
          return { fd, errno: 0 }
        }
        // Check asset directory
        const rel = !rawPath.startsWith('/') ? rawPath.replace(/^\.\//, '').replace(/\/$/, '')
          : norm.startsWith('/assets/') ? norm.slice('/assets/'.length).replace(/\/$/, '') : null
        if (rel !== null && this.assetDirs.has(rel)) {
          const fd = this.nextFd++
          this.fds.set(fd, { kind: 'dir', path: norm, assetDir: rel, pos: 0 })
          return { fd, errno: 0 }
        }
      }
      if (!create) return { fd: -1, errno: ENOENT }
      const slash = norm.lastIndexOf('/')
      const parent = slash > 0 ? norm.slice(0, slash) : '/'
      const parentNode = this.nodes.get(parent)
      if (!parentNode || !parentNode.dir) return { fd: -1, errno: ENOENT }
      node = { dir: false, data: new Uint8Array(0), mtime: Date.now() }
      this.nodes.set(norm, node)
    } else if (trunc && writeMode) {
      node.data = new Uint8Array(0)
      node.mtime = Date.now()
    }

    const fd = this.nextFd++
    this.fds.set(fd, {
      kind: 'file',
      path: norm,
      node,
      pos: append ? node.data.length : 0,
      append,
      writeMode,
    })
    return { fd, errno: 0 }
  }

  read(fd, count, offset = null) {
    const f = this.fds.get(fd)
    if (!f) return { data: null, errno: EBADF }
    if (f.kind === 'null' || f.kind === 'stdin') return { data: new Uint8Array(0), errno: 0 }
    if (f.kind === 'urandom') {
      const out = new Uint8Array(count)
      if (globalThis.crypto?.getRandomValues) {
        for (let i = 0; i < count; i += 65536) {
          globalThis.crypto.getRandomValues(out.subarray(i, Math.min(count, i + 65536)))
        }
      } else {
        for (let i = 0; i < count; i++) out[i] = (Math.random() * 256) | 0
      }
      return { data: out, errno: 0 }
    }
    if (f.kind === 'dir') return { data: null, errno: EISDIR }
    const src = f.kind === 'readonly' ? f.data : f.node.data
    const start = offset !== null ? offset : f.pos
    if (start >= src.length) return { data: new Uint8Array(0), errno: 0 }
    const end = Math.min(src.length, start + count)
    const slice = src.subarray(start, end)
    if (offset === null) f.pos = end
    return { data: slice, errno: 0 }
  }

  write(fd, chunk) {
    const f = this.fds.get(fd)
    if (!f) return { n: -1, errno: EBADF }
    if (f.kind === 'null') return { n: chunk.length, errno: 0 }
    if (f.kind === 'stdout') {
      this.onStdout(chunk)
      return { n: chunk.length, errno: 0 }
    }
    if (f.kind === 'stderr') {
      this.onStderr(chunk)
      return { n: chunk.length, errno: 0 }
    }
    if (f.kind !== 'file') return { n: -1, errno: EBADF }
    const pos = f.append ? f.node.data.length : f.pos
    const needed = pos + chunk.length
    if (needed > f.node.data.length) {
      const next = new Uint8Array(needed)
      next.set(f.node.data)
      f.node.data = next
    }
    f.node.data.set(chunk, pos)
    f.pos = pos + chunk.length
    f.node.mtime = Date.now()
    return { n: chunk.length, errno: 0 }
  }

  lseek(fd, offset, whence) {
    const f = this.fds.get(fd)
    if (!f) return { pos: -1, errno: EBADF }
    const len = f.kind === 'readonly' ? f.data.length : f.kind === 'file' ? f.node.data.length : 0
    let next = f.pos
    if (whence === 0) next = offset
    else if (whence === 1) next = f.pos + offset
    else if (whence === 2) next = len + offset
    else return { pos: -1, errno: EINVAL }
    if (next < 0) return { pos: -1, errno: EINVAL }
    f.pos = next
    return { pos: next, errno: 0 }
  }

  close(fd) {
    if (fd <= 2) return 0
    return this.fds.delete(fd) ? 0 : -1
  }

  mkdir(rawPath, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    if (this.nodes.has(norm)) return EEXIST
    const slash = norm.lastIndexOf('/')
    const parent = slash > 0 ? norm.slice(0, slash) : '/'
    const pNode = this.nodes.get(parent)
    if (!pNode || !pNode.dir) return ENOENT
    this.nodes.set(norm, { dir: true, mtime: Date.now() })
    return 0
  }

  unlink(rawPath, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    const node = this.nodes.get(norm)
    if (!node) return ENOENT
    if (node.dir) return EISDIR
    this.nodes.delete(norm)
    return 0
  }

  rmdir(rawPath, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    const node = this.nodes.get(norm)
    if (!node) return ENOENT
    if (!node.dir) return ENOTDIR
    this.nodes.delete(norm)
    return 0
  }

  rename(oldPath, newPath, oldBase = this.cwd, newBase = this.cwd) {
    const from = this.normalize(oldPath, oldBase)
    const to = this.normalize(newPath, newBase)
    const node = this.nodes.get(from)
    if (!node) return ENOENT
    this.nodes.delete(from)
    this.nodes.set(to, node)
    return 0
  }

  listDir(rawPath, baseDir = this.cwd) {
    const norm = this.normalize(rawPath, baseDir)
    const node = this.nodes.get(norm)
    const items = new Map()
    if (node && node.dir) {
      const prefix = norm === '/' ? '/' : norm + '/'
      for (const [k, v] of this.nodes) {
        if (k === norm || !k.startsWith(prefix)) continue
        const rest = k.slice(prefix.length)
        if (!rest.includes('/')) items.set(rest, v.dir ? 4 : 8)
      }
      return [...items.entries()].map(([name, type]) => ({ name, type }))
    }
    // Check APK asset dir
    let rel = !rawPath.startsWith('/') ? rawPath.replace(/^\.\//, '').replace(/\/$/, '')
      : norm.startsWith('/assets/') ? norm.slice('/assets/'.length).replace(/\/$/, '') : null
    if (rel !== null && rel.startsWith('assets/')) rel = rel.slice('assets/'.length)
    else if (rel === 'assets') rel = ''
    if (rel !== null && this.apkIndex && this.assetDirs.has(rel)) {
      const prefix = rel ? `assets/${rel}/` : 'assets/'
      for (const k of this.apkIndex.entries.keys()) {
        if (!k.startsWith(prefix)) continue
        const rest = k.slice(prefix.length)
        const slash = rest.indexOf('/')
        if (slash >= 0) items.set(rest.slice(0, slash), 4)
        else if (rest) items.set(rest, 8)
      }
      return [...items.entries()].map(([name, type]) => ({ name, type }))
    }
    return null
  }

  mkdtemp(template) {
    const suffix = Math.random().toString(36).slice(2, 8).padEnd(6, '0')
    const out = template.replace(/XXXXXX$/, suffix)
    this.mkdirp(out)
    return out
  }
}

export function encodeUtf8(s) {
  return encoder.encode(s)
}
