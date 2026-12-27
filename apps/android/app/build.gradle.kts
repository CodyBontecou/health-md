import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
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

/** A staging Health.md Cloud (myself.md backend) base URL for debug/e2e builds only: https and no quotes, else ignored. */
val myselfMdStagingBaseUrl: String? = providers.gradleProperty("MYSELFMD_BASE_URL").orNull
    ?.trim()?.trimEnd('/')
    ?.takeIf { it.startsWith("https://") && it.none { c -> c == '"' || c == '\\' || c.isWhitespace() } }

// Release builds (Play and F-Droid) always talk to production Health.md Cloud: a staging URL on a
// release build is a build error, not a silently ignored property (family beta, 2026-12-24).
// The release variants also get MYSELFMD_BASE_URL forced in androidComponents below, and
// MyselfMdService.resolveBaseUrl() ignores anything else at run time.
// cloud.healthmd.app is the Health.md host of the myself.md backend (2026-12-25 plan, H3).
val myselfMdProductionBaseUrl = "https://cloud.healthmd.app"
if (providers.gradleProperty("MYSELFMD_BASE_URL").isPresent &&
    gradle.startParameter.taskNames.any { it.contains("release", ignoreCase = true) }
) {
    throw GradleException(
        "MYSELFMD_BASE_URL is for debug and e2e builds only; release builds always use $myselfMdProductionBaseUrl. " +
            "Remove -PMYSELFMD_BASE_URL to build a release.",
    )
}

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
val practiceCompiledIn = configuredValue("PRACTICE_COMPILED_IN") == "included"
// Public Android OAuth client identifiers for direct Google Drive export. These are not
// secrets: Google authorizes the Play-services request by package name and signing
// certificate, and the identifier here only gates whether the build offers Drive.
// Release (Play App Signing) uses production project `health-md`; debug/e2e builds use the
// `health-md-test` project, whose client trusts the upload-key certificate. A Gradle
// property or environment variable overrides both for isolated QA builds. F-Droid never
// receives a client identifier.
val googleDriveAndroidClientIdOverride = configuredValue("GOOGLE_DRIVE_ANDROID_CLIENT_ID")
val googleDriveAndroidProductionClientId =
    "814670655833-ijtd9i2jndu0ib5t2dpi3gesalvim0qt.apps.googleusercontent.com"
val googleDriveAndroidTestClientId =
    "265872636157-ht6ffee02g9c6hpjg8gqkifuk9qj9k24.apps.googleusercontent.com"
fun googleDriveAndroidClientId(flavor: String?, buildType: String?): String = when {
    flavor == "fdroid" -> ""
    googleDriveAndroidClientIdOverride.isNotBlank() -> googleDriveAndroidClientIdOverride
    buildType == "release" -> googleDriveAndroidProductionClientId
    else -> googleDriveAndroidTestClientId
}
val instrumentedTestBuildType = providers.gradleProperty("healthmdInstrumentedTestBuildType")
    .getOrElse("debug")
    .also { require(it in setOf("debug", "e2e")) }

// Dispatch-driven Play releases (.github/workflows/android-play-release.yml) take the Play
// identity from workflow inputs instead of a bump commit: -Phealthmd.playVersionCode=<code>
// -Phealthmd.playVersionName=<MAJOR.MINOR.PATCH>, both or neither. Without them every build keeps
// the committed literals in defaultConfig. Those literals must stay the first lower-case version
// assignments in this file: F-Droid UpdateCheckData, release-tag validation and
// verify-phone-only-artifact.sh read the first match.
val playReleaseCode = providers.gradleProperty("healthmd.playVersionCode").orNull?.also {
    require(Regex("[1-9][0-9]{0,9}").matches(it) && it.toLong() <= 2_100_000_000L) {
        "healthmd.playVersionCode must be an integer from 1 to 2100000000"
    }
}?.toInt()
val playReleaseName = providers.gradleProperty("healthmd.playVersionName").orNull?.also {
    require(Regex("(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)").matches(it)) {
        "healthmd.playVersionName must be MAJOR.MINOR.PATCH"
    }
}
require((playReleaseCode == null) == (playReleaseName == null)) {
    "Set healthmd.playVersionCode and healthmd.playVersionName together"
}

val ciAbi = providers.gradleProperty("healthmd.ciAbi").orNull?.also {
    require(it in setOf("arm64-v8a", "x86_64")) { "healthmd.ciAbi must be arm64-v8a or x86_64" }
}

// Bouncy Castle 1.85+ (bcprov-jdk18on, via direct-protocol) is a multi-release jar with
// META-INF/versions/25 classes (major version 69). The ASM in Kotlin 2.3.0's Compose
// mapping task cannot read them, so :app:produce*ReleaseComposeMapping failed every
// release since 2026-12-10. The file only maps Compose group keys in R8 stack traces.
composeCompiler {
    includeComposeMappingFile.set(false)
}

