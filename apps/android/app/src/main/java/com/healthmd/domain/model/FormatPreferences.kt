package com.healthmd.domain.model

import kotlinx.serialization.Serializable
import java.text.BreakIterator
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

// MARK: - Date Format

@Serializable
enum class DateFormatPreference(val pattern: String) {
    ISO8601("yyyy-MM-dd"),
    US_SHORT("MM/dd/yyyy"),
    US_LONG("MMMM d, yyyy"),
    EU_DOT("dd.MM.yyyy"),
    EU_SHORT("dd/MM/yyyy"),
    EU_DASH("dd-MM-yyyy"),
    EU_LONG("d MMMM yyyy"),
    COMPACT("yyyyMMdd"),
    FRIENDLY("EEE, MMM d, yyyy"),

    /**
     * A user pattern built from the filename date placeholders, stored in
     * [FormatCustomization.customDatePattern]. It has no `DateTimeFormatter` pattern of its own.
     */
    CUSTOM("");

    /**
     * Formats a preset. [CUSTOM] renders [customPattern]; an empty or invalid custom pattern
     * falls back to ISO 8601, so an export never fails or writes an unsafe frontmatter value.
     */
    fun format(date: LocalDate, customPattern: String? = null): String {
        if (this == CUSTOM) {
            return customPattern?.let { CustomDatePattern.format(it, date) } ?: ISO8601.format(date)
        }
        val formatter = DateTimeFormatter.ofPattern(pattern, Locale.getDefault())
        return date.format(formatter)
    }
}

// MARK: - Custom Date Pattern

/**
 * A custom `date` value pattern, written with the filename placeholders, e.g. `{day}-{month}-{year}`.
 * Same grammar as Apple's `CustomDatePattern`; `packages/contracts/date-property-patterns` pins both.
 *
 * The value is written unquoted into YAML frontmatter, so the grammar is deliberately narrow: known
 * placeholders plus letters, digits, spaces, and `- . / _ ,`. It must start with a placeholder,
 * letter, or digit, must not end with a space, and must contain at least one placeholder.
 */
object CustomDatePattern {
    const val MAXIMUM_LENGTH = 64
    const val DEFAULT = "{day}-{month}-{year}"

    /** Every placeholder [ExportSettings.applyDatePlaceholders] replaces. */
    val tokens = listOf(
        "{date}", "{year}", "{YR}", "{month}", "{day}", "{weekday}",
        "{monthName}", "{quarter}", "{week}", "{weekYear}",
    )
    private const val LITERAL_PUNCTUATION = " -./_,"

    fun isValid(pattern: String): Boolean {
        // User-perceived characters, as Swift counts them: a letter and its combining marks are one.
        val characters = characters(pattern)
        val first = characters.firstOrNull() ?: return false
        if (characters.size > MAXIMUM_LENGTH || !(first == "{" || isLetterOrDigit(first)) || characters.last() == " ") {
            return false
        }
        var placeholders = 0
        var index = 0
        while (index < characters.size) {
            val character = characters[index]
            if (character == "{") {
                val token = characters.subList(index, characters.size).takeWhile { it != "}" }
                if (token.joinToString("") + "}" !in tokens || index + token.size == characters.size) return false
                placeholders++
                index += token.size + 1
            } else {
                if (!isLetterOrDigit(character) && !(character.length == 1 && character in LITERAL_PUNCTUATION)) return false
                index++
            }
        }
        return placeholders > 0
    }

    /** The rendered value, or null when the pattern is invalid. */
    fun format(pattern: String, date: LocalDate): String? =
        if (isValid(pattern)) ExportSettings.applyDatePlaceholders(pattern, date) else null

    /** Letters from any script are safe; only ASCII digits count as digits. */
    private fun isLetterOrDigit(character: String): Boolean =
        Character.isAlphabetic(character.codePointAt(0)) || (character.length == 1 && character[0] in '0'..'9')

    private fun characters(text: String): List<String> = buildList {
        val iterator = BreakIterator.getCharacterInstance(Locale.ROOT).apply { setText(text) }
        var start = iterator.first()
        var end = iterator.next()
        while (end != BreakIterator.DONE) {
            add(text.substring(start, end))
            start = end
            end = iterator.next()
        }
    }
}

// MARK: - Time Format

@Serializable
enum class TimeFormatPreference(val pattern: String) {
    HOUR_24("HH:mm"),
    HOUR_24_SECONDS("HH:mm:ss"),
    HOUR_12("h:mm a"),
    HOUR_12_SECONDS("h:mm:ss a");

