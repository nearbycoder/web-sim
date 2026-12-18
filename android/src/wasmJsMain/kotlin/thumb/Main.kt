package sim.thumb

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.ComposeViewport
import com.nearbycoder.thumbpotato.AppContainer
import com.nearbycoder.thumbpotato.domain.*
import com.nearbycoder.thumbpotato.ui.browse.BrowseScreen
import com.nearbycoder.thumbpotato.ui.components.PlatformPicker
import com.nearbycoder.thumbpotato.ui.components.PrimaryButton
import com.nearbycoder.thumbpotato.ui.navigation.*
import com.nearbycoder.thumbpotato.ui.onboarding.OnboardingScreen
import com.nearbycoder.thumbpotato.ui.theme.Thumb
import com.nearbycoder.thumbpotato.ui.theme.ThumbPotatoTheme
import sim.android.notifyDevice
import sim.android.report

fun main() {
    val container = AppContainer()
    container.activity.install()
    ComposeViewport(viewportContainerId = "root", configure = { fontFallbackUrl = null }) {
        CompositionLocalProvider(LocalAppContainer provides container) {
            ThumbPotatoTheme(darkTheme = container.activity.dark) { ThumbRoot(container) }
        }
    }
}

@Composable
private fun ThumbRoot(container: AppContainer) {
    val activity = container.activity
    val preferences by container.settings.settings.collectAsState()
    var page by remember { mutableStateOf("Browse") }
    val route = if (preferences.hasOnboarded) page else "Welcome"
    val actions = remember { NavActions { page = it } }
    val colors = Thumb.colors
    SideEffect {
        activity.back = {
            if (page == "Browse") report("home")
            else page = "Browse"
        }
        activity.open = { input -> page = localGames.firstOrNull { input.contains(it.name) }?.name ?: "Browse" }
        report("page:" + route)
    }
    Box(Modifier.fillMaxSize().background(colors.bg)) {
        when (route) {
            "Welcome" -> OnboardingScreen()
            "Browse" -> BrowseScreen(actions)
            else -> Column(
                Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                TextButton(onClick = { page = "Browse" }) { Text("←  Browse", color = colors.accent) }
                Text(route, color = colors.textPrimary, style = MaterialTheme.typography.headlineMedium)
                if (route == "Settings") {
                    Text("Your platforms", color = colors.textSecondary, style = MaterialTheme.typography.titleMedium)
                    PlatformPicker(selected = preferences.myPlatformIds, onToggle = container.settings::togglePlatform)
                    PrimaryButton("Show welcome again", onClick = { page = "Browse"; container.settings.setHasOnboarded(false) })
                } else {
                    val games = localGames.filter { game ->
                        game.name == route || game.platforms.any { it.displayName == route } ||
                            route in game.genres || Mood.entries.any { it.title == route && it.matches(game) }
                    }
                    if (games.isEmpty()) Text("No matches in the local library.", color = colors.textSecondary)
                    for (game in games) {
                        Text(game.name + "  ·  " + game.platforms.joinToString { it.shortName }, color = colors.textPrimary)
                        if (game.name == route) {
                            PrimaryButton("Send a reminder", onClick = { notifyDevice(game.name) })
                        } else {
                            PrimaryButton("View game", onClick = { page = game.name })
                        }
                    }
                }
            }
        }
    }
}
