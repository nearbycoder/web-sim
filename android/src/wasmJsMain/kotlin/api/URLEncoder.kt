@file:OptIn(kotlin.js.ExperimentalWasmJsInterop::class)

package java.net

@JsFun("string => encodeURIComponent(string)")
private external fun encodeUtf8(string: String): String

object URLEncoder {
    fun encode(string: String, charset: String): String {
        require(charset.equals("UTF-8", ignoreCase = true))
        return encodeUtf8(string)
    }
}
