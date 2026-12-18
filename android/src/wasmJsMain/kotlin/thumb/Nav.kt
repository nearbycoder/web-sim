package com.nearbycoder.thumbpotato.ui.navigation

import com.nearbycoder.thumbpotato.domain.Genre
import com.nearbycoder.thumbpotato.domain.Mood
import com.nearbycoder.thumbpotato.domain.Platform

class NavActions(val show: (String) -> Unit) {
    fun openGame(key: String) = show(key)
    fun openSettings() = show("Settings")
    fun openPlatform(platform: Platform) = show(platform.displayName)
    fun openMood(mood: Mood) = show(mood.title)
    fun openGenre(genre: Genre) = show(genre.label)
}
