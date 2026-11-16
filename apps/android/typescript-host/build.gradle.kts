import java.security.MessageDigest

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
        include("src/**", "scripts/**", "package.json", "package-lock.json", "tsconfig.json")
        exclude("node_modules/**", "dist/**")
    })
    inputs.dir(rootProject.layout.projectDirectory.dir(
        "../../packages/healthmd-core-rust/crates/healthmd-core/registry",
    ))
    inputs.file(rootProject.layout.projectDirectory.file(
        "../cli/crates/healthmd-mcp/assets/mcp-tools-v1.json",
    ))
    outputs.dir(typescriptPackage.dir("dist"))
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

android {
    namespace = "com.healthmd.typescripthost"
    compileSdk = 36
    defaultConfig {
        minSdk = 28
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        consumerProguardFiles("consumer-rules.pro")
    }
    sourceSets.getByName("main").assets.srcDir(registryAssets)
    sourceSets.getByName("androidTest").assets.srcDir(layout.buildDirectory.dir("generated/registry-runtime-test-assets"))
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

tasks.named("preBuild").configure { dependsOn(packageRegistryBundle) }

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
