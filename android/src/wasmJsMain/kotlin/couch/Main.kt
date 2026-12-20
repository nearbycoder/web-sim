package sim.couch

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.window.ComposeViewport
import androidx.navigation.NavDestination
import androidx.navigation.NavHostController
import com.nearbycoder.couchpotato.AppContainer
import com.nearbycoder.couchpotato.ui.browse.BrowseViewModel
import com.nearbycoder.couchpotato.ui.navigation.AppRoot
import com.nearbycoder.couchpotato.ui.theme.CouchPotatoTheme
import sim.android.Activity
import sim.android.report

fun main() {
    val container = AppContainer()
    container.activity.install()
    ComposeViewport(viewportContainerId = "root", configure = { fontFallbackUrl = null }) {
        CouchPotatoTheme(darkTheme = container.activity.dark) { AppRoot(container) }
    }
}

@Composable
fun BindActivity(activity: Activity, nav: NavHostController, destination: NavDestination?) {
    DisposableEffect(activity, nav) {
        activity.back = {
            if (nav.previousBackStackEntry == null) report("home") else nav.popBackStack()
        }
        onDispose { activity.back = {} }
    }
    LaunchedEffect(destination) {
        destination?.route?.substringBefore('/')?.substringAfterLast('.')?.removeSuffix("Route")?.let {
            report("page:" + it)
        }
    }
}

@Composable
fun BindSearch(activity: Activity, vm: BrowseViewModel) {
    DisposableEffect(activity, vm) {
        activity.submit = vm::setQuery
        onDispose { activity.submit = {} }
    }
}
