@file:OptIn(kotlin.js.ExperimentalWasmJsInterop::class)

package sim.android

import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.js.JsAny
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.Json
import org.khronos.webgl.Int8Array
import org.khronos.webgl.toByteArray
import org.khronos.webgl.toInt8Array

data class HttpResponse(
    val status: Int,
    val url: String,
    val headers: Map<String, String>,
    val body: ByteArray,
)

class HttpFailure(val code: Int) : Exception("Guest HTTP request failed ($code)")

@JsFun("(url, method, headers, body, timeout, done) => window.webSim.http(url, method, headers, body, timeout, done)")
private external fun startHttp(
    url: String, method: String, headers: String, body: Int8Array?, timeout: Double,
    done: (Int, String, String, Int8Array) -> Unit,
): JsAny

@JsFun("controller => controller.abort()")
private external fun cancelHttp(controller: JsAny)

/** HTTP errors such as 404 are responses. Network failures throw HttpFailure. */
suspend fun http(
    url: String,
    method: String = "GET",
    headers: Map<String, String> = emptyMap(),
    body: ByteArray? = null,
    timeoutSeconds: Double = 60.0,
): HttpResponse = suspendCancellableCoroutine { continuation ->
    val controller = startHttp(
        url, method, Json.encodeToString(headers), body?.toInt8Array(), timeoutSeconds,
    ) { status, finalUrl, fields, bytes ->
        if (continuation.isActive) {
            if (status < 0) continuation.resumeWithException(HttpFailure(status))
            else continuation.resume(HttpResponse(status, finalUrl, Json.decodeFromString(fields), bytes.toByteArray()))
        }
    }
    continuation.invokeOnCancellation { cancelHttp(controller) }
}
