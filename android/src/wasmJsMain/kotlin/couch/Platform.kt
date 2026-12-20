package sim.couch.platform

import kotlin.math.roundToInt
import kotlin.time.Clock
import kotlin.time.Duration.Companion.minutes
import kotlinx.datetime.DateTimeUnit
import kotlinx.datetime.TimeZone
import kotlinx.datetime.plus
import kotlinx.datetime.toInstant as instantIn
import kotlinx.datetime.toLocalDateTime

// The Java time surface used by Couch Potato's date picker, planner and filters.
typealias LocalDate = kotlinx.datetime.LocalDate
typealias LocalTime = kotlinx.datetime.LocalTime
typealias LocalDateTime = kotlinx.datetime.LocalDateTime
typealias DayOfWeek = kotlinx.datetime.DayOfWeek
typealias Instant = kotlin.time.Instant
object ZoneId { fun systemDefault() = TimeZone.currentSystemDefault() }
object ZoneOffset { val UTC = TimeZone.UTC }

fun kotlinx.datetime.LocalDate.Companion.now() = LocalDateTime.now().date
fun kotlinx.datetime.LocalDate.Companion.of(y: Int, m: Int, d: Int) = LocalDate(y, m, d)
fun kotlinx.datetime.LocalTime.Companion.now() = LocalDateTime.now().time
fun kotlinx.datetime.LocalTime.Companion.of(h: Int, m: Int) = LocalTime(h, m)
fun kotlinx.datetime.LocalDateTime.Companion.now() = Clock.System.now().toLocalDateTime(ZoneId.systemDefault())
fun LocalTime.isAfter(other: LocalTime) = this > other
fun LocalDate.plusDays(n: Long) = plus(n, DateTimeUnit.DAY)
fun LocalDate.minusDays(n: Long) = plusDays(-n)
object TemporalAdjusters { fun next(day: DayOfWeek) = day }
fun LocalDate.with(day: DayOfWeek) = plusDays(((day.ordinal - dayOfWeek.ordinal + 6) % 7 + 1).toLong())
fun LocalDate.atTime(hour: Int, minute: Int) = LocalDateTime(this, LocalTime(hour, minute))
fun LocalDate.atTime(time: LocalTime) = LocalDateTime(this, time)
fun LocalDate.atStartOfDay() = atTime(0, 0)
fun LocalDateTime.toLocalDate() = date
fun LocalDateTime.toLocalTime() = time
fun LocalDateTime.plusMinutes(n: Long) = (instantIn(TimeZone.UTC) + n.minutes).toLocalDateTime(TimeZone.UTC)
fun LocalDateTime.withSecond(n: Int) = LocalDateTime(date, LocalTime(hour, minute, n, nanosecond))
fun LocalDateTime.withNano(n: Int) = LocalDateTime(date, LocalTime(hour, minute, second, n))
fun LocalDateTime.atZone(zone: TimeZone) = instantIn(zone)
fun LocalDateTime.toInstant(offset: TimeZone) = instantIn(offset)
fun kotlin.time.Instant.Companion.ofEpochMilli(ms: Long) = fromEpochMilliseconds(ms)
fun Instant.atZone(zone: TimeZone) = toLocalDateTime(zone)
fun Instant.toInstant() = this
fun Instant.toEpochMilli() = toEpochMilliseconds()

enum class FormatStyle { SHORT, MEDIUM }
object DateTimeFormatter {
    fun ofPattern(pattern: String) = pattern
    fun ofLocalizedTime(style: FormatStyle) = style
    fun ofLocalizedDate(style: FormatStyle) = "MMM d, yyyy"
}

private fun String.titleCase() = lowercase().replaceFirstChar { it.titlecase() }
fun LocalDate.format(pattern: String): String {
    val weekday = dayOfWeek.name.titleCase()
    val label = month.name.titleCase().take(3) + " " + day
    return when (pattern) {
        "EEE" -> weekday.take(3)
        "EEE, MMM d" -> weekday.take(3) + ", " + label
        "EEEE, MMM d" -> weekday + ", " + label
        "MMM d, yyyy" -> label + ", " + year
        else -> error("Unsupported date pattern")
    }
}
fun LocalTime.format(style: FormatStyle): String {
    val h = (hour + 11) % 12 + 1
    return h.toString() + ":" + minute.toString().padStart(2, '0') + if (hour < 12) " AM" else " PM"
}
fun String.format(number: Double): String {
    require(this == "%.1f")
    val value = (number * 10).roundToInt()
    return (value / 10).toString() + "." + value % 10
}
fun String.format(season: Int, episode: Int) =
    replaceFirst("%02d", season.toString().padStart(2, '0')).replaceFirst("%02d", episode.toString().padStart(2, '0'))
