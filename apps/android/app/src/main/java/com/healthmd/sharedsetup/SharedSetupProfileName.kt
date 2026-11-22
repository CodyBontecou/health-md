package com.healthmd.sharedsetup

/** Shared Setup v2 names use scalar equality, even when the spellings are canonically equivalent. */
internal object SharedSetupProfileName {
    private val folds = SHARED_SETUP_CASE_FOLD.trim().split(Regex("\\s+")).associate { row ->
        val (scalar, mapping) = row.split(':', limit = 2)
        scalar.toInt(16) to mapping.split('.').map { it.toInt(16) }
    }

    fun trim(value: String): String = value.trim {
        it == ' ' || it in '\u0009'..'\u000d' || it in '\u001c'..'\u001f' ||
            it in "\u0085\u00a0\u1680\u2028\u2029\u202f\u205f\u3000" || it in '\u2000'..'\u200a'
    }

    fun isValid(value: String): Boolean =
        value.isNotEmpty() && value == trim(value) && value.codePointCount(0, value.length) <= 256 &&
            value.none { it < ' ' || it in '\u007f'..'\u009f' || it in "\u2028\u2029" }

    fun key(value: String): String = buildString {
        trim(value).codePoints().forEach { scalar ->
            val replacement = folds[scalar]
            if (replacement == null) appendCodePoint(scalar)
            else replacement.forEach { appendCodePoint(it) }
        }
    }

    fun unique(base: String, existingNames: List<String>): String {
        val taken = existingNames.map(::key).toSet()
        var name = base
        var suffix = 2
        while (key(name) in taken) name = "$base ${suffix++}"
        return name
    }
}
