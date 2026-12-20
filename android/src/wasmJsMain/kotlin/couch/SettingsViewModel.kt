package com.nearbycoder.couchpotato.ui.settings

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.nearbycoder.couchpotato.AppContainer
import com.nearbycoder.couchpotato.data.local.Settings
import com.nearbycoder.couchpotato.domain.CouchRank
import com.nearbycoder.couchpotato.domain.Provider
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.stateIn

data class SettingsState(val settings: Settings, val rank: CouchRank)

class SettingsViewModel(container: AppContainer) : ViewModel() {
    private val repo = container.settings
    val state = combine(repo.settings, container.library.savedTitles, container.library.couchNights) { settings, titles, nights ->
        SettingsState(settings, CouchRank(titles, nights))
    }.stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), SettingsState(repo.current, CouchRank(emptyList(), emptyList())))

    fun setNickname(v: String) { repo.current = repo.current.copy(nickname = v) }
    fun setOnlyMyServices(v: Boolean) { repo.current = repo.current.copy(onlyMyServices = v) }
    fun toggleService(p: Provider) {
        val ids = repo.current.myServiceIds
        repo.current = repo.current.copy(myServiceIds = if (p.id in ids) ids - p.id else ids + p.id)
    }
}
