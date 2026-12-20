package sim.couch

import androidx.compose.foundation.Image
import androidx.compose.runtime.Composable
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.toComposeImageBitmap
import androidx.compose.ui.layout.ContentScale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import sim.android.http

// Keep the original Artwork placeholder while loading, or when working offline.
// Bound concurrent reads and the decoded bitmap cache per activity.
private val recent = linkedMapOf<String, ImageBitmap?>()
private val downloads = Semaphore(4)

private suspend fun poster(url: String): ImageBitmap? = downloads.withPermit {
    if (url in recent) return@withPermit recent[url]
    val bitmap = try {
        val response = http(url, timeoutSeconds = 8.0)
        if (response.status in 200..299 && response.body.size in 1..2_000_000) {
            val encoded = org.jetbrains.skia.Image.makeFromEncoded(response.body)
            if (encoded.width in 1..1024 && encoded.height in 1..1024) encoded.toComposeImageBitmap() else null
        } else null
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
    if (recent.size >= 64) recent.remove(recent.keys.first())
    recent[url] = bitmap
    bitmap
}

@Composable
fun PosterImage(model: String, contentDescription: String?, contentScale: ContentScale, modifier: Modifier) {
    val result = produceState<ImageBitmap?>(recent[model], model) {
        value = recent[model]
        if (model.startsWith("https://static.tvmaze.com/")) value = poster(model)
    }
    result.value?.let { Image(it, contentDescription, modifier, contentScale = contentScale) }
}
