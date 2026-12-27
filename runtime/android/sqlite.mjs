//! SQLite 3, public domain (https://sqlite.org/copyright.html). The binary
//! comes unmodified from @sqlite.org/sqlite-wasm, see its LICENSE.md.
// Only the compiled code is shared. Each DEX task lazily instantiates
// SQLite with private, fixed-size memory. No Emscripten filesystem,
// origin storage, environment variables or guest-chosen imports.
import sqliteBinary from '#sqlite-binary'
import makeAndroidSqliteCore from '../wasm/android-sqlite-core.mjs'

let module, callbackModule, encoder, utf8, utf16, core
function sqliteCore() {
  return core ??= makeAndroidSqliteCore()
}
function trackRc(item, rc) {
  if (rc && rc !== 100 && rc !== 101) item.lastRc = rc
  return rc
}
function engine(pages, progress) {
  module ??= new WebAssembly.Module(sqliteBinary())
  encoder ??= new TextEncoder()
  utf8 ??= new TextDecoder('utf-8',{ignoreBOM:true})
  utf16 ??= new TextDecoder('utf-16le',{ignoreBOM:true})
  const memory = new WebAssembly.Memory({initial:pages, maximum:pages})
  const bytes = new Uint8Array(memory.buffer)
  const view = new DataView(memory.buffer)
  const i32 = (p,n) => view.setInt32(p,n,true)
  // The DEX default zone is UTC. These are Emscripten's struct tm fields.
  const env = {
    memory,
    emscripten_get_heap_max: () => bytes.length,
    emscripten_resize_heap: () => 0,
    emscripten_date_now: () => Date.now(),
    emscripten_get_now: () => performance.now(),
    _localtime_js(seconds,p) {
      const date = new Date(Number(seconds)*1000), year = date.getUTCFullYear()
      if (!Number.isFinite(year)) return 1
      const jan = new Date(date)
      jan.setUTCMonth(0,1)
      const day = Math.floor((+date-+jan)/86400000)
      const fields = [date.getUTCSeconds(),date.getUTCMinutes(),date.getUTCHours(),date.getUTCDate(),
        date.getUTCMonth(),year-1900,date.getUTCDay(),day,0,0]
      fields.forEach((v,i)=>i32(p+i*4,v))
      return 0
    },
    _tzset_js(offset,dst,std,summer) {
      i32(offset,0); i32(dst,0)
      for (const p of [std,summer]) bytes.set([85,84,67,0],p)
    },
  }
  const wasi = {
    environ_sizes_get(count,size) { i32(count,0); i32(size,0); return 0 },
    clock_time_get(id,precision,dest) {
      if (id !== 0 && id !== 1) return 28
      const ms = id ? performance.now() : Date.now()
      view.setBigUint64(dest,BigInt(Math.round(ms*1e6)),true)
      return 0
    },
  }
  // Emscripten's POSIX wrappers return negative errno, WASI returns errno.
  // Deny every file syscall, even if a query tries to open a second file.
  for (const {module:ns,name} of WebAssembly.Module.imports(module)) {
    if (ns === 'env' && (name.startsWith('__syscall_') || name === '_mmap_js' || name === '_munmap_js')) env[name] = () => -63
    if (ns === 'wasi_snapshot_preview1' && (name.startsWith('fd_') || name === 'environ_get')) wasi[name] = () => 63
  }
  const {exports:c} = new WebAssembly.Instance(module,{env,wasi_snapshot_preview1:wasi})
  c.__wasm_call_ctors()
  // SQLite needs a typed function pointer for sqlite3_progress_handler.
  // (module (import "m" "f" (func (param i32) (result i32))) (export "f" (func 0)))
  callbackModule ??= new WebAssembly.Module(Uint8Array.of(
    0,97,115,109,1,0,0,0,1,6,1,96,1,127,1,127,2,7,1,1,109,1,102,0,0,7,5,1,1,102,0,0))
  const fn = new WebAssembly.Instance(callbackModule,{m:{f:progress}}).exports.f
  const callback = c.__indirect_function_table.grow(1,fn)
  const scratch = c.sqlite3_malloc(24)
  if (!scratch || c.sqlite3_initialize()) throw new Error('Unable to initialize SQLite Wasm.')
  bytes.set([58,109,101,109,111,114,121,58,0],scratch+8) // :memory:
  sqliteCore()
  return {c,bytes,view,callback,scratch}
}

