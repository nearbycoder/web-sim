package com.nearbycoder.thumbpotato

import com.nearbycoder.thumbpotato.domain.Platform
import kotlinx.coroutines.flow.MutableStateFlow
import sim.android.Activity
import sim.android.read
import sim.android.write
import sim.resources.Res
import sim.resources.mascot

object R { object mipmap { val ic_launcher_foreground = Res.drawable.mascot } }

data class Preferences(val myPlatformIds: Set<String>, val hasOnboarded: Boolean)

class Settings {
    val settings = MutableStateFlow(Preferences(
        read("platforms").split(",").filter { Platform.withId(it) != null }.toSet(),
        read("onboarded") == "true"
    ))
    fun togglePlatform(platform: Platform) {
        val saved = settings.value
        val platforms = if (platform.id in saved.myPlatformIds) saved.myPlatformIds - platform.id else saved.myPlatformIds + platform.id
        settings.value = saved.copy(myPlatformIds = platforms)
        write("platforms", platforms.joinToString(","))
    }
    fun setHasOnboarded(value: Boolean) {
        settings.value = settings.value.copy(hasOnboarded = value)
        write("onboarded",value.toString())
    }
}

class AppContainer {
    val activity = Activity()
    val settings = Settings()
    val catalog = Catalog()
}

class Catalog {
    fun reset() { write("catalog","local") }
}
