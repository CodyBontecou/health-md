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

    fun loadSchema(): Schema = registry.getSchema(SchemaLocation.of(ARCHIVE_SCHEMA_ID)).also {
        // getSchema's best-effort preload suppresses resolution failures. Require complete
        // reference initialization even for archives with no events, and propagate failures.
        it.initializeValidators()
    }

    private companion object {
        const val ARCHIVE_SCHEMA_ID = "https://health.md/schemas/healthmd.raw_changes.v1.schema.json"
        const val RECORD_SCHEMA_ID = "https://health.md/schemas/healthmd.raw_record.v1.schema.json"
    }
}
