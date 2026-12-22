package com.healthmd.localization

import java.io.File

/**
 * The Android locales that ship translations (`values-<locale>/strings.xml`).
 *
 * [complete] locales must translate every resource; the localization tests hold them to that.
 * Any other locale folder is still being filled in by the nightly i18n train, which adds a
 * language a few thousand strings per night (and leaves some resources, such as `<plurals>`,
 * for later). Its missing resources fall back to English, so the tests accept a partial
 * locale, but whatever it has must match the canonical resources: no unknown names, the same
 * placeholders. Add a locale to [complete] once it translates every resource.
 */
internal object TranslationLocales {
    val complete = listOf(
        "ar", "bn", "de", "es", "fr", "hi", "it", "ja", "kk", "ko",
        "nl", "b+pa+Guru", "pt-rBR", "ro", "ru", "uk", "b+zh+Hans",
    )

    /** Every locale with a `strings.xml`, complete or not. */
    fun declared(resourceRoot: File): List<String> = resourceRoot.listFiles().orEmpty()
        .filter { it.isDirectory && it.name.startsWith("values-") && File(it, "strings.xml").isFile }
        .map { it.name.removePrefix("values-") }
        .sorted()

    /** Locales the i18n train is still filling in. */
    fun inProgress(resourceRoot: File): List<String> = declared(resourceRoot) - complete.toSet()

    fun isComplete(locale: String): Boolean = locale in complete
}