// SQLite C handles and pointers never cross the import boundary. Oil owns
// the lifetimes of connections, transactions, bindings, and returned rows.
// Each prepare/step/finalize sequence is synchronous, before any callback.
export function androidSQLite(instance) {
  const connections = new Map()
  let runtime
  function text(start,size) {
    return utf16.decode(instance().bytes.subarray(start,start+size*2))
  }
  function copyText(value,limit) {
    if (value.length > limit) return 0
    const vm = instance()
    const ref = vm.allocate_utf16(value.length)
    const out = new Uint16Array(vm.bytes.buffer,vm.bytes.byteOffset+vm.utf16_start(ref),value.length)
    for (let i=0; i<value.length; i++) out[i]=value.charCodeAt(i)
    return ref
  }
  function open(id,start,size,capacity,pages,interval) {
    runtime ??= engine(pages,()=>instance().sqlite_progress())
    const {c,scratch,bytes,view,callback} = runtime
    const rc = c.sqlite3_open(scratch+8,scratch)
    const db = view.getUint32(scratch,true)
    if (rc) { if (db) c.sqlite3_close_v2(db); return rc }
    const initial = Math.max(size,4096)
    const p = c.sqlite3_malloc(initial)
    if (!p) { c.sqlite3_close_v2(db); return 7 }
    if (!start && size > 262144) {
      connections.set(id,{db,stmt:0,cache:new Map(),pending:{p,size,capacity,loaded:0,interval},lastRc:0})
      return 0
    }
    if (size) bytes.set(instance().bytes.subarray(start,start+size),p)
    // FREEONCLOSE | RESIZEABLE grows on demand up to SQLITE_FCNTL_SIZE_LIMIT.
    const loaded = c.sqlite3_deserialize(db,0,p,BigInt(size),BigInt(initial),3)
    if (loaded) { c.sqlite3_close_v2(db); return loaded }
    view.setBigInt64(scratch,BigInt(capacity),true)
    c.sqlite3_file_control(db,0,36,scratch)
    c.sqlite3_progress_handler(db,interval,callback,0)
    connections.set(id,{db,stmt:0,cache:new Map(),lastRc:0})
    return 0
  }
  function close(id) {
    const item = connections.get(id)
    if (!item) return
    const {c} = runtime
    if (item.pending) { c.sqlite3_free(item.pending.p); item.pending = undefined }
    if (item.stmt) c.sqlite3_finalize(item.stmt)
    for (const stmt of item.cache.values()) c.sqlite3_finalize(stmt)
    c.sqlite3_close_v2(item.db)
    connections.delete(id)
  }
  function prepare(id,start,length) {
    const item = connections.get(id)
    const core = sqliteCore()
    const {c,scratch,bytes,view} = runtime
    if (item.stmt) throw new Error('Unreleased SQLite statement.')
    const sql = text(start,length)
    if (core.sql_has_nul(sql)) { item.lastRc = 1; return 1 }
    const kind = core.statement_kind(sql)
    const cached = item.cache.get(sql)
    if (cached) {
      item.cache.delete(sql)
      item.stmt = cached
      item.sql = sql
      item.kind = kind
      item.lastRc = 0
      return 0
    }
    const source = encoder.encode(sql)
    const p = c.sqlite3_malloc(source.length+1)
    if (!p) { item.lastRc = 7; return 7 }
    try {
      bytes.set(source,p)
      bytes[p+source.length]=0
      let tail=p, stmt=0
      while (tail<p+source.length) {
        const rc=c.sqlite3_prepare_v2(item.db,tail,p+source.length-tail,scratch,scratch+4)
        const next=view.getUint32(scratch,true)
        // SQLite parses the tail too, so comments, triggers and quoted
        // semicolons work but a second executable statement is rejected.
        if (rc || (next && stmt)) {
          if (stmt) c.sqlite3_finalize(stmt)
          if (next) c.sqlite3_finalize(next)
          const code = rc || 1
          item.lastRc = code
          return code
        }
        stmt ||= next
        const end=view.getUint32(scratch+4,true)
        if (end<=tail) break
        tail=end
      }
      if (!stmt) { item.lastRc = 1; return 1 }
      item.stmt=stmt
      item.sql=sql
      item.kind=kind
      item.lastRc=0
      return 0
    } finally { c.sqlite3_free(p) }
  }
  function bind(id,index,kind,a,b) {
    const item = connections.get(id)
    const {stmt} = item
    const {c,scratch,view,bytes} = runtime
    const normalized = sqliteCore().normalize_bind_kind(kind)
    const bindKind = normalized === 0 ? 4 : normalized
    if (bindKind===5) return trackRc(item,c.sqlite3_bind_null(stmt,index))
    if (bindKind===1) return trackRc(item,c.sqlite3_bind_int64(stmt,index,BigInt(a) | BigInt(b)<<32n))
    if (bindKind===2) {
      view.setUint32(scratch,a,true); view.setUint32(scratch+4,b,true)
      return trackRc(item,c.sqlite3_bind_double(stmt,index,view.getFloat64(scratch,true)))
    }
    const isText = bindKind===3
    const data = isText ? encoder.encode(text(a,b)) : instance().bytes.subarray(a,a+b)
    const p = c.sqlite3_malloc(data.length+1)
    if (!p) { item.lastRc = 7; return 7 }
    try {
      bytes.set(data,p)
      bytes[p+data.length]=0
      return trackRc(item,isText
        ? c.sqlite3_bind_text(stmt,index,p,data.length,-1)
        : c.sqlite3_bind_blob(stmt,index,p,data.length,-1))
    } finally { c.sqlite3_free(p) }
  }
  function column(id,index,op,dest,limit) {
    const item = connections.get(id)
    const {stmt,db} = item
    const {c,bytes,view,scratch} = runtime
    const core = sqliteCore()
    const columnCode = core.column_operation(op)
    switch (columnCode) {
      case 1: return c.sqlite3_column_type(stmt,index)
      case 2: return c.sqlite3_column_int64(stmt,index)
      case 3:
        view.setFloat64(scratch,c.sqlite3_column_double(stmt,index),true)
        return view.getBigUint64(scratch,true)
      case 4:
      case 5: {
        const p = columnCode===4
          ? c.sqlite3_column_name(stmt,index) : c.sqlite3_errmsg(db)
        return p ? copyText(utf8.decode(bytes.subarray(p,bytes.indexOf(0,p))),limit) : 0
      }
      case 6: {
        const p = c.sqlite3_column_text(stmt,index)
        return p ? copyText(utf8.decode(bytes.subarray(p,p+c.sqlite3_column_bytes(stmt,index))),limit) : 0
      }
      case 7: {
        const p = c.sqlite3_column_blob(stmt,index), n = c.sqlite3_column_bytes(stmt,index)
        if (n<=limit) instance().bytes.set(bytes.subarray(p,p+n),dest)
        return n
      }
      case 8: return core.column_type_code(c.sqlite3_column_type(stmt,index))
      case 9: return copyText(core.error_code_name(item.lastRc ?? 0),limit)
      case 10: {
        const name = core.error_class(item.lastRc ?? 0)
        return name ? copyText(name,limit) : 0
      }
      case 11: return item.kind ?? 0
      case 12: {
        if (!item.sql) return 0
        const table = core.statement_table(item.sql)
        return table ? copyText(table,limit) : 0
      }
      default: throw new Error('Unknown SQLite column operation.')
    }
  }
  function control(id,op,a,b) {
    const core = sqliteCore()
    const opCode = core.control_operation(op)
    if (opCode===1) { close(id); return 0 }
    if (!opCode) throw new Error(core.error_message(1,'Unknown SQLite operation.'))
    const item = connections.get(id)
    const {db,stmt,cache} = item
    const {c,bytes,scratch,view} = runtime
    switch (opCode) {
      case 2: return c.sqlite3_limit(db,a,b)
      case 3: return trackRc(item,c.sqlite3_step(stmt))
      case 4: return c.sqlite3_stmt_readonly(stmt)
      case 5: return c.sqlite3_bind_parameter_count(stmt)
      case 6: return c.sqlite3_column_count(stmt)
      case 7: return c.sqlite3_changes(db)
      case 8: return c.sqlite3_last_insert_rowid(db)
      case 9: return c.sqlite3_get_autocommit(db)
      case 10: // SQLITE_FCNTL_DATA_VERSION, including local commits
        return c.sqlite3_file_control(db,0,35,scratch) ? 0 : view.getUint32(scratch,true)
      case 11: {
        item.stmt=0
        const rc=c.sqlite3_reset(stmt)
        if (a && b && !rc && !c.sqlite3_clear_bindings(stmt)) cache.set(item.sql,stmt)
        else c.sqlite3_finalize(stmt)
        item.sql=undefined
        while (cache.size>a) {
          const sql=cache.keys().next().value
          c.sqlite3_finalize(cache.get(sql))
          cache.delete(sql)
        }
        return trackRc(item,rc)
      }
      case 12: {
        const pend = item.pending
        if (!pend || pend.loaded + b > pend.size) { item.lastRc = 1; return 1 }
        bytes.set(instance().bytes.subarray(a,a+b),pend.p+pend.loaded)
        pend.loaded += b
        return 0
      }
      case 13: {
        const pend = item.pending
        item.pending = undefined
        if (!pend || pend.loaded !== pend.size) {
          if (pend) c.sqlite3_free(pend.p)
          close(id)
          return 1
        }
        const loaded = c.sqlite3_deserialize(db,0,pend.p,BigInt(pend.size),BigInt(Math.max(pend.size,4096)),3)
        if (loaded) { c.sqlite3_close_v2(db); connections.delete(id); return loaded }
        view.setBigInt64(scratch,BigInt(pend.capacity),true)
        c.sqlite3_file_control(db,0,36,scratch)
        c.sqlite3_progress_handler(db,pend.interval,runtime.callback,0)
        return 0
      }
      case 14: {
        const p=c.sqlite3_serialize(db,0,scratch,1) // SQLITE_SERIALIZE_NOCOPY
        if (!p) throw new Error(core.error_message(1,'SQLite memdb is unavailable.'))
        const size=Number(view.getBigInt64(scratch,true))
        if (a && size<=b) instance().bytes.set(bytes.subarray(p,p+size),a)
        return size
      }
      case 15: {
        const p=c.sqlite3_serialize(db,0,scratch,1)
        if (!p) throw new Error(core.error_message(1,'SQLite memdb is unavailable.'))
        const size=Number(view.getBigInt64(scratch,true))
        const count=Math.min(262144,Math.max(0,size-a))
        if (count) instance().bytes.set(bytes.subarray(p+a,p+a+count),b)
        return count
      }
      case 16: return item.kind ?? 0
      default: throw new Error(core.error_message(1,'Unknown SQLite operation.'))
    }
  }
  return {
    imports: {sqlite_open:open,sqlite_prepare:prepare,sqlite_bind:bind,sqlite_column:column,sqlite_control:control},
    close() {
      for (const id of connections.keys()) close(id)
      runtime=undefined
    },
  }
}
