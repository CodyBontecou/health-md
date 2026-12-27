package com.healthmd.domain.model

import kotlinx.serialization.Serializable

@Serializable
enum class ExportFormat(val fileExtension: String) {
    MARKDOWN("md"),
    OBSIDIAN_BASES("md"),
    JSON("json"),
    CSV("csv");

    /** Fixed folder used by "Format folders"; spelling matches Apple `ExportFormat.formatFolderName`. */
    val formatFolderName: String
        get() = when (this) {
            MARKDOWN -> "Markdown"
            OBSIDIAN_BASES -> "Bases"
            JSON -> "JSON"
            CSV -> "CSV"
        }
}

@Serializable
enum class WriteMode {
    OVERWRITE,
    APPEND,
    UPDATE,
}
