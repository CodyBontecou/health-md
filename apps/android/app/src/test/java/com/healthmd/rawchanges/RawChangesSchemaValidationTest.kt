package com.healthmd.rawchanges

import tools.jackson.databind.json.JsonMapper
import tools.jackson.databind.node.ObjectNode
import com.google.common.truth.Truth.assertThat
import com.networknt.schema.SchemaException
import java.io.File
import java.io.FileNotFoundException
import java.net.ServerSocket
import kotlin.concurrent.thread
import org.junit.Assert.assertThrows
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class RawChangesSchemaValidationTest {
    @get:Rule val temporary = TemporaryFolder()

    @Test(timeout = 5_000) fun unexpectedExternalReferencesFailClosedEvenBeforeValidatingEvents() {
        val published = schemaDirectory()
        val references = listOf(
            "healthmd.raw_record.v1.schema.json?unexpected",
            "https://health.md/schemas/unrecognized.schema.json",
            "https://unavailable-schema.invalid/raw-record.schema.json",
        )
        references.forEach { reference ->
            val directory = temporary.newFolder()
            File(published, "healthmd.raw_record.v1.schema.json")
                .copyTo(File(directory, "healthmd.raw_record.v1.schema.json"))
            val root = JsonMapper().readTree(File(published, "healthmd.raw_changes.v1.schema.json")) as ObjectNode
            (root.at("/\$defs/upsertion/properties/record") as ObjectNode).put("\$ref", reference)
            File(directory, "healthmd.raw_changes.v1.schema.json").writeText(root.toString())

            val failure = assertThrows(SchemaException::class.java) {
                RawChangesSchemaValidation(directory).loadSchema()
            }
            assertThat(failure.message).contains(reference)
        }
    }

    @Test(timeout = 5_000) fun missingPinnedRecordSchemaFailsWithoutRemoteFallback() {
        val directory = temporary.newFolder()
        File(schemaDirectory(), "healthmd.raw_changes.v1.schema.json")
            .copyTo(File(directory, "healthmd.raw_changes.v1.schema.json"))

        assertThrows(FileNotFoundException::class.java) {
            RawChangesSchemaValidation(directory).loadSchema()
        }
    }

    @Test(timeout = 10_000) fun remoteReferenceFailsClosedWithoutOpeningAConnection() {
        ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress()).use { server ->
            server.soTimeout = 1_000
            var connected = false
            val listener = thread { connected = runCatching { server.accept().close() }.isSuccess }
            val reference = "http://127.0.0.1:${server.localPort}/remote.schema.json"
            val directory = temporary.newFolder()
            File(schemaDirectory(), "healthmd.raw_record.v1.schema.json")
                .copyTo(File(directory, "healthmd.raw_record.v1.schema.json"))
            val root = JsonMapper().readTree(File(schemaDirectory(), "healthmd.raw_changes.v1.schema.json")) as ObjectNode
            (root.at("/\$defs/upsertion/properties/record") as ObjectNode).put("\$ref", reference)
            File(directory, "healthmd.raw_changes.v1.schema.json").writeText(root.toString())

            assertThrows(SchemaException::class.java) { RawChangesSchemaValidation(directory).loadSchema() }
            listener.join()
            assertThat(connected).isFalse()
        }
    }

    @Test fun localSchemasAcceptValidValuesAndRejectInvalidOnesWithKeywordAndLocation() {
        val validation = RawChangesSchemaValidation(schemaDirectory())
        val validHash = "0123456789abcdef".repeat(4)
        val mapper = JsonMapper()
        for (record in listOf(false, true)) {
            val sha256 = validation.loadDefinition(record, "sha256")
            assertThat(sha256.validate(mapper.readTree("\"$validHash\""))).isEmpty()
            val badHash = sha256.validate(mapper.readTree("\"${validHash.uppercase()}\""))
            assertThat(badHash.map { it.keyword }).containsExactly("pattern")

            val instant = validation.loadDefinition(record, "instant")
            val valid = """{"epochSecond":1,"nano":999999999,"epochSecondExact":"1"}"""
            assertThat(instant.validate(mapper.readTree(valid))).isEmpty()
            val tooLarge = instant.validate(mapper.readTree(valid.replace("999999999", "1000000000")))
            assertThat(tooLarge.map { it.keyword }).containsExactly("maximum")
            assertThat(tooLarge.single().instanceLocation.toString()).endsWith("nano")
            val badExact = instant.validate(mapper.readTree(valid.replace("\"1\"}", "\"01\"}")))
            assertThat(badExact.map { it.keyword }).containsExactly("pattern")
        }
    }

    private fun schemaDirectory(): File {
        var directory: File? = File(requireNotNull(System.getProperty("user.dir"))).absoluteFile
        while (directory != null) {
            File(directory, "docs/export-contract/schemas").takeIf(File::isDirectory)?.let { return it }
            directory = directory.parentFile
        }
        error("Could not locate the published raw-changes schemas")
    }
}