android {
    namespace = "com.healthmd"
    compileSdk = 36
    ndkVersion = "27.1.12297006"

    defaultConfig {
        applicationId = "com.healthmd.android"
        minSdk = 28
        targetSdk = 36
        versionCode = 56
        versionName = "3.5.10"
        // Play release dispatch override; see playReleaseCode above.
        playReleaseCode?.let { versionCode = it }
        playReleaseName?.let { versionName = it }

        // Explicit opt-in; absent or malformed values keep claim entry points disabled.
        buildConfigField("boolean", "MYSELF_CLAIM_ENABLED", "false")
        // Health.md Cloud (destination). Release builds always use production; debug and e2e
        // builds may point at a staging Worker with -PMYSELFMD_BASE_URL set to an https URL (synthetic data only).
        buildConfigField("String", "MYSELFMD_BASE_URL", "\"$myselfMdProductionBaseUrl\"")
        // Launch-scoped UI test mode (com.healthmd.testing.TestMode); only the isolated e2e app honors it.
        buildConfigField("boolean", "TEST_MODE_AVAILABLE", "false")
        // Clinic access stays hidden until it launches; existing sponsorships keep working.
        buildConfigField("boolean", "CLINIC_ACCESS_ENABLED", "false")
        // Clinic invitation links (the healthmd://clinic/join scheme and the website /c/ page) follow the same flag.
        manifestPlaceholders["clinicLinksEnabled"] = "false"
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
        }
    }

    buildTypes {
        debug {
            isPseudoLocalesEnabled = true
            myselfMdStagingBaseUrl?.let { buildConfigField("String", "MYSELFMD_BASE_URL", "\"$it\"") }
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
            // QA only: clinic access with synthetic licensing (src/e2e ClinicQa*), never in release.
            buildConfigField("boolean", "CLINIC_ACCESS_ENABLED", "true")
            manifestPlaceholders["clinicLinksEnabled"] = "true"
            myselfMdStagingBaseUrl?.let { buildConfigField("String", "MYSELFMD_BASE_URL", "\"$it\"") }
            matchingFallbacks += listOf("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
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
        getByName("testPlay").java.srcDir("src/playTest/java")
        getByName("testFdroid").java.srcDir("src/fdroidTest/java")
    }

    packaging {
        resources.excludes += "META-INF/versions/9/OSGI-INF/MANIFEST.MF"
    }
}

// GOOGLE_DRIVE_ANDROID_CLIENT_ID depends on flavor and build type, so it is set per variant.
// Public Android OAuth client identifier only. No client secret is shipped.
androidComponents {
    onVariants { variant ->
        if (variant.buildType == "release") {
            variant.buildConfigFields!!.put(
                "MYSELFMD_BASE_URL",
                com.android.build.api.variant.BuildConfigField(
                    "String",
                    "\"$myselfMdProductionBaseUrl\"",
                    "Release builds: production Health.md Cloud only.",
                ),
            )
        }
        variant.buildConfigFields!!.put(
            "GOOGLE_DRIVE_ANDROID_CLIENT_ID",
            com.android.build.api.variant.BuildConfigField(
                "String",
                googleDriveAndroidClientId(variant.flavorName, variant.buildType).asBuildConfigString(),
                "Public Google Drive OAuth client identifier; empty when unavailable.",
            ),
        )
    }
}

// In-app changelog (What's new): the Android app's own apps/android/CHANGELOG.android.md (its
// versionName values), plus optional localized CHANGELOG.android.<lang>.md files, copied into
// assets/changelog/ as CHANGELOG.md / CHANGELOG.<lang>.md at build time. Media referenced by the
// changelog (`![alt](path "flags")`) is looked up by file name in the release-media folders and
// bundled under assets/changelog/media/. Debuggable builds also bundle every shipped release clip for the
// UI-test fixture (TestMode UITEST_CHANGELOG_FIXTURE=media); release builds carry only what the
// changelog references.
abstract class ChangelogAssetsTask : DefaultTask() {
    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val changelogFiles: ConfigurableFileCollection

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val mediaFiles: ConfigurableFileCollection

    @get:Input
    abstract val includeAllMedia: Property<Boolean>

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val root = outputDir.get().asFile.resolve("changelog")
        root.deleteRecursively()
        val mediaDir = root.resolve("media").apply { mkdirs() }
        val mediaRef = Regex("""^\s+!\[[^\]]*\]\(([^\s)"]+)""")
        val referenced = mutableSetOf<String>()
        changelogFiles.files.filter { it.isFile }.sortedBy { it.name }.forEach { file ->
            // CHANGELOG.android.md -> CHANGELOG.md, CHANGELOG.android.de.md -> CHANGELOG.de.md.
            file.copyTo(root.resolve(file.name.replaceFirst("CHANGELOG.android.", "CHANGELOG.")), overwrite = true)
            file.readLines().forEach { line ->
                mediaRef.find(line)?.let { referenced += it.groupValues[1].substringAfterLast('/') }
            }
        }
        mediaFiles.files.filter { it.isFile }.sortedBy { it.name }.forEach { file ->
            if (includeAllMedia.get() || file.name in referenced) {
                file.copyTo(mediaDir.resolve(file.name), overwrite = true)
            }
        }
    }
}

