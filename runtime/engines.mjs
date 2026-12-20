import makeEngines from './wasm/engines.mjs'

// Browser games and the server share pure layout and key rules. Live input
// handlers receive an isolated workspace per canvas or reference connection.
export const makeEngine = (bindings={}) => makeEngines({emit(){},dispatch(){},dispatch_touch(){},...bindings})
export const engineRules = makeEngine()
