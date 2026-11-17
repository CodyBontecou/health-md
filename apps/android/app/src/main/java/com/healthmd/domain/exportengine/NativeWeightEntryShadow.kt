package com.healthmd.domain.exportengine

/** Already-rendered native weight entry. No YAML parser, exporter, destination or identity is exposed. */
internal class NativeWeightEntryShadow(val relativePath: String, content: ByteArray) {
    private val storedContent = content.copyOf()
    val content: ByteArray get() = storedContent.copyOf()
}
