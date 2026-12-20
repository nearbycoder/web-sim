package com.nearbycoder.couchpotato.data.remote

import kotlinx.datetime.LocalDate
import kotlinx.datetime.TimeZone
import kotlinx.datetime.toLocalDateTime
import kotlin.time.Instant

object DateParsing {
    fun date(value: String?) = value?.let { runCatching { LocalDate.parse(it) }.getOrNull() }
    fun year(value: String?) = date(value)?.year
    fun instantMillis(value: String?) = value?.let { runCatching { Instant.parse(it).toEpochMilliseconds() }.getOrNull() }
    fun localDate(millis: Long) = Instant.fromEpochMilliseconds(millis).toLocalDateTime(TimeZone.currentSystemDefault()).date
}
