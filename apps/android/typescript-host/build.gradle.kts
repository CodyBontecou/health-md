import java.security.MessageDigest
import org.gradle.api.artifacts.component.ModuleComponentIdentifier
import org.gradle.api.artifacts.type.ArtifactTypeDefinition.ARTIFACT_TYPE_ATTRIBUTE

plugins {
    alias(libs.plugins.android.library)
}

// Read-only migration host; it does not select an export engine or replace the incumbent.
// Keep these versions paired: Hermes is the runtime shipped by React Native 0.86.3.
val typescriptPackage = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
val registryBundle = typescriptPackage.file("dist/registry-host.js")
val buildRegistryBundle = tasks.register<Exec>("buildHealthMdRegistryBundle") {
    workingDir(typescriptPackage)
    inputs.files(fileTree(typescriptPackage) {
        include("src/**", "scripts/**", "inputs/**", "package.json", "package-lock.json", "tsconfig.json")
        exclude("node_modules/**", "dist/**")
    })
    inputs.dir(rootProject.layout.projectDirectory.dir(
        "../../packages/healthmd-core-rust/crates/healthmd-core/registry",
    ))
    inputs.file(rootProject.layout.projectDirectory.file(
        "../cli/crates/healthmd-mcp/assets/mcp-tools-v1.json",
    ))
    inputs.file(rootProject.layout.projectDirectory.file(
        "../../packages/contracts/shared-setup/v2/default-case-folding-16.0.0.txt",
    ))
    // Coexistence provenance guards read these owners during check:generated. Native builds
    // must invalidate on owner drift even when TypeScript source itself is unchanged.
    for (ownerWorkspace in listOf("../../packages/healthmd-core-rust", "../cli")) {
        inputs.files(fileTree(rootProject.layout.projectDirectory.dir(ownerWorkspace)) {
            include("Cargo.toml", "Cargo.lock", "rust-toolchain.toml", "crates/**/Cargo.toml", "crates/**/src/**")
        })
    }
    outputs.dir(typescriptPackage.dir("dist"))
    outputs.file(typescriptPackage.file("build/shared-setup-host-conformance/shared-setup-candidate-host.js"))
    outputs.file(typescriptPackage.file("build/shared-setup-host-conformance/shared-setup-preview-host.js"))
    outputs.file(typescriptPackage.file("build/profile-overlap-host-conformance/profile-overlap-host.js"))
    outputs.file(typescriptPackage.file("build/automation-composer-draft-host-conformance/automation-composer-draft-host.js"))
    outputs.file(typescriptPackage.file("build/archive-endpoint-attention-host-conformance/archive-endpoint-attention-host.js"))
    outputs.file(typescriptPackage.file("build/android-raw-integrity-host-conformance/android-raw-integrity-host.js"))
    inputs.file(typescriptPackage.file("tests/fixtures/automation-sentence-native-v1.json"))
    inputs.file(typescriptPackage.file("tests/fixtures/automation-output-choices-native-v1.json"))
    inputs.file(typescriptPackage.file("tests/fixtures/automation-range-native-v1.json"))
    outputs.file(typescriptPackage.file("build/automation-sentence-host-conformance/automation-sentence-host.js"))
    // Dependencies must already be installed with frozen npm ci. Never install from a native build.
    commandLine("npm", "run", "build")
}
val registryGlue = layout.projectDirectory.file("src/main/js/registry-native-glue.js")
val registryAssets = layout.buildDirectory.dir("generated/registry-assets")
val packageRegistryBundle = tasks.register("packageHealthMdRegistryBundle") {
    dependsOn(buildRegistryBundle)
    inputs.file(registryBundle)
    inputs.file(registryGlue)
    outputs.dir(registryAssets)
    doLast {
        check(registryBundle.asFile.isFile) {
            "Build packages/healthmd-typescript before packaging the registry host"
        }
        val destination = registryAssets.get().file("healthmd-registry.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(
            registryBundle.asFile.readBytes() + byteArrayOf(10) + registryGlue.asFile.readBytes(),
        )
    }
}

