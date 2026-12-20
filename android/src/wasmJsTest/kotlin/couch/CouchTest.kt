@file:OptIn(kotlin.js.ExperimentalWasmJsInterop::class)

package sim.tests

import androidx.compose.runtime.Composition
import androidx.compose.runtime.Recomposer
import androidx.lifecycle.viewModelScope
import com.nearbycoder.couchpotato.AppContainer
import com.nearbycoder.couchpotato.ui.browse.BrowseViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import sim.couch.BindSearch
import com.nearbycoder.couchpotato.data.local.*
import com.nearbycoder.couchpotato.domain.*
import kotlinx.coroutines.test.runTest
import sim.couch.Catalog
import sim.couch.platform.*
import com.nearbycoder.couchpotato.ui.navigation.*
import kotlin.test.*

@JsFun("""() => process.getBuiltinModule("node:fs").readFileSync(
    new URL("./composeResources/sim.resources/files/catalog.jsonl", import.meta.url), "utf8"
)""")
private external fun localCatalog(): String

class CouchTest {
    @BeforeTest fun fresh() = resetHost()

    @Test fun upstreamWindowBreakpointsFollowDpThroughFoldAndUnfold() = checkWindowSizes(840) {
        Triple(isWideLayout(), isExpandedLayout(), hasNavigationRail())
    }

    @Test fun activityTextReachesTheActiveBrowseViewModelOnly() = runTest {
        val app = AppContainer()
        app.activity.install()
        val vm = BrowseViewModel(app)
        val recomposer = Recomposer(coroutineContext)
        val composition = Composition(LayoutProbe(), recomposer)
        try {
            sendText("before Browse")
            assertEquals("", vm.state.value.query)
            composition.setContent { BindSearch(app.activity, vm) }
            sendText("Severance")
            assertEquals("Severance", vm.state.value.query)
            val result = withContext(Dispatchers.Default) {
                withTimeout(5000) { vm.state.first { it.results.isNotEmpty() || it.error != null } }
            }
            assertNull(result.error)
            assertTrue(result.results.any { it.name == "Severance" })
            composition.setContent {}
            sendText("after Browse")
            assertEquals("Severance", vm.state.value.query)
        } finally {
            vm.viewModelScope.cancel()
            composition.dispose()
            recomposer.cancel()
        }
    }

    @Test fun repositoryFeedSupportsSearchDetailsFiltersAndPaging() = runTest {
        val prefs = SettingsRepository()
        val catalog = Catalog(this, prefs) { localCatalog() }
        val title = catalog.search(" SEVERANCE ").single { it.name == "Severance" }
        assertEquals("tvmaze-tv-44933", title.ref.key)
        assertEquals(title, catalog.detail(title.ref).title)
        assertTrue(catalog.detail(title.ref).similar.none { it.id == title.id })
        val first = catalog.onService(Provider.netflix)
        val second = catalog.onService(Provider.netflix, page = 2)
        assertEquals(60, first.size)
        assertEquals(120, (first + second).map { it.id }.distinct().size)
        assertTrue(catalog.onService(Provider.netflix, MediaKind.MOVIE).isEmpty())
        val ranked = catalog.onService(Provider.netflix, filter = TitleFilter(sort = TitleSort.RATING, minRating = 7.0))
        assertTrue(ranked.isNotEmpty())
        assertTrue(ranked.all { (it.score ?: 0.0) >= 7.0 })
        assertEquals(ranked.map { it.score }.sortedByDescending { it }, ranked.map { it.score })
        prefs.current = prefs.current.copy(myServiceIds = setOf(Provider.netflix.id), onlyMyServices = true)
        val mood = catalog.mood(Mood.THRILLS)
        assertTrue(mood.isNotEmpty())
        assertTrue(mood.all { Mood.THRILLS.matches(it) && Provider.netflix in it.providers })
        assertEquals(prefs.current, SettingsRepository().current)
    }

    @Test fun upstreamLibraryUpdatesSurviveRelaunch() = runTest {
        val library = Library(AppDatabase(), backgroundScope)
        val ref = TitleRef(CatalogSource.TVMAZE, MediaKind.TV, "44933")
        val row = CatalogTitle(ref, "Severance", providers = listOf(Provider.apple))
        library.save(row)
        library.setNotes(ref.key, "A note with a comma, and a newline\n🎥")
        library.setRating(ref.key, 7)
        library.setStatus(ref.key, WatchStatus.WATCHING)
        val night = CouchNight(titleKey = ref.key, titleName = row.name, startsAt = 1800000000000L)
        library.addNight(night)
        val next = Library(AppDatabase(), backgroundScope)
        val saved = assertNotNull(next.saved(ref.key))
        assertEquals("A note with a comma, and a newline\n🎥", saved.notes)
        assertEquals(5, saved.rating)
        assertEquals(WatchStatus.WATCHING, saved.watchStatus)
        assertEquals(night, next.night(night.id))
        next.deleteNight(night)
        next.remove(ref.key)
        val last = Library(AppDatabase(), backgroundScope)
        assertNull(last.saved(ref.key))
        assertNull(last.night(night.id))
    }

    @Test fun bulkImportKeepsTheLatestEntryPerKey() = runTest {
        val titles = (1..90).map {
            val ref = TitleRef(CatalogSource.TVMAZE, MediaKind.TV, it.toString())
            SavedTitle.from(CatalogTitle(ref, "Title $it", overview = "🎥".repeat(210)))
        }
        val library = Library(AppDatabase(), backgroundScope)
        assertEquals(90, library.importTitles(titles))
        assertEquals(0, library.importTitles(titles))
        val first = titles.first()
        val update = first.copy(updatedAt = first.updatedAt + 1, notes = "Updated")
        assertEquals(1, library.importTitles(listOf(update)))
        val restored = Library(AppDatabase(), backgroundScope)
        assertEquals(90, restored.allTitles().size)
        assertEquals(update, restored.saved(first.key))
    }

    @Test fun plannerDateArithmeticAndDatePickerUseDifferentTimeZonesCorrectly() {
        val saturday = LocalDate.of(2026, 12, 19)
        assertEquals("2026-12-26", saturday.with(TemporalAdjusters.next(DayOfWeek.SATURDAY)).toString())
        val evening = saturday.atTime(23, 30)
        assertEquals(saturday.plusDays(1), evening.plusMinutes(90).date)
        val millis = saturday.atStartOfDay().toInstant(ZoneOffset.UTC).toEpochMilli()
        assertEquals(saturday, Instant.ofEpochMilli(millis).atZone(ZoneOffset.UTC).date)
        assertEquals("Saturday, Dec 19", saturday.format(DateTimeFormatter.ofPattern("EEEE, MMM d")))
        assertEquals("11:30 PM", evening.toLocalTime().format(FormatStyle.SHORT))
    }
}
