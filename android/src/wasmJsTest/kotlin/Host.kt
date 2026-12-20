@file:OptIn(kotlin.js.ExperimentalWasmJsInterop::class)

package sim.tests

@JsFun("""() => globalThis.resetHost(new URL("./composeResources/sim.resources/files/catalog.jsonl", import.meta.url))""")
external fun resetHost()

@JsFun("""text => window.webSim.send("text", text)""")
external fun sendText(text: String)
