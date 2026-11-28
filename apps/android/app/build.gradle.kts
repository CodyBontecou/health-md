import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.hilt)
    alias(libs.plugins.ksp)
}

// Load signing properties from local.properties
val localProperties = Properties().apply {
    val f = rootProject.file("local.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

fun configuredValue(name: String): String =
    providers.gradleProperty(name)
        .orElse(providers.environmentVariable(name))
        .getOrElse("")

// Public trust defaults shared with Xcode; properties/env can override for isolated QA builds.
val clinicLicensingDefaults = Properties().apply {
    rootProject.file("../licensing/deploy/NativeLicensing.xcconfig").inputStream().use { load(it) }
}
fun configuredClinicValue(name: String): String =
    providers.gradleProperty(name)
        .orElse(providers.environmentVariable(name))
        .getOrElse(clinicLicensingDefaults.getProperty(name).orEmpty().replace("$()", ""))

fun configuredEngineMode(name: String): String =
    configuredValue(name).takeIf { it == "legacy" || it == "shadow" || it == "rust" }
        ?: "legacy"

fun String.asBuildConfigString(): String = "\"${
    replace("\\", "\\\\")
        .replace("\"", "\\\"")
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
}\""

val exportEngineAndroidFrozenV4 = configuredEngineMode("EXPORT_ENGINE_ANDROID_FROZEN_V4")
val exportEngineAndroidAnalyticalV5 = configuredEngineMode("EXPORT_ENGINE_ANDROID_ANALYTICAL_V5")
val exportEngineApiV1FrozenV4 = configuredEngineMode("EXPORT_ENGINE_API_V1_FROZEN_V4")
val directProtocolEngine = configuredEngineMode("DIRECT_PROTOCOL_ENGINE")
val composerDraftShadow = providers.gradleProperty("healthmd.syntheticComposerDraftShadow")
    .map(String::toBooleanStrict).getOrElse(false)
val rawPreviewSelection = providers.gradleProperty("healthmd.syntheticRawPreviewSelection").orNull == "true"
require(!rawPreviewSelection || composerDraftShadow) { "Synthetic raw preview selection requires the composer comparison bundle" }
val archiveEndpointAttentionShadow = providers.gradleProperty("healthmd.syntheticArchiveEndpointAttentionShadow")
    .map(String::toBooleanStrict).getOrElse(false)
val frozenV4ApiPreviewSelection = providers.gradleProperty("healthmd.syntheticFrozenV4ApiPreviewSelection").orNull == "true"
val analyticalV5FolderPreviewSelection = providers.gradleProperty("healthmd.syntheticAnalyticalV5FolderPreviewSelection").orNull == "true"
val wakeDateV6FolderPreviewSelection = providers.gradleProperty("healthmd.syntheticWakeDateV6FolderPreviewSelection").orNull == "true"
val analyticalV7FolderPreviewSelection = providers.gradleProperty("healthmd.syntheticAnalyticalV7FolderPreviewSelection").orNull == "true"
val automationSentenceSurface = providers.gradleProperty("healthmd.syntheticAutomationSentenceSurface")
    .map(String::toBooleanStrict).getOrElse(false)
val automationSentenceSurfaceAssets = layout.buildDirectory.dir("generated/synthetic-automation-sentence-surface-assets")
val bundleAutomationSentenceSurface = tasks.register<Exec>("bundleSyntheticAutomationSentenceSurface") {
    val runtime = rootProject.layout.projectDirectory.dir("../apple/typescript-runtime")
    val shared = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
    workingDir(runtime)
    inputs.files(fileTree(runtime) { include("fixtures/**", "*.cjs", "package*.json", "tsconfig.fixture.json") })
    inputs.files(fileTree(shared) { include("mobile/**", "src/operations/internal/automation-*.ts") })
    val asset = automationSentenceSurfaceAssets.map { it.file("healthmd-automation-sentence-surface.android.js") }
    outputs.file(asset)
    doFirst { asset.get().asFile.parentFile.mkdirs() }
    commandLine("npm", "run", "bundle:sentence-surface", "--", "--platform", "android", "--out", asset.get().asFile.absolutePath)
}
val profileOverlapShadow = providers.gradleProperty("healthmd.syntheticProfileOverlapShadow")
    .map(String::toBooleanStrict).getOrElse(false)
val profileOverlapAssets = layout.buildDirectory.dir("generated/synthetic-profile-overlap-assets")
val packageProfileOverlapShadow = tasks.register("packageSyntheticProfileOverlapShadow") {
    val typescript = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
    val bundle = typescript.file("build/profile-overlap-host-conformance/profile-overlap-host.js")
    val js = rootProject.layout.projectDirectory.dir("typescript-host/src/main/js")
    val entry = rootProject.layout.projectDirectory.file("planner-host-conformance/src/androidTest/js/profile-overlap-entry.js")
    val glue = js.file("daily-shadow-native-glue.js")
    dependsOn(":typescript-host:buildHealthMdRegistryBundle")
    inputs.files(bundle, entry, glue)
    outputs.dir(profileOverlapAssets)
    doLast {
        val destination = profileOverlapAssets.get().file("healthmd-profile-overlap.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(
            bundle.asFile.readBytes() + byteArrayOf(10) + entry.asFile.readBytes() + byteArrayOf(10) + glue.asFile.readBytes(),
        )
    }
}
val composerDraftAssets = layout.buildDirectory.dir("generated/synthetic-composer-draft-assets")
val packageComposerDraftShadow = tasks.register("packageSyntheticComposerDraftShadow") {
    val typescript = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
    val bundle = typescript.file("build/automation-composer-draft-host-conformance/automation-composer-draft-host.js")
    val rawIntegrity = typescript.file("build/android-raw-integrity-host-conformance/android-raw-integrity-host.js")
    val embeddedIntegrity = typescript.file("build/android-raw-integrity-host-conformance/android-raw-integrity-embedded.js")
    val js = rootProject.layout.projectDirectory.dir("typescript-host/src/main/js")
    val entry = js.file("automation-composer-draft-entry.js")
    val glue = js.file("daily-shadow-native-glue.js")
    dependsOn(":typescript-host:buildHealthMdRegistryBundle")
    inputs.files(bundle, rawIntegrity, embeddedIntegrity, entry, glue)
    outputs.dir(composerDraftAssets)
    doLast {
        val destination = composerDraftAssets.get().file("healthmd-automation-composer-draft.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(
            bundle.asFile.readBytes() + byteArrayOf(10) + embeddedIntegrity.asFile.readBytes() + byteArrayOf(10) +
                entry.asFile.readBytes() + byteArrayOf(10) + glue.asFile.readBytes(),
        )
        composerDraftAssets.get().file("healthmd-android-raw-integrity.android.js").asFile.writeBytes(
            rawIntegrity.asFile.readBytes() + byteArrayOf(10) + glue.asFile.readBytes(),
        )
    }
}
val archiveEndpointAttentionAssets = layout.buildDirectory.dir("generated/synthetic-archive-endpoint-attention-assets")
val packageArchiveEndpointAttentionShadow = tasks.register("packageSyntheticArchiveEndpointAttentionShadow") {
    val typescript = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
    val bundle = typescript.file("build/archive-endpoint-attention-host-conformance/archive-endpoint-attention-host.js")
    val js = rootProject.layout.projectDirectory.dir("typescript-host/src/main/js")
    val entry = js.file("archive-endpoint-attention-entry.js")
    val glue = js.file("daily-shadow-native-glue.js")
    dependsOn(":typescript-host:buildHealthMdRegistryBundle")
    inputs.files(bundle, entry, glue)
    outputs.dir(archiveEndpointAttentionAssets)
    doLast {
        val destination = archiveEndpointAttentionAssets.get().file("healthmd-archive-endpoint-attention.android.js").asFile
        destination.parentFile.mkdirs()
        destination.writeBytes(
            bundle.asFile.readBytes() + byteArrayOf(10) + entry.asFile.readBytes() + byteArrayOf(10) + glue.asFile.readBytes(),
        )
    }
}
val practiceCompiledIn = configuredValue("PRACTICE_COMPILED_IN") == "included"
val googleDriveAndroidClientId = configuredValue("GOOGLE_DRIVE_ANDROID_CLIENT_ID")
val instrumentedTestBuildType = providers.gradleProperty("healthmdInstrumentedTestBuildType")
    .getOrElse("debug")
    .also { require(it in setOf("debug", "e2e")) }

val ciAbi = providers.gradleProperty("healthmd.ciAbi").orNull?.also {
    require(it in setOf("arm64-v8a", "x86_64")) { "healthmd.ciAbi must be arm64-v8a or x86_64" }
}
require(!automationSentenceSurface || ciAbi != null) { "Select the synthetic automation sentence ABI with healthmd.ciAbi" }

android {
    namespace = "com.healthmd"
    compileSdk = 36
    ndkVersion = "27.1.12297006"

    defaultConfig {
        applicationId = "com.healthmd.android"
        minSdk = 28
        targetSdk = 36
        versionCode = 54
        versionName = "3.5.8"

        // Explicit opt-in; absent or malformed values keep claim entry points disabled.
        buildConfigField("boolean", "MYSELF_CLAIM_ENABLED", "false")
        // Launch-scoped UI test mode (com.healthmd.testing.TestMode); only the isolated e2e app honors it.
        buildConfigField("boolean", "TEST_MODE_AVAILABLE", "false")
        buildConfigField("boolean", "SYNTHETIC_FROZEN_V4_API_PREVIEW_SELECTION", "false")
        buildConfigField("boolean", "SYNTHETIC_ANALYTICAL_V5_FOLDER_PREVIEW_SELECTION", "false")
        buildConfigField("boolean", "SYNTHETIC_WAKE_DATE_V6_FOLDER_PREVIEW_SELECTION", "false")
        buildConfigField("boolean", "SYNTHETIC_ANALYTICAL_V7_FOLDER_PREVIEW_SELECTION", "false")
        buildConfigField("boolean", "COMPOSER_DRAFT_SHADOW", "false")
        buildConfigField("boolean", "SYNTHETIC_RAW_PREVIEW_SELECTION", "false")
        buildConfigField("boolean", "ARCHIVE_ENDPOINT_ATTENTION_SHADOW", "false")
        buildConfigField("boolean", "AUTOMATION_SENTENCE_SURFACE", "false")
        buildConfigField("boolean", "PROFILE_OVERLAP_SHADOW", "false")
        // Clinic access stays hidden until it launches; existing sponsorships keep working.
        buildConfigField("boolean", "CLINIC_ACCESS_ENABLED", "false")
        // Trust is baked into the app build, never supplied by a clinic invitation.
        for (name in listOf("CLINIC_LICENSING_URL", "CLINIC_LICENSING_ISSUER", "CLINIC_LICENSING_KEY_ID", "CLINIC_LICENSING_PUBLIC_KEY_DER", "CLINIC_LICENSING_TRUSTED_KEYS_JSON")) {
            buildConfigField("String", name, configuredClinicValue(name).asBuildConfigString())
        }

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        ndk {
            abiFilters += ciAbi?.let(::listOf) ?: listOf("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
        }

        buildConfigField(
            "String",
            "EXPORT_ENGINE_ANDROID_FROZEN_V4",
            exportEngineAndroidFrozenV4.asBuildConfigString(),
        )
        buildConfigField(
            "String",
            "EXPORT_ENGINE_ANDROID_ANALYTICAL_V5",
            exportEngineAndroidAnalyticalV5.asBuildConfigString(),
        )
        buildConfigField(
            "String",
            "EXPORT_ENGINE_API_V1_FROZEN_V4",
            exportEngineApiV1FrozenV4.asBuildConfigString(),
        )
        buildConfigField(
            "String",
            "DIRECT_PROTOCOL_ENGINE",
            directProtocolEngine.asBuildConfigString(),
        )
        buildConfigField(
            "boolean",
            "PRACTICE_COMPILED_IN",
            practiceCompiledIn.toString(),
        )
        // Public Android OAuth client identifier only. No client secret is shipped.
        buildConfigField(
            "String",
            "GOOGLE_DRIVE_ANDROID_CLIENT_ID",
            googleDriveAndroidClientId.asBuildConfigString(),
        )
    }

    signingConfigs {
        create("release") {
            storeFile = file(localProperties.getProperty("RELEASE_STORE_FILE", "health-md-release.jks"))
            storePassword = localProperties.getProperty("RELEASE_STORE_PASSWORD")
            keyAlias = localProperties.getProperty("RELEASE_KEY_ALIAS")
            keyPassword = localProperties.getProperty("RELEASE_KEY_PASSWORD")
        }
    }

    flavorDimensions += "distribution"
    productFlavors {
        create("play") {
            dimension = "distribution"
            buildConfigField("String", "DISTRIBUTION_CHANNEL", "\"play\"")
            buildConfigField("String", "FITBIT_CLIENT_ID", configuredValue("FITBIT_CLIENT_ID").asBuildConfigString())
            buildConfigField("String", "FITBIT_TOKEN_BROKER_URL", configuredValue("FITBIT_TOKEN_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "WITHINGS_CLIENT_ID", configuredValue("WITHINGS_CLIENT_ID").asBuildConfigString())
            buildConfigField("String", "WITHINGS_TOKEN_BROKER_URL", configuredValue("WITHINGS_TOKEN_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "OURA_CLIENT_ID", configuredValue("OURA_CLIENT_ID").asBuildConfigString())
            buildConfigField("String", "OURA_TOKEN_BROKER_URL", configuredValue("OURA_TOKEN_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "POLAR_CLIENT_ID", configuredValue("POLAR_CLIENT_ID").asBuildConfigString())
            buildConfigField("String", "POLAR_TOKEN_BROKER_URL", configuredValue("POLAR_TOKEN_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "WHOOP_CLIENT_ID", configuredValue("WHOOP_CLIENT_ID").asBuildConfigString())
            buildConfigField("String", "WHOOP_TOKEN_BROKER_URL", configuredValue("WHOOP_TOKEN_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "WHOOP_HEALTHMD_BROKER_URL", configuredValue("WHOOP_HEALTHMD_BROKER_URL").asBuildConfigString())
            buildConfigField("String", "WHOOP_HEALTHMD_BROKER_CLIENT_TOKEN", configuredValue("WHOOP_HEALTHMD_BROKER_CLIENT_TOKEN").asBuildConfigString())
            // Clinic sync requests over FCM. Empty values keep the transport unavailable.
            for (name in listOf("FIREBASE_PROJECT_ID", "FIREBASE_APPLICATION_ID", "FIREBASE_API_KEY", "FIREBASE_SENDER_ID")) {
                buildConfigField("String", name, configuredValue(name).asBuildConfigString())
            }
            signingConfig = signingConfigs.getByName("release")
        }
        create("fdroid") {
            dimension = "distribution"
            buildConfigField("String", "DISTRIBUTION_CHANNEL", "\"fdroid\"")
            buildConfigField("String", "GOOGLE_DRIVE_ANDROID_CLIENT_ID", "\"\"")
        }
    }

    buildTypes {
        debug {
            isPseudoLocalesEnabled = true
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            ndk {
                debugSymbolLevel = "FULL"
            }
        }
        create("e2e") {
            initWith(getByName("debug"))
            applicationIdSuffix = ".e2e"
            versionNameSuffix = "-e2e"
            buildConfigField("boolean", "TEST_MODE_AVAILABLE", "true")
            buildConfigField("boolean", "SYNTHETIC_FROZEN_V4_API_PREVIEW_SELECTION", frozenV4ApiPreviewSelection.toString())
            buildConfigField("boolean", "SYNTHETIC_ANALYTICAL_V5_FOLDER_PREVIEW_SELECTION", analyticalV5FolderPreviewSelection.toString())
            buildConfigField("boolean", "SYNTHETIC_WAKE_DATE_V6_FOLDER_PREVIEW_SELECTION", wakeDateV6FolderPreviewSelection.toString())
            buildConfigField("boolean", "SYNTHETIC_ANALYTICAL_V7_FOLDER_PREVIEW_SELECTION", analyticalV7FolderPreviewSelection.toString())
            buildConfigField("boolean", "COMPOSER_DRAFT_SHADOW", composerDraftShadow.toString())
            buildConfigField("boolean", "SYNTHETIC_RAW_PREVIEW_SELECTION", rawPreviewSelection.toString())
            buildConfigField("boolean", "ARCHIVE_ENDPOINT_ATTENTION_SHADOW", archiveEndpointAttentionShadow.toString())
            buildConfigField("boolean", "AUTOMATION_SENTENCE_SURFACE", automationSentenceSurface.toString())
            buildConfigField("boolean", "PROFILE_OVERLAP_SHADOW", profileOverlapShadow.toString())
            matchingFallbacks += listOf("debug")
        }
    }

    if (composerDraftShadow) sourceSets.getByName("e2e").assets.srcDir(composerDraftAssets)
    if (archiveEndpointAttentionShadow) sourceSets.getByName("e2e").assets.srcDir(archiveEndpointAttentionAssets)
    if (automationSentenceSurface) {
        sourceSets.getByName("e2e").assets.srcDir(automationSentenceSurfaceAssets)
        sourceSets.getByName("e2e").jniLibs.srcDir(
            project(":typescript-host").layout.buildDirectory.dir("generated/automation-sentence-ui-test-jni"),
        )
    }
    if (profileOverlapShadow) sourceSets.getByName("e2e").assets.srcDir(profileOverlapAssets)

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    androidResources {
        generateLocaleConfig = true
    }

    testBuildType = instrumentedTestBuildType

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    sourceSets {
        getByName("test").java.srcDir("src/sharedTest/java")
        if (instrumentedTestBuildType == "e2e") {
            getByName("androidTest").java.srcDirs("src/sharedTest/java", "src/rawDirectAndroidTest/java")
        }
        getByName("testPlay").java.srcDir("src/playTest/java")
        getByName("testFdroid").java.srcDir("src/fdroidTest/java")
    }

    packaging {
        resources.excludes += "META-INF/versions/9/OSGI-INF/MANIFEST.MF"
    }
}
if (composerDraftShadow) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("E2eAssets") }.configureEach {
        dependsOn(packageComposerDraftShadow)
    }
}
if (archiveEndpointAttentionShadow) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("E2eAssets") }.configureEach {
        dependsOn(packageArchiveEndpointAttentionShadow)
    }
}
if (automationSentenceSurface) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("E2eAssets") }.configureEach {
        dependsOn(bundleAutomationSentenceSurface)
    }
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("E2eJniLibFolders") }.configureEach {
        dependsOn(":typescript-host:linkAutomationSentenceUiBootstrap")
    }
}
if (profileOverlapShadow) {
    tasks.matching { it.name.startsWith("merge") && it.name.endsWith("E2eAssets") }.configureEach {
        dependsOn(packageProfileOverlapShadow)
    }
}

androidComponents {
    finalizeDsl { extension ->
        val syntheticSetupPreview = providers.gradleProperty("healthmd.syntheticSharedSetupPreview").orNull == "true"
        // Keep the export debug policy inlined without linking the full generated config.
        extension.buildTypes.forEach { buildType ->
            buildType.buildConfigField("boolean", "EXPORT_ENGINE_DEBUGGABLE", buildType.isDebuggable.toString())
            buildType.buildConfigField("boolean", "SYNTHETIC_SHARED_SETUP_PREVIEW",
                (syntheticSetupPreview && buildType.isDebuggable).toString())
        }
    }
}

// Changing opt-in native QA must invalidate test receipts, including rebuilt bytes at the same path.
tasks.withType<Test>().configureEach {
    // JVM shadow integration executes this packaged code and synthetic backend outside the JVM.
    // Track their bytes/toolchain so ordinary Gradle reuse cannot retain stale passing results.
    val typescriptPackage = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript")
    dependsOn(":typescript-host:buildHealthMdRegistryBundle")
    inputs.dir(typescriptPackage.dir("dist")).withPropertyName("healthmdShadowTypeScriptDist")
    inputs.files(
        typescriptPackage.file("tests/helpers/native-shadow-stdio.mjs"),
        typescriptPackage.file("build/shared-setup-host-conformance/shared-setup-candidate-host.js"),
        rootProject.layout.projectDirectory.file("../../packages/contracts/shared-setup/v2/fixtures/transaction-scenarios-v1.json"),
        typescriptPackage.file("tests/helpers/shadow-ports.mjs"),
        typescriptPackage.file("tests/fixtures/registry-oracle-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-coarse-sleep-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-workout-summary-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-step-detail-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-grouped-detail-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-rich-detail-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-mixed-policy-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-nonautc-local-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-two-success-api-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-direct-append-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-direct-update-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/scoped-night-note-native-inputs-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-weight-entry-native-capture-v1.json"),
        typescriptPackage.file("tests/fixtures/android-frozen-weight-entry-native-planner-uploads-v1.json"),
        typescriptPackage.file(".node-version"),
    ).withPropertyName("healthmdShadowIntegrationInputs")
    inputs.property("healthmdShadowNodeVersion", providers.exec {
        workingDir(typescriptPackage)
        commandLine("node", "--version")
    }.standardOutput.asText.map { it.trim() })
    val hostCoreLibrary = providers.environmentVariable("HEALTHMD_HOST_CORE_LIBRARY")
    inputs.property("healthmdHostCoreLibrary", hostCoreLibrary.orElse(""))
    inputs.property("healthmdWakeDateConsumerFixtureDirectory",
        providers.environmentVariable("HEALTHMD_WAKE_DATE_CONSUMER_FIXTURE_DIR").orElse(""))
    hostCoreLibrary.orNull?.takeIf { it.isNotBlank() }?.let {
        inputs.file(it).withPropertyName("healthmdHostCoreLibraryBytes")
        // UniFFI binds the library on first use, which can precede any individual test.
        systemProperty("uniffi.component.healthmd_core_uniffi.libraryOverride", it)
    }
}

dependencies {
    implementation(project(":direct-protocol"))
    implementation(project(":healthmd-core"))
    implementation(project(":typescript-host"))
    add("playImplementation", project(":wearable-contract"))

    // Compose
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.ui.tooling.preview)
    implementation(libs.compose.material3)
    implementation(libs.compose.material.icons)
    debugImplementation(libs.compose.ui.tooling)
    debugImplementation(libs.compose.ui.test.manifest)
    add("e2eImplementation", libs.compose.ui.test.manifest)
    add("e2eImplementation", libs.okhttp.mockwebserver)

    // AndroidX
    implementation(libs.core.ktx)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.navigation.compose)
    implementation(libs.androidx.camera.camera2)
    implementation(libs.androidx.camera.lifecycle)
    implementation(libs.androidx.camera.view)
    implementation(libs.guava)
    implementation(libs.zxing.core)
    implementation(libs.glance)
    implementation(libs.glance.appwidget)
    add("playImplementation", libs.play.services.wearable)
    add("playImplementation", libs.play.services.auth)

    // Health Connect
    implementation(libs.health.connect)

    // Hilt
    implementation(libs.hilt.android)
    ksp(libs.hilt.compiler)
    implementation(libs.hilt.navigation.compose)
    implementation(libs.hilt.work)
    ksp(libs.hilt.work.compiler)

    // WorkManager
    implementation(libs.work.runtime.ktx)

    // DataStore
    implementation(libs.datastore.preferences)

    // Encrypted OAuth/API credential storage
    implementation(libs.security.crypto)

    // Direct HTTPS API endpoint exports
    implementation(libs.okhttp)

    // Room
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)

    // Google Play-only integrations. The F-Droid runtime graph must not resolve these artifacts.
    add("playImplementation", libs.billing.ktx)
    add("playImplementation", libs.play.review)
    add("playImplementation", libs.play.review.ktx)
    add("playImplementation", libs.firebase.messaging)

    // Tagged, on-device PDF authoring. The port is Apache-2.0. Its obsolete
    // Bouncy Castle transitives are excluded because direct-protocol already supplies bcprov-jdk18on.
    implementation(libs.pdfbox.android) {
        exclude(group = "org.bouncycastle")
    }

    // Logging
    implementation(libs.timber)

    // Kotlinx
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.kotlinx.coroutines.android)

    // Testing
    testImplementation(libs.junit)
    // Host-only native bootstrap for opt-in real UniFFI/JNA tests; Android keeps the pinned AAR.
    testRuntimeOnly(libs.jna)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(kotlin("reflect"))
    testImplementation(libs.mockk)
    testImplementation(libs.truth)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.okhttp.tls)
    testImplementation(libs.glance.testing)
    testImplementation(libs.glance.appwidget.testing)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.robolectric)
    testImplementation(libs.compose.ui.test.junit4)
    testImplementation(libs.work.testing)
    testImplementation("com.networknt:json-schema-validator:1.5.9")
    androidTestImplementation(libs.truth)
    androidTestImplementation(libs.androidx.test.ext)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.espresso.core)
    androidTestImplementation(libs.uiautomator)
    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
}

// A test-only ABI selection must never produce a release application.
if (ciAbi != null) {
    tasks.configureEach {
        if (name.contains("Release")) {
            doFirst { error("healthmd.ciAbi is debug-only; release requires every supported ABI") }
        }
    }
}