    fun format(dateTime: LocalDateTime): String {
        val formatter = DateTimeFormatter.ofPattern(pattern, Locale.getDefault())
        return dateTime.format(formatter)
    }
}

// MARK: - Unit Preferences

@Serializable
enum class UnitPreference {
    METRIC,
    IMPERIAL,
}

// MARK: - Unit Converter

data class UnitConverter(val preference: UnitPreference) {

    // Distance
    fun formatDistance(meters: Double): String = when (preference) {
        UnitPreference.METRIC -> {
            if (meters >= 1000) String.format(Locale.US, "%.2f km", meters / 1000)
            else "${meters.toInt()} m"
        }
        UnitPreference.IMPERIAL -> {
            val miles = meters / 1609.344
            if (miles >= 0.1) String.format(Locale.US, "%.2f mi", miles)
            else "${(meters * 3.28084).toInt()} ft"
        }
    }

    fun distanceUnit(large: Boolean = true): String = when (preference) {
        UnitPreference.METRIC -> if (large) "km" else "m"
        UnitPreference.IMPERIAL -> if (large) "mi" else "ft"
    }

    fun convertDistance(meters: Double, toLarge: Boolean = true): Double = when (preference) {
        UnitPreference.METRIC -> if (toLarge) meters / 1000 else meters
        UnitPreference.IMPERIAL -> if (toLarge) meters / 1609.344 else meters * 3.28084
    }

    // Weight
    fun formatWeight(kg: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.1f kg", kg)
        UnitPreference.IMPERIAL -> String.format(Locale.US, "%.1f lbs", kg * 2.20462)
    }

    fun weightUnit(): String = when (preference) {
        UnitPreference.METRIC -> "kg"
        UnitPreference.IMPERIAL -> "lbs"
    }

    fun convertWeight(kg: Double): Double = when (preference) {
        UnitPreference.METRIC -> kg
        UnitPreference.IMPERIAL -> kg * 2.20462
    }

    // Height
    fun formatHeight(meters: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.1f cm", meters * 100)
        UnitPreference.IMPERIAL -> {
            val totalInches = meters * 39.3701
            val feet = (totalInches / 12).toInt()
            val inches = (totalInches % 12).toInt()
            "$feet'$inches\""
        }
    }

    fun heightUnit(): String = when (preference) {
        UnitPreference.METRIC -> "cm"
        UnitPreference.IMPERIAL -> "ft/in"
    }

    fun convertHeight(meters: Double): Double = when (preference) {
        UnitPreference.METRIC -> meters * 100 // to cm
        UnitPreference.IMPERIAL -> meters * 39.3701 // to inches
    }

    // Temperature
    fun formatTemperature(celsius: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.1f\u00B0C", celsius)
        UnitPreference.IMPERIAL -> String.format(Locale.US, "%.1f\u00B0F", celsius * 9.0 / 5.0 + 32)
    }

    fun temperatureUnit(): String = when (preference) {
        UnitPreference.METRIC -> "\u00B0C"
        UnitPreference.IMPERIAL -> "\u00B0F"
    }

    fun convertTemperature(celsius: Double): Double = when (preference) {
        UnitPreference.METRIC -> celsius
        UnitPreference.IMPERIAL -> celsius * 9.0 / 5.0 + 32
    }

    // Speed
    fun formatSpeed(metersPerSecond: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.1f km/h", metersPerSecond * 3.6)
        UnitPreference.IMPERIAL -> String.format(Locale.US, "%.1f mph", metersPerSecond * 2.23694)
    }

    fun speedUnit(): String = when (preference) {
        UnitPreference.METRIC -> "km/h"
        UnitPreference.IMPERIAL -> "mph"
    }

    // Length (waist, etc.)
    fun formatLength(meters: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.1f cm", meters * 100)
        UnitPreference.IMPERIAL -> String.format(Locale.US, "%.1f in", meters * 39.3701)
    }

    fun lengthUnit(): String = when (preference) {
        UnitPreference.METRIC -> "cm"
        UnitPreference.IMPERIAL -> "in"
    }

    // Volume (water)
    fun formatVolume(liters: Double): String = when (preference) {
        UnitPreference.METRIC -> String.format(Locale.US, "%.2f L", liters)
        UnitPreference.IMPERIAL -> String.format(Locale.US, "%.1f oz", liters * 33.814)
    }

    fun volumeUnit(): String = when (preference) {
        UnitPreference.METRIC -> "L"
        UnitPreference.IMPERIAL -> "oz"
    }

    fun convertVolume(liters: Double): Double = when (preference) {
        UnitPreference.METRIC -> liters
        UnitPreference.IMPERIAL -> liters * 33.814
    }
}
