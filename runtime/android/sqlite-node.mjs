// Node's synchronous equivalent of the browser's static binary import.
// Only this fixed package asset is read. No guest-supplied path is used.
import { readFileSync } from 'node:fs'
export default function sqliteBinary() {
  return readFileSync(new URL(import.meta.resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm')))
}
