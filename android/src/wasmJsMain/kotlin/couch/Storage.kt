package com.nearbycoder.couchpotato.data.local

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.KSerializer
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import sim.android.read
import sim.android.write

// Web Sim's storage already partitions preferences by profile and bundle.
private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

private class Stored<T>(val key: String, val serializer: KSerializer<T>, initial: T) {
    val flow = MutableStateFlow(read(key).takeIf { it.isNotBlank() }?.let {
        json.decodeFromString(serializer, it)
    } ?: initial)
    var value: T
        get() = flow.value
        set(value) {
            if (flow.value == value) return
            write(key, json.encodeToString(serializer, value))
            flow.value = value
        }
}

class SettingsRepository {
    private val storage = Stored("settings", Settings.serializer(), Settings())
    val settings = storage.flow
    var current by storage::value
}

open class Rows<T>(name: String, serializer: KSerializer<T>, val key: (T) -> String, val order: Comparator<T>) {
    private val data = Stored(name, ListSerializer(serializer), emptyList())
    fun observeAll() = data.flow
    fun observe(id: String) = data.flow.map { get(id) }
    fun all() = data.value
    fun get(id: String) = all().firstOrNull { key(it) == id }
    fun upsert(row: T) = upsertAll(listOf(row))
    fun upsertAll(rows: List<T>) {
        data.value = (all() + rows).associateBy(key).values.sortedWith(order)
    }
    fun delete(id: String) { data.value = all().filterNot { key(it) == id } }
}

class Nights : Rows<CouchNight>("nights", CouchNight.serializer(), { it.id }, compareBy { it.startsAt }) {
    fun delete(night: CouchNight) = delete(night.id)
}

class AppDatabase {
    private val titles = Rows("watchlist", SavedTitle.serializer(), { it.key }, compareByDescending { it.updatedAt })
    private val nights = Nights()
    fun savedTitles() = titles
    fun couchNights() = nights
}
