package sim.tests

import com.nearbycoder.thumbpotato.AppContainer
import com.nearbycoder.thumbpotato.domain.Platform
import com.nearbycoder.thumbpotato.ui.browse.BrowseViewModel
import com.nearbycoder.thumbpotato.ui.navigation.*
import kotlin.test.*

class ThumbTest {
    @BeforeTest fun fresh() = resetHost()

    @Test fun upstreamWindowBreakpointsFollowDpThroughFoldAndUnfold() = checkWindowSizes(600) {
        Triple(isWideLayout(), isExpandedLayout(), hasNavigationRail())
    }

    @Test fun platformChoiceAndOnboardingSurviveRelaunch() {
        val original = AppContainer().settings
        assertFalse(original.settings.value.hasOnboarded)
        original.togglePlatform(Platform.MOBILE)
        original.setHasOnboarded(true)
        val next = AppContainer().settings
        assertTrue(next.settings.value.hasOnboarded)
        assertEquals(setOf(Platform.MOBILE.id), next.settings.value.myPlatformIds)
        next.togglePlatform(Platform.MOBILE)
        assertTrue(AppContainer().settings.settings.value.myPlatformIds.isEmpty())
    }

    @Test fun activityTextDrivesTheBrowserBackedViewModel() {
        val app = AppContainer()
        app.activity.install()
        val vm = BrowseViewModel(app)
        sendText("HOT MITTS")
        assertEquals("Hot Mitts", vm.state.value.results.single().name)
        sendText("Traffic")
        assertEquals("There Was Traffic", vm.state.value.results.single().name)
        sendText("")
        assertTrue(vm.state.value.isIdle)
    }
}
