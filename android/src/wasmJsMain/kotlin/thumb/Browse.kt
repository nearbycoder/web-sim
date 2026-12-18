package com.nearbycoder.thumbpotato.ui.browse

import com.nearbycoder.thumbpotato.AppContainer
import com.nearbycoder.thumbpotato.domain.Game
import com.nearbycoder.thumbpotato.domain.localGames
import kotlinx.coroutines.flow.MutableStateFlow

data class BrowserResults(val query: String, val error: String? = null, val searching: Boolean = false) {
    val isIdle get() = query.isBlank()
    val results: List<Game> = localGames.filter { it.name.contains(query, ignoreCase = true) }
}

class BrowseViewModel(container: AppContainer) {
    val state = MutableStateFlow(BrowserResults(""))
    val suggestions = localGames.map { it.name }
    init { container.activity.submit = ::setQuery }
    fun setQuery(value: String) { state.value = BrowserResults(value) }
    fun retry() = setQuery(state.value.query)
}
