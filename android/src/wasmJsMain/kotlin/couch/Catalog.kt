package sim.couch

import com.nearbycoder.couchpotato.data.local.SettingsRepository
import com.nearbycoder.couchpotato.data.remote.TvmShow
import com.nearbycoder.couchpotato.domain.*
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.yield
import kotlinx.serialization.json.Json
import sim.resources.Res

private val format = Json { ignoreUnknownKeys = true }

/** Offline series catalog for the screen view models. No account or keys. */
class Catalog(
    scope: CoroutineScope,
    private val settings: SettingsRepository,
    load: suspend () -> String = { Res.readBytes("files/catalog.jsonl").decodeToString() },
) {
    private val index = scope.async {
        val titles = linkedMapOf<String, CatalogTitle>()
        for (batch in load().lineSequence()) {
            if (batch.isBlank()) continue
            val (service, shows) = format.decodeFromString<Map<String, List<TvmShow>>>(batch).entries.single()
            val provider = Provider.withId(service) ?: continue
            for (show in shows) {
                val title = show.catalogTitle
                val providers = ((titles[title.id]?.providers ?: title.providers) + provider).distinct()
                titles[title.id] = title.copy(providers = providers, posterUrl = show.image?.medium ?: title.posterUrl)
            }
            yield()
        }
        titles
    }

    private val popular = scope.async { index.await().values.sortedByDescending { it.popularity } }
    suspend fun search(text: String) = popular.await().filter { it.name.contains(text.trim(), ignoreCase = true) }
    suspend fun trending() = popular.await().take(15)
    suspend fun popular(kind: MediaKind) = if (kind == MediaKind.TV) popular.await().take(60) else emptyList()
    suspend fun freshOnStreaming() = TitleFilter(sort = TitleSort.NEWEST).apply(popular.await()).take(20)

    private fun page(items: List<CatalogTitle>, number: Int, filter: TitleFilter) =
        filter.apply(items).drop((number - 1) * 60).take(60)

    suspend fun onService(provider: Provider, kind: MediaKind? = null, page: Int = 1, filter: TitleFilter = TitleFilter()) =
        if (kind == MediaKind.MOVIE) emptyList() else page(popular.await().filter { provider in it.providers }, page, filter)

    suspend fun mood(mood: Mood, kind: MediaKind? = null, page: Int = 1, filter: TitleFilter = TitleFilter()): List<CatalogTitle> {
        if (kind == MediaKind.MOVIE) return emptyList()
        val selected = settings.current.myServices.takeIf { settings.current.onlyMyServices }.orEmpty()
        val items = popular.await().filter {
            mood.matches(it) && (selected.isEmpty() || it.providers.any { p -> p in selected })
        }
        return page(items, page, filter.copy(genre = null))
    }

    suspend fun detail(ref: TitleRef): TitleDetail {
        val title = index.await()[ref.key] ?: error("This title is missing from the local catalog.")
        val offers = title.providers.map { ProviderOffer(it, OfferKind.STREAM, link = it.searchUrl(title.name)) }
        val similar = popular.await().asSequence().filter { it.ref != ref && it.genres.any(title.genres::contains) }
            .take(15).toList()
        return TitleDetail(title = title, availability = Availability(offers, link = ref.webUrl), similar = similar)
    }

    // Service feeds don't contain episode listings.
    fun episodes(ref: TitleRef, showName: String, season: Int, poster: String?) = emptyList<EpisodeInfo>()
    fun upcomingEpisodes(ref: TitleRef, showName: String, poster: String?) = emptyList<EpisodeInfo>()
}
