package com.nearbycoder.couchpotato

import com.nearbycoder.couchpotato.data.local.AppDatabase
import com.nearbycoder.couchpotato.data.local.SettingsRepository
import com.nearbycoder.couchpotato.domain.Library
import kotlinx.coroutines.MainScope
import sim.android.Activity
import sim.couch.Catalog

class AppContainer {
    val activity = Activity()
    val settings = SettingsRepository()
    private val scope = MainScope()
    val library = Library(AppDatabase(), scope)
    val catalog = Catalog(scope, settings)
}
