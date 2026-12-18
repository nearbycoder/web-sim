@file:OptIn(kotlin.js.ExperimentalWasmJsInterop::class)

package sim.android

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

@JsFun("key => window.webSim.read(key)")
external fun read(key: String): String

@JsFun("(key, value) => window.webSim.write(key, value)")
external fun write(key: String, value: String)

@JsFun("(permission, answer) => window.webSim.permission(permission, answer)")
external fun request(permission: String, answer: (Boolean) -> Unit)

@JsFun("receive => window.webSim.register(receive)")
external fun connect(receive: (String, String) -> Unit)

@JsFun("value => window.webSim.report(value)")
external fun report(value: String)

@JsFun("value => window.webSim.post(value)")
external fun notifyDevice(value: String)

class Activity {
    var resumed by mutableStateOf(true)
    var dark by mutableStateOf(true)
    var launchData by mutableStateOf("")
    var back: () -> Unit = {}
    var submit: (String) -> Unit = {}
    var open: (String) -> Unit = {}

    fun install() {
        connect { event, value ->
            when (event) {
                "resume" -> resumed = true
                "pause" -> resumed = false
                "back" -> back()
                "text" -> submit(value)
                "notification" -> { launchData = value; open(value) }
                "dark" -> dark = value == "true"
            }
        }
    }
}
