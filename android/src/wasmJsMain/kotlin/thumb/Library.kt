package com.nearbycoder.thumbpotato.domain

data class GameRef(val key: String)
data class Game(val name: String, val platforms: List<Platform>, val genres: List<String>, val steamAppId: Int? = null) {
    val ref get() = GameRef(name)
}
data class StoreOffer(val store: Store, val url: String, val price: String?, val isMine: Boolean)

val localGames = listOf(
    Game("There Was Traffic",listOf(Platform.MOBILE),listOf("Action","Arcade")),
    Game("Hot Mitts",listOf(Platform.MOBILE),listOf("Action","Party")),
)