val changelogSourceDir = rootProject.projectDir
val changelogMediaDirs = listOf(
    rootProject.file("changelog-media"),
    rootProject.file("../apple/HealthMd/iOS/Resources/ReleaseNotes"),
    rootProject.file("../apple/changelog-media"),
)
fun registerChangelogAssets(name: String, allMedia: Boolean) = tasks.register<ChangelogAssetsTask>(name) {
    changelogFiles.from(fileTree(changelogSourceDir) { include("CHANGELOG.android.md", "CHANGELOG.android.*.md") })
    changelogMediaDirs.forEach { dir -> mediaFiles.from(fileTree(dir) { include("*.mp4", "*.gif", "*.png", "*.jpg", "*.jpeg", "*.webp") }) }
    includeAllMedia.set(allMedia)
    outputDir.set(layout.buildDirectory.dir("generated/changelog/$name"))
}
val changelogAssetsRelease = registerChangelogAssets("changelogAssetsRelease", allMedia = false)
val changelogAssetsDebuggable = registerChangelogAssets("changelogAssetsDebuggable", allMedia = true)

// Obsidian tab in the Archive day file view: the same generated plugin bundle, stylesheet and
// obsidian-note-preview page the iOS app bundles, copied from the shared source of truth at build
// time so `npm run visualizations:sync` (apps/website) updates both apps. They are served from
// assets/obsidianNotePreview/ to an offline WebView. F-Droid recipes must keep this directory.
abstract class ObsidianNotePreviewAssetsTask : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sourceDir: DirectoryProperty

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun copy() {
        val root = outputDir.get().asFile.resolve("obsidianNotePreview")
        root.deleteRecursively()
        root.mkdirs()
        listOf("obsidian-note-preview.html", "healthmd-plugin-visualizations.js", "healthmd-plugin-styles.css").forEach { name ->
            val file = sourceDir.get().asFile.resolve(name)
            check(file.isFile) { "Missing shared plugin visualization file: $file" }
            file.copyTo(root.resolve(name), overwrite = true)
        }
    }
}

val obsidianNotePreviewAssets = tasks.register<ObsidianNotePreviewAssetsTask>("obsidianNotePreviewAssets") {
    sourceDir.set(rootProject.layout.projectDirectory.dir("../apple/HealthMd/iOS/Resources/PluginVisualization"))
    outputDir.set(layout.buildDirectory.dir("generated/obsidianNotePreview"))
}

androidComponents {
    onVariants { variant ->
        val task = if (variant.buildType == "release") changelogAssetsRelease else changelogAssetsDebuggable
        variant.sources.assets?.addGeneratedSourceDirectory(task, ChangelogAssetsTask::outputDir)
        variant.sources.assets?.addGeneratedSourceDirectory(obsidianNotePreviewAssets, ObsidianNotePreviewAssetsTask::outputDir)
    }
}

// Changing opt-in native QA must invalidate test receipts, including rebuilt bytes at the same path.
// F-Droid reproducibility: AGP merges the libraries' ART baseline profiles into
// assets/dexopt/baseline.prof non-deterministically, so two clean builds of the
// same tag differ. The F-Droid release omits the profile (a small first-launch
// optimization); Play keeps it.
tasks.configureEach {
    if (name.contains("FdroidRelease") && name.contains("ArtProfile")) {
        enabled = false
    }
}

tasks.withType<Test>().configureEach {
    // Robolectric keeps whole Android framework images in memory; Gradle's 512 MB default runs out.
    maxHeapSize = "2g"
    val hostCoreLibrary = providers.environmentVariable("HEALTHMD_HOST_CORE_LIBRARY")
    inputs.property("healthmdHostCoreLibrary", hostCoreLibrary.orElse(""))
    inputs.property("healthmdWakeDateConsumerFixtureDirectory",
        providers.environmentVariable("HEALTHMD_WAKE_DATE_CONSUMER_FIXTURE_DIR").orElse(""))
    hostCoreLibrary.orNull?.takeIf { it.isNotBlank() }?.let {
        inputs.file(it).withPropertyName("healthmdHostCoreLibraryBytes")
    }
}

dependencies {
    implementation(project(":direct-protocol"))
    implementation(project(":healthmd-core"))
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
    implementation(libs.androidx.browser)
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

kotlin {
    compilerOptions {
        jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
    }
}
