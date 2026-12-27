import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// MCP clients often run with an unrelated working directory.
export function address({ port = 4180, stateDir } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid Studio port.')
  const dir = resolve(stateDir ?? join(import.meta.dirname, '../../.work/studio/agent-' + port))
  return { port, dir, file: join(dir, 'connection.json'), host: '127.0.0.1:' + port }
}

function checkPrivate(stat, isDir) {
  if (!(isDir ? stat.isDirectory() : stat.isFile() && stat.nlink === 1 && stat.size <= 1024) ||
      (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error('Studio agent requires a private state directory and credential file.')
  }
}

export function readConnection({ port, dir, file }) {
  checkPrivate(lstatSync(dir), true)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    checkPrivate(fstatSync(fd), false)
    let data
    try { data = JSON.parse(readFileSync(fd, 'utf8')) } catch { /* Never print credential contents. */ }
    if (data?.port !== port || !Number.isSafeInteger(data.pid) || data.pid < 1 ||
        typeof data.token !== 'string' || !/^[0-9a-f]{64}$/.test(data.token)) {
      throw new Error('Invalid Studio agent credentials or port mismatch.')
    }
    return data
  } finally { closeSync(fd) }
}

export function publishConnection(location) {
  const { port, dir, file } = location
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  checkPrivate(lstatSync(dir), true)
  const token = randomBytes(32).toString('hex')
  const write = () => writeFileSync(file, JSON.stringify({ port, pid: process.pid, token }),
    { flag: 'wx', mode: 0o600 })
  try { write() }
  catch (error) {
    if (error.code !== 'EEXIST') throw error
    // Recover after a crash only when the previous owner is known to be gone.
    const previous = readConnection(location)
    try { process.kill(previous.pid, 0) }
    catch (e) {
      if (e.code !== 'ESRCH') throw e
      unlinkSync(file)
      write()
      return { token, remove }
    }
    throw new Error('A Studio agent already owns this state directory.')
  }
  function remove() {
    try {
      if (readConnection(location).token === token) unlinkSync(file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return { token, remove }
}
