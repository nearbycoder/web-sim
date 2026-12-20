// esbuild embeds the pinned upstream binary in the lazy DEX module.
// Loading a guest database never fetches a script or a Wasm file.
import bytes from '@sqlite.org/sqlite-wasm/sqlite3.wasm' with { type: 'bytes' }
export default function sqliteBinary() { return bytes }
