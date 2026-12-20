package sim.tests

import androidx.compose.runtime.AbstractApplier
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Composition
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.platform.WindowInfo
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.IntSize
import kotlinx.coroutines.test.runTest
import kotlin.test.assertEquals

// Exercise the upstream @Composable window predicates without drawing a scene.
internal class LayoutProbe : AbstractApplier<Unit>(Unit) {
    override fun insertTopDown(index: Int, instance: Unit) = error("This probe has no UI nodes")
    override fun insertBottomUp(index: Int, instance: Unit) = error("This probe has no UI nodes")
    override fun move(from: Int, to: Int, count: Int) = Unit
    override fun remove(index: Int, count: Int) = Unit
    override fun onClear() = Unit
}

fun checkWindowSizes(railAt: Int, read: @Composable () -> Triple<Boolean, Boolean, Boolean>) = runTest {
    val recomposer = Recomposer(coroutineContext)
    val composition = Composition(LayoutProbe(), recomposer)
    try {
        for (density in listOf(1, 2, 3)) {
            for (width in listOf(360, 599, 600, 601, 839, 840, 841, 1280, 360)) {
                val metrics = object : WindowInfo {
                    override val isWindowFocused = true
                    override val containerSize = IntSize(width * density, 900 * density)
                }
                var observed: Triple<Boolean, Boolean, Boolean>? = null
                composition.setContent {
                    CompositionLocalProvider(
                        LocalWindowInfo provides metrics,
                        LocalDensity provides Density(density.toFloat()),
                    ) {
                        observed = read()
                    }
                }
                assertEquals(Triple(width >= 600, width >= 840, width >= railAt), observed, "$width dp at $density×")
            }
        }
    } finally {
        composition.dispose()
        recomposer.cancel()
    }
}
