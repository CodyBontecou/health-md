package com.healthmd.rawchanges

import com.networknt.schema.Schema
import com.networknt.schema.SchemaLocation
import com.networknt.schema.SchemaRegistry
import com.networknt.schema.SpecificationVersion
import java.io.File

/** Validate the published contracts, including relative refs, without fetching mutable remote bytes. */
internal class RawChangesSchemaValidation(schemaDirectory: File) {
    // networknt 3.x fetches nothing remote unless fetchRemoteResources() is enabled, so an
    // unknown URI fails closed instead of reaching the network.
    private val registry = SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12) { builder ->
        builder.schemas(mapOf(
            ARCHIVE_SCHEMA_ID to File(schemaDirectory, "healthmd.raw_changes.v1.schema.json").readText(),
            RECORD_SCHEMA_ID to File(schemaDirectory, "healthmd.raw_record.v1.schema.json").readText(),
        ))
    }

    fun loadSchema(): Schema = load(ARCHIVE_SCHEMA_ID)

    /** One `$defs` entry of the archive or record schema, resolved through the same offline registry. */
    fun loadDefinition(record: Boolean, name: String): Schema =
        load("${if (record) RECORD_SCHEMA_ID else ARCHIVE_SCHEMA_ID}#/\$defs/$name")

    private fun load(location: String): Schema = registry.getSchema(SchemaLocation.of(location)).also {
        // getSchema's best-effort preload suppresses resolution failures. Require complete
        // reference initialization even for archives with no events, and propagate failures.
        it.initializeValidators()
    }

    private companion object {
        const val ARCHIVE_SCHEMA_ID = "https://health.md/schemas/healthmd.raw_changes.v1.schema.json"
        const val RECORD_SCHEMA_ID = "https://health.md/schemas/healthmd.raw_record.v1.schema.json"
    }
}