// Separate ephemeral daily-shadow asset; never substitutes the registry or incumbent exporter.
val dailyShadowBundle = typescriptPackage.file("dist/daily-shadow-host.js")
val dailyShadowGlue = layout.projectDirectory.file("src/main/js/daily-shadow-native-glue.js")
val dailyShadowAssets = layout.buildDirectory.dir("generated/daily-shadow-assets")
val packageDailyShadowBundle = tasks.register("packageHealthMdDailyShadowBundle") {
    dependsOn(buildRegistryBundle)
    inputs.file(dailyShadowBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(dailyShadowAssets)
    doLast {
        check(dailyShadowBundle.asFile.isFile) { "Build the daily-shadow package before native packaging" }
        val destination = dailyShadowAssets.get().file("healthmd-daily-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(dailyShadowBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}
val v5FourFormatBundle = typescriptPackage.file("dist/v5-four-format-shadow-host.js")
val v5FourFormatAssets = layout.buildDirectory.dir("generated/v5-four-format-shadow-assets")
val packageV5FourFormatShadow = tasks.register("packageV5FourFormatShadow") {
    dependsOn(buildRegistryBundle)
    inputs.file(v5FourFormatBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v5FourFormatAssets)
    doLast {
        val destination = v5FourFormatAssets.get().file("healthmd-v5-four-format-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v5FourFormatBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val v5RichPairBundle = typescriptPackage.file("dist/v5-rich-pair-shadow-host.js")
val v5RichPairAssets = layout.buildDirectory.dir("generated/v5-rich-pair-shadow-assets")
val packageV5RichPairShadow = tasks.register("packageV5RichPairShadow") {
    dependsOn(buildRegistryBundle)
    inputs.file(v5RichPairBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v5RichPairAssets)
    doLast {
        val destination = v5RichPairAssets.get().file("healthmd-v5-rich-pair-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v5RichPairBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val v5RichJsonBundle = typescriptPackage.file("dist/v5-rich-json-shadow-host.js")
val v5RichJsonAssets = layout.buildDirectory.dir("generated/v5-rich-json-shadow-assets")
val packageV5RichJsonShadow = tasks.register("packageV5RichJsonShadow") {
    dependsOn(buildRegistryBundle)
    inputs.file(v5RichJsonBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v5RichJsonAssets)
    doLast {
        val destination = v5RichJsonAssets.get().file("healthmd-v5-rich-json-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v5RichJsonBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val v5RichCsvBundle = typescriptPackage.file("dist/v5-rich-csv-shadow-host.js")
val v5RichCsvAssets = layout.buildDirectory.dir("generated/v5-rich-csv-shadow-assets")
val packageV5RichCsvShadow = tasks.register("packageV5RichCsvShadow") {
    dependsOn(buildRegistryBundle)
    inputs.file(v5RichCsvBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v5RichCsvAssets)
    doLast {
        val destination = v5RichCsvAssets.get().file("healthmd-v5-rich-csv-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v5RichCsvBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val v5CapturedBundle = typescriptPackage.file("dist/v5-captured-shadow-host.js")
val v5CapturedAssets = layout.buildDirectory.dir("generated/v5-captured-shadow-assets")
val packageV5CapturedShadow = tasks.register("packageV5CapturedShadow") {
    dependsOn(buildRegistryBundle)
    inputs.file(v5CapturedBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v5CapturedAssets)
    doLast {
        val destination = v5CapturedAssets.get().file("healthmd-v5-captured-shadow.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v5CapturedBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val v7BodyPreviewBundle = typescriptPackage.file("dist/v7-body-preview-host.js")
val v7BodyPreviewAssets = layout.buildDirectory.dir("generated/v7-body-preview-assets")
val packageV7BodyPreview = tasks.register("packageV7BodyPreview") {
    dependsOn(buildRegistryBundle)
    inputs.file(v7BodyPreviewBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(v7BodyPreviewAssets)
    doLast {
        val destination = v7BodyPreviewAssets.get().file("healthmd-v7-body-preview.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(v7BodyPreviewBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

val syntheticSetupPreview = providers.gradleProperty("healthmd.syntheticSharedSetupPreview").orNull == "true"
val syntheticAutomationSentence = providers.gradleProperty("healthmd.syntheticAutomationSentence").orNull == "true"
val syntheticAutomationSentenceUi = providers.gradleProperty("healthmd.syntheticAutomationSentenceUi").orNull == "true"
require(!(syntheticAutomationSentence && syntheticAutomationSentenceUi)) { "Choose one automation sentence test package" }
val syntheticAutomationSentenceSurface = providers.gradleProperty("healthmd.syntheticAutomationSentenceSurface")
    .map(String::toBooleanStrict).getOrElse(false)
val setupPreviewBundle = typescriptPackage.file("build/shared-setup-host-conformance/shared-setup-preview-host.js")
val setupPreviewAssets = layout.buildDirectory.dir("generated/synthetic-setup-preview-assets")
val packageSetupPreview = tasks.register("packageSyntheticSharedSetupPreview") {
    dependsOn(buildRegistryBundle)
    inputs.file(setupPreviewBundle)
    inputs.file(dailyShadowGlue)
    outputs.dir(setupPreviewAssets)
    doLast {
        val destination = setupPreviewAssets.get().file("healthmd-shared-setup-preview.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(setupPreviewBundle.asFile.readBytes() + byteArrayOf(10) + dailyShadowGlue.asFile.readBytes())
    }
}

android {
    namespace = "com.healthmd.typescripthost"
    compileSdk = 36
    if (syntheticAutomationSentenceUi || syntheticAutomationSentenceSurface) ndkVersion = "27.1.12297006"
    defaultConfig {
        minSdk = 28
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        if (syntheticAutomationSentence) testApplicationId = "com.healthmd.typescripthost.sentencefixture.test"
        if (syntheticAutomationSentenceUi) testApplicationId = "com.healthmd.typescripthost.sentenceuifixture.test"
        manifestPlaceholders["automationSentenceUiEnabled"] = syntheticAutomationSentenceUi.toString()
        consumerProguardFiles("consumer-rules.pro")
    }
    sourceSets.getByName("main").assets.srcDir(registryAssets)
    sourceSets.getByName("main").assets.srcDir(dailyShadowAssets)
    sourceSets.getByName("debug").assets.srcDir(v5FourFormatAssets)
    sourceSets.getByName("debug").assets.srcDir(v5RichPairAssets)
    sourceSets.getByName("debug").assets.srcDir(v5RichJsonAssets)
    sourceSets.getByName("debug").assets.srcDir(v5RichCsvAssets)
    sourceSets.getByName("debug").assets.srcDir(v5CapturedAssets)
    sourceSets.getByName("debug").assets.srcDir(v7BodyPreviewAssets)
    if (syntheticSetupPreview) sourceSets.getByName("debug").assets.srcDir(setupPreviewAssets)
    sourceSets.getByName("androidTest").assets.srcDir(layout.buildDirectory.dir("generated/registry-runtime-test-assets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
tasks.matching { it.name == "mergeDebugAssets" }.configureEach {
    dependsOn(packageV5FourFormatShadow, packageV5RichPairShadow, packageV5RichJsonShadow, packageV5RichCsvShadow,
        packageV5CapturedShadow, packageV7BodyPreview)
}
if (syntheticSetupPreview) tasks.matching { it.name == "mergeDebugAssets" }.configureEach { dependsOn(packageSetupPreview) }

tasks.named("preBuild").configure { dependsOn(packageRegistryBundle, packageDailyShadowBundle) }

dependencies {
    implementation("com.facebook.react:react-android:0.86.3")
    implementation("com.facebook.hermes:hermes-android:250829098.0.17")
    testImplementation(libs.junit)
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.androidx.test.ext)
    androidTestImplementation(libs.androidx.test.runner)
}

val registryOracleFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/registry-oracle-v1.json",
)
val registryRuntimeTestAssets = layout.buildDirectory.dir("generated/registry-runtime-test-assets")
val packageRegistryRuntimeFixture = tasks.register("packageRegistryRuntimeFixture") {
    inputs.file(registryOracleFixture)
    outputs.dir(registryRuntimeTestAssets)
    doLast {
        val bytes = registryOracleFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(digest == "9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217") {
            "The immutable registry oracle corpus changed"
        }
        val destination = registryRuntimeTestAssets.get().file("registry-oracle-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageRegistryRuntimeFixture)
}

val sentenceBundle = typescriptPackage.file("build/automation-sentence-host-conformance/automation-sentence-host.js")
val sentenceFixture = typescriptPackage.file("tests/fixtures/automation-sentence-native-v1.json")
val outputChoicesFixture = typescriptPackage.file("tests/fixtures/automation-output-choices-native-v1.json")
val rangeFixture = typescriptPackage.file("tests/fixtures/automation-range-native-v1.json")
val sentenceEntry = layout.projectDirectory.file("src/androidTest/js/automation-sentence-entry.js")
val sentenceTestAssets = layout.buildDirectory.dir("generated/automation-sentence-test-assets")
if (syntheticAutomationSentence) android.sourceSets.getByName("androidTest").assets.srcDir(sentenceTestAssets)
val packageAutomationSentence = tasks.register("packageAutomationSentence") {
    dependsOn(buildRegistryBundle)
    inputs.files(sentenceBundle, sentenceFixture, outputChoicesFixture, rangeFixture, sentenceEntry, dailyShadowGlue)
    outputs.dir(sentenceTestAssets)
    doLast {
        val directory = sentenceTestAssets.get().asFile
        directory.mkdirs()
        sentenceFixture.asFile.copyTo(directory.resolve(sentenceFixture.asFile.name), overwrite = true)
        outputChoicesFixture.asFile.copyTo(directory.resolve(outputChoicesFixture.asFile.name), overwrite = true)
        rangeFixture.asFile.copyTo(directory.resolve(rangeFixture.asFile.name), overwrite = true)
        directory.resolve("healthmd-automation-sentence.android.js").writeBytes(
            listOf(sentenceBundle, sentenceEntry, dailyShadowGlue)
                .joinToString("\n") { it.asFile.readText(Charsets.UTF_8) }.toByteArray(Charsets.UTF_8),
        )
    }
}
if (syntheticAutomationSentence) tasks.matching { it.name == "mergeDebugAndroidTestAssets" }.configureEach {
    dependsOn(packageAutomationSentence)
}

if (syntheticAutomationSentenceUi) {
    val runtime = rootProject.layout.projectDirectory.dir("../apple/typescript-runtime")
    val surfaceAssets = layout.buildDirectory.dir("generated/automation-sentence-ui-test-assets")
    val timingFixture = typescriptPackage.file("tests/fixtures/automation-timing-native-v1.json")
    val bundleSurface = tasks.register<Exec>("bundleAutomationSentenceUi") {
        dependsOn(buildRegistryBundle)
        workingDir(runtime)
        inputs.files(fileTree(runtime) { include("fixtures/**", "*.cjs", "package*.json", "tsconfig.fixture.json") })
        inputs.files(fileTree(typescriptPackage) {
            include("mobile/**", "src/operations/internal/automation-sentence.ts",
                "src/operations/internal/automation-output-choices.ts",
                "src/operations/internal/automation-range-presentation.ts",
                "src/operations/internal/automation-timing-presentation.ts",
                "tests/fixtures/automation-sentence-native-v1.json", "tests/fixtures/automation-output-choices-native-v1.json",
                "tests/fixtures/automation-range-native-v1.json", "tests/fixtures/automation-timing-native-v1.json")
        })
        outputs.dir(surfaceAssets)
        doFirst {
            val directory = surfaceAssets.get().asFile
            directory.mkdirs()
            sentenceFixture.asFile.copyTo(directory.resolve(sentenceFixture.asFile.name), overwrite = true)
            outputChoicesFixture.asFile.copyTo(directory.resolve(outputChoicesFixture.asFile.name), overwrite = true)
            rangeFixture.asFile.copyTo(directory.resolve(rangeFixture.asFile.name), overwrite = true)
            timingFixture.asFile.copyTo(directory.resolve(timingFixture.asFile.name), overwrite = true)
        }
        commandLine("npm", "run", "bundle:sentence-fixture", "--", "--platform", "android", "--out",
            surfaceAssets.get().file("healthmd-automation-sentence-ui.android.js").asFile.absolutePath)
    }
    android.sourceSets.getByName("androidTest").assets.srcDir(surfaceAssets)
    tasks.matching { it.name == "mergeDebugAndroidTestAssets" }.configureEach { dependsOn(bundleSurface) }
}

if (syntheticAutomationSentenceUi || syntheticAutomationSentenceSurface) {
    val rnPrefab = providers.provider {
        configurations.getByName("debugRuntimeClasspath").incoming.artifactView {
            attributes.attribute(ARTIFACT_TYPE_ATTRIBUTE, "android-exploded-aar")
            componentFilter { component ->
                component is ModuleComponentIdentifier && (
                    component.group == "com.facebook.react" && component.module == "react-android" ||
                        component.group == "com.facebook.fbjni" && component.module == "fbjni"
                    )
            }
        }.files
    }
    val abi = providers.gradleProperty("healthmd.ciAbi").orElse("arm64-v8a").get()
    val triple = when (abi) {
        "arm64-v8a" -> "aarch64-linux-android"
        "x86_64" -> "x86_64-linux-android"
        else -> error("Unsupported sentence fixture ABI")
    }
    val ndk = androidComponents.sdkComponents.ndkDirectory
    val source = layout.projectDirectory.file("src/androidTest/cpp/AutomationSentenceFixtureOnLoad.cpp")
    val jni = layout.buildDirectory.dir("generated/automation-sentence-ui-test-jni")
    val library = jni.map { it.file("$abi/libhealthmd_sentence_fixture.so") }
    val linkBootstrap = tasks.register<Exec>("linkAutomationSentenceUiBootstrap") {
        inputs.files(rnPrefab)
        inputs.file(source)
        inputs.property("abi", abi)
        inputs.file(ndk.map { it.file("source.properties") })
        outputs.file(library)
        doFirst {
            val prefab = rnPrefab.get().files.map { it.resolve("prefab/modules") }
            val react = prefab.single { it.resolve("reactnative").isDirectory }
            val jniHeaders = prefab.single { it.resolve("fbjni").isDirectory }.resolve("fbjni")
            val rn = react.resolve("reactnative")
            val compiler = ndk.get().dir("toolchains/llvm/prebuilt").asFile
                .listFiles()!!.single { it.isDirectory }.resolve("bin/clang++")
            val destination = library.get().asFile
            destination.parentFile.mkdirs()
            commandLine(compiler, "--target=${triple}28", "-std=c++20", "-shared", "-fPIC", "-O2",
                "-DFOLLY_NO_CONFIG=1", "-DRN_SERIALIZABLE_STATE",
                "-Wl,--no-undefined", "-Wl,-soname,libhealthmd_sentence_fixture.so",
                "-I${rn.resolve("include")}", "-I${react.resolve("jsi/include")}", "-I${jniHeaders.resolve("include")}",
                source.asFile, rn.resolve("libs/android.$abi/libreactnative.so"),
                jniHeaders.resolve("libs/android.$abi/libfbjni.so"), "-o", destination)
        }
    }
    if (syntheticAutomationSentenceUi) {
        android.sourceSets.getByName("androidTest").jniLibs.srcDir(jni)
        tasks.matching { it.name == "mergeDebugAndroidTestJniLibFolders" }.configureEach { dependsOn(linkBootstrap) }
    }
}

val dailyShadowFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/android-frozen-native-capture-v1.json",
)
val dailyShadowTestAssets = layout.buildDirectory.dir("generated/daily-shadow-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(dailyShadowTestAssets)
val packageDailyShadowRuntimeFixture = tasks.register("packageDailyShadowRuntimeFixture") {
    inputs.file(dailyShadowFixture)
    outputs.dir(dailyShadowTestAssets)
    doLast {
        val bytes = dailyShadowFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(digest == "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92") { "Immutable Kotlin captured daily-shadow fixture changed" }
        val destination = dailyShadowTestAssets.get().file("android-frozen-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageDailyShadowRuntimeFixture)
}

// Separately selectable API probe. Packaging does not authorize running the expanded corpus.
val apiShadowFixtureDirectory = typescriptPackage.dir("tests/fixtures")
val apiShadowFixtures = listOf(
    Triple(apiShadowFixtureDirectory.file("android-frozen-api-native-capture-v1.json"),
        138816, "421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e"),
    Triple(apiShadowFixtureDirectory.file("android-frozen-berlin-api-native-capture-v1.json"),
        58663, "f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0"),
)
val apiShadowTestAssets = layout.buildDirectory.dir("generated/api-shadow-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(apiShadowTestAssets)
val packageApiShadowRuntimeFixture = tasks.register("packageApiShadowRuntimeFixture") {
    inputs.files(apiShadowFixtures.map { it.first })
    outputs.dir(apiShadowTestAssets)
    doLast {
        for ((fixture, byteCount, expectedDigest) in apiShadowFixtures) {
            val source = fixture.asFile
            val bytes = source.readBytes()
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
                .joinToString("") { "%02x".format(it.toInt() and 0xff) }
            check(bytes.size == byteCount && digest == expectedDigest) {
                "Immutable native API capture fixture changed: ${source.name}"
            }
            val destination = apiShadowTestAssets.get().file(source.name).asFile
            destination.parentFile.mkdirs()
            destination.writeBytes(bytes)
        }
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageApiShadowRuntimeFixture)
}

// Failure-only API corpus has a separate runtime permission gate.
val apiFailureFixtures = listOf(
    Triple(apiShadowFixtureDirectory.file("android-frozen-api-failure-native-capture-v1.json"),
        106240, "2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572"),
    Triple(apiShadowFixtureDirectory.file("android-frozen-api-device-locked-native-capture-v1.json"),
        23770, "7fd3b19c1c2bd705e543af9e12f46572eec704457b83ed4f46c4277d6b841af7"),
)
val apiFailureTestAssets = layout.buildDirectory.dir("generated/api-failure-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(apiFailureTestAssets)
val packageApiFailureRuntimeFixture = tasks.register("packageApiFailureRuntimeFixture") {
    inputs.files(apiFailureFixtures.map { it.first })
    outputs.dir(apiFailureTestAssets)
    doLast {
        for ((fixture, byteCount, expectedDigest) in apiFailureFixtures) {
            val source = fixture.asFile
            val bytes = source.readBytes()
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
                .joinToString("") { "%02x".format(it.toInt() and 0xff) }
            check(bytes.size == byteCount && digest == expectedDigest) {
                "Immutable failure-only native API fixture changed: ${source.name}"
            }
            val destination = apiFailureTestAssets.get().file(source.name).asFile
            destination.parentFile.mkdirs()
            destination.writeBytes(bytes)
        }
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageApiFailureRuntimeFixture)
}

// Mixed API corpus remains a separate, explicitly selected runtime permission gate.
val mixedApiFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/android-frozen-mixed-api-native-capture-v1.json",
)
val mixedApiTestAssets = layout.buildDirectory.dir("generated/mixed-api-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(mixedApiTestAssets)
val packageMixedApiRuntimeFixture = tasks.register("packageMixedApiRuntimeFixture") {
    inputs.file(mixedApiFixture)
    outputs.dir(mixedApiTestAssets)
    doLast {
        val bytes = mixedApiFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 657297 && digest == "683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b") {
            "Immutable mixed native API fixture changed"
        }
        val destination = mixedApiTestAssets.get().file("android-frozen-mixed-api-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageMixedApiRuntimeFixture)
}

// Two successful days remain a separate explicitly selected synthetic runtime permission gate.
val twoSuccessApiFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/android-frozen-two-success-api-native-capture-v1.json",
)
val twoSuccessApiTestAssets = layout.buildDirectory.dir("generated/two-success-api-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(twoSuccessApiTestAssets)
val packageTwoSuccessApiRuntimeFixture = tasks.register("packageTwoSuccessApiRuntimeFixture") {
    inputs.file(twoSuccessApiFixture)
    outputs.dir(twoSuccessApiTestAssets)
    doLast {
        val bytes = twoSuccessApiFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 430604 && digest == "fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6") {
            "Immutable two-success native API fixture changed"
        }
        val destination = twoSuccessApiTestAssets.get().file("android-frozen-two-success-api-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageTwoSuccessApiRuntimeFixture)
}

// APPEND remains a separately selected synthetic test-only runtime gate.
val directAppendFixtureDirectory = typescriptPackage.dir("tests/fixtures")
val directAppendFixtures = listOf(
    Triple(directAppendFixtureDirectory.file("android-frozen-direct-append-native-capture-v1.json"),
        48433, "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f"),
    Triple(directAppendFixtureDirectory.file("android-frozen-step-detail-append-capture-v1.json"),
        8793, "c5ea61a2b2a0e36c68f560e99fa4ada871bdcd48f5c2847129ad026271b11812"),
)
val directAppendTestAssets = layout.buildDirectory.dir("generated/direct-append-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(directAppendTestAssets)
val packageDirectAppendRuntimeFixture = tasks.register("packageDirectAppendRuntimeFixture") {
    inputs.files(directAppendFixtures.map { it.first })
    outputs.dir(directAppendTestAssets)
    doLast {
        for ((fixture, byteCount, expectedDigest) in directAppendFixtures) {
            val source = fixture.asFile
            val bytes = source.readBytes()
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
                .joinToString("") { "%02x".format(it.toInt() and 0xff) }
            check(bytes.size == byteCount && digest == expectedDigest) {
                "Immutable Direct APPEND fixture changed: ${source.name}"
            }
            val destination = directAppendTestAssets.get().file(source.name).asFile
            destination.parentFile.mkdirs()
            destination.writeBytes(bytes)
        }
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageDirectAppendRuntimeFixture)
}

// Direct UPDATE remains a separately selected synthetic test-only runtime gate.
val directUpdateFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/android-frozen-direct-update-native-capture-v1.json",
)
val directUpdateTestAssets = layout.buildDirectory.dir("generated/direct-update-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(directUpdateTestAssets)
val packageDirectUpdateRuntimeFixture = tasks.register("packageDirectUpdateRuntimeFixture") {
    inputs.file(directUpdateFixture)
    outputs.dir(directUpdateTestAssets)
    doLast {
        val bytes = directUpdateFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 48613 && digest == "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588") {
            "Immutable direct Direct UPDATE native fixture changed"
        }
        val destination = directUpdateTestAssets.get().file("android-frozen-direct-update-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageDirectUpdateRuntimeFixture)
}

// Scoped Night notes use a separately selected synthetic runtime permission gate.
val scopedNightNoteFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/scoped-night-note-native-inputs-v1.json",
)
val scopedNightNoteTestAssets = layout.buildDirectory.dir("generated/scoped-night-note-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(scopedNightNoteTestAssets)
val packageScopedNightNoteRuntimeFixture = tasks.register("packageScopedNightNoteRuntimeFixture") {
    inputs.file(scopedNightNoteFixture)
    outputs.dir(scopedNightNoteTestAssets)
    doLast {
        val bytes = scopedNightNoteFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 14353 && digest == "eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5") {
            "Immutable scoped Night note native input fixture changed"
        }
        val destination = scopedNightNoteTestAssets.get().file("scoped-night-note-native-inputs-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageScopedNightNoteRuntimeFixture)
}

// Weight entries remain a separately selected synthetic test-only runtime permission gate.
val weightEntryPlannerFixture = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/android-frozen-weight-entry-native-planner-uploads-v1.json",
)
val weightEntryPlannerTestAssets = layout.buildDirectory.dir("generated/weight-entry-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(weightEntryPlannerTestAssets)
val packageWeightEntryRuntimeFixture = tasks.register("packageWeightEntryRuntimeFixture") {
    inputs.file(weightEntryPlannerFixture)
    outputs.dir(weightEntryPlannerTestAssets)
    doLast {
        val bytes = weightEntryPlannerFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 35643 && digest == "9521624a51798cf71364bb894fa0dd22e1dcd9669c0617fe61fb370c6d5f692c") {
            "Immutable native weight entry planner upload fixture changed"
        }
        val destination = weightEntryPlannerTestAssets.get().file("android-frozen-weight-entry-native-planner-uploads-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageWeightEntryRuntimeFixture)
}

// Coarse sleep is a separate synthetic library-only runtime opt-in; never an application capture.
val coarseSleepFixture = typescriptPackage.file("tests/fixtures/android-frozen-coarse-sleep-native-capture-v1.json")
val coarseSleepTestAssets = layout.buildDirectory.dir("generated/coarse-sleep-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(coarseSleepTestAssets)
val packageCoarseSleepRuntimeFixture = tasks.register("packageCoarseSleepRuntimeFixture") {
    inputs.file(coarseSleepFixture)
    outputs.dir(coarseSleepTestAssets)
    doLast {
        val bytes = coarseSleepFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 14352 && digest == "036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4") {
            "Immutable native coarse sleep planner upload fixture changed"
        }
        val destination = coarseSleepTestAssets.get().file("android-frozen-coarse-sleep-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageCoarseSleepRuntimeFixture)
}

// Workout summary is a separate synthetic library-only runtime opt-in; never an application capture.
val workoutSummaryFixture = typescriptPackage.file("tests/fixtures/android-frozen-workout-summary-native-capture-v1.json")
val workoutSummaryTestAssets = layout.buildDirectory.dir("generated/workout-summary-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(workoutSummaryTestAssets)
val packageWorkoutSummaryRuntimeFixture = tasks.register("packageWorkoutSummaryRuntimeFixture") {
    inputs.file(workoutSummaryFixture)
    outputs.dir(workoutSummaryTestAssets)
    doLast {
        val bytes = workoutSummaryFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 16280 && digest == "5ab63924947bb21c35616f97c68b70273a84552f572b2bfe5697997057b82ba2") {
            "Immutable native workout summary planner upload fixture changed"
        }
        val destination = workoutSummaryTestAssets.get().file("android-frozen-workout-summary-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageWorkoutSummaryRuntimeFixture)
}

// Explicit untimed UTC/Los Angeles contexts are a separate synthetic runtime permission scope.
val nonUtcLocalFixture = typescriptPackage.file("tests/fixtures/android-frozen-nonautc-local-native-capture-v1.json")
val nonUtcLocalTestAssets = layout.buildDirectory.dir("generated/nonutc-local-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(nonUtcLocalTestAssets)
val packageNonUtcLocalRuntimeFixture = tasks.register("packageNonUtcLocalRuntimeFixture") {
    inputs.file(nonUtcLocalFixture)
    outputs.dir(nonUtcLocalTestAssets)
    doLast {
        val bytes = nonUtcLocalFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 18957 && digest == "11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381") {
            "Immutable native untimed UTC/Los Angeles planner fixture changed"
        }
        val destination = nonUtcLocalTestAssets.get().file("android-frozen-nonautc-local-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageNonUtcLocalRuntimeFixture)
}

// Frozen-v4 step detail stays in the synthetic test APK; never packaged as a production asset.
val stepDetailFixture = typescriptPackage.file("tests/fixtures/android-frozen-step-detail-native-capture-v1.json")
val stepDetailTestAssets = layout.buildDirectory.dir("generated/step-detail-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(stepDetailTestAssets)
val packageStepDetailRuntimeFixture = tasks.register("packageStepDetailRuntimeFixture") {
    inputs.file(stepDetailFixture)
    outputs.dir(stepDetailTestAssets)
    doLast {
        val bytes = stepDetailFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 30631 && digest == "8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1") {
            "Immutable native frozen-v4 step detail fixture changed"
        }
        val destination = stepDetailTestAssets.get().file("android-frozen-step-detail-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageStepDetailRuntimeFixture)
}

// Frozen-v4 grouped detail stays in the synthetic test APK; never packaged as a production asset.
val groupedDetailFixture = typescriptPackage.file("tests/fixtures/android-frozen-grouped-detail-native-capture-v1.json")
val groupedDetailTestAssets = layout.buildDirectory.dir("generated/grouped-detail-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(groupedDetailTestAssets)
val packageGroupedDetailRuntimeFixture = tasks.register("packageGroupedDetailRuntimeFixture") {
    inputs.file(groupedDetailFixture)
    outputs.dir(groupedDetailTestAssets)
    doLast {
        val bytes = groupedDetailFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 376645 && digest == "a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a") {
            "Immutable native frozen-v4 grouped detail fixture changed"
        }
        val destination = groupedDetailTestAssets.get().file("android-frozen-grouped-detail-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageGroupedDetailRuntimeFixture)
}

// Frozen-v4 rich detail stays in the synthetic test APK; never packaged as a production asset.
val richDetailFixture = typescriptPackage.file("tests/fixtures/android-frozen-rich-detail-native-capture-v1.json")
val richDetailTestAssets = layout.buildDirectory.dir("generated/rich-detail-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(richDetailTestAssets)
val packageRichDetailRuntimeFixture = tasks.register("packageRichDetailRuntimeFixture") {
    inputs.file(richDetailFixture)
    outputs.dir(richDetailTestAssets)
    doLast {
        val bytes = richDetailFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 194728 && digest == "9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1") {
            "Immutable native frozen-v4 rich detail fixture changed"
        }
        val destination = richDetailTestAssets.get().file("android-frozen-rich-detail-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageRichDetailRuntimeFixture)
}

// Frozen-v4 mixed policy stays in the synthetic test APK; never packaged as a production asset.
val mixedPolicyFixture = typescriptPackage.file("tests/fixtures/android-frozen-mixed-policy-native-capture-v1.json")
val mixedPolicyTestAssets = layout.buildDirectory.dir("generated/mixed-policy-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(mixedPolicyTestAssets)
val packageMixedPolicyRuntimeFixture = tasks.register("packageMixedPolicyRuntimeFixture") {
    inputs.file(mixedPolicyFixture)
    outputs.dir(mixedPolicyTestAssets)
    doLast {
        val bytes = mixedPolicyFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 176015 && digest == "d8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507") {
            "Immutable native frozen-v4 mixed policy fixture changed"
        }
        val destination = mixedPolicyTestAssets.get().file("android-frozen-mixed-policy-native-capture-v1.json").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageMixedPolicyRuntimeFixture)
}

// Exact two-date production planner frames are only copied to the isolated test APK.
val foregroundPairFixture = typescriptPackage.file("tests/fixtures/android-frozen-two-day-foreground-host-frames-v1.json")
val foregroundPairTestAssets = layout.buildDirectory.dir("generated/foreground-pair-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(foregroundPairTestAssets)
val packageForegroundPairRuntimeFixture = tasks.register("packageForegroundPairRuntimeFixture") {
    inputs.file(foregroundPairFixture)
    outputs.dir(foregroundPairTestAssets)
    doLast {
        val bytes = foregroundPairFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 129973 && digest == "d0f014cdfa82f08f6176d7b3aba1d436140631629186130cf3510b42878df535") {
            "Immutable two-date foreground planner frames changed"
        }
        val target = foregroundPairTestAssets.get().file("android-frozen-two-day-foreground-host-frames-v1.json").asFile
        target.parentFile.mkdirs()
        target.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageForegroundPairRuntimeFixture)
}

// Exact historical provider sleep planner frames are only copied to the isolated test APK.
val providerSleepFixture = typescriptPackage.file("tests/fixtures/android-frozen-provider-sleep-host-frames-v1.json")
val providerSleepTestAssets = layout.buildDirectory.dir("generated/provider-sleep-runtime-test-assets")
android.sourceSets.getByName("androidTest").assets.srcDir(providerSleepTestAssets)
val packageProviderSleepRuntimeFixture = tasks.register("packageProviderSleepRuntimeFixture") {
    inputs.file(providerSleepFixture)
    outputs.dir(providerSleepTestAssets)
    doLast {
        val bytes = providerSleepFixture.asFile.readBytes()
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
            .joinToString("") { "%02x".format(it.toInt() and 0xff) }
        check(bytes.size == 19329 && digest == "e06ebe4508bdbaf4d4d30bcee5a6d207b12dd7a56cb22b681673056771da0e76") {
            "Immutable historical provider sleep planner frames changed"
        }
        val target = providerSleepTestAssets.get().file("android-frozen-provider-sleep-host-frames-v1.json").asFile
        target.parentFile.mkdirs()
        target.writeBytes(bytes)
    }
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(packageProviderSleepRuntimeFixture)
}
