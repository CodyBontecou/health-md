import javax.xml.parsers.DocumentBuilderFactory
import java.security.MessageDigest

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.android)
}

// Explicit synthetic test artifact only. No shipping application depends on this module.
val defaultTestPackage = "com.healthmd.migration.plannerconformance.test"
// The overlap proof can coexist with the protected historical planner test installation.
val profileOverlapFixture = providers.gradleProperty("healthmd.profileOverlapFixture")
    .map(String::toBooleanStrict).getOrElse(false)
val composerDraftFixture = providers.gradleProperty("healthmd.composerDraftFixture")
    .map(String::toBooleanStrict).getOrElse(false)
val archiveEndpointAttentionFixture = providers.gradleProperty("healthmd.syntheticArchiveEndpointAttention")
    .map(String::toBooleanStrict).getOrElse(false)
require(listOf(profileOverlapFixture, composerDraftFixture, archiveEndpointAttentionFixture).count { it } <= 1)
val testPackage = when {
    profileOverlapFixture -> "com.healthmd.migration.profileoverlap.test"
    composerDraftFixture -> "com.healthmd.migration.composerdraft.test"
    archiveEndpointAttentionFixture -> "com.healthmd.migration.archiveendpointattention.test"
    else -> defaultTestPackage
}
val runner = "com.healthmd.migration.plannerconformance.StrictSyntheticRunner"
val appOwner = project(":app")
val appJar = appOwner.layout.buildDirectory.file("intermediates/runtime_app_classes_jar/playDebug/bundlePlayDebugClassesToRuntimeJar/classes.jar")
val filteredJar = layout.buildDirectory.file("generated/owner-bytecode/planner-owners.jar")
val owners = layout.projectDirectory.file("owner-sources.json")
val filterScript = layout.projectDirectory.file("scripts/filter-owner-jar.py")
val prepareOwnerJar = tasks.register<Exec>("prepareProductionPlannerOwnerJar") {
    dependsOn(":app:bundlePlayDebugClassesToRuntimeJar")
    inputs.file(appJar)
    inputs.file(owners)
    inputs.file(filterScript)
    inputs.files(fileTree(rootProject.layout.projectDirectory.dir("app/src/main/java")))
    outputs.file(filteredJar)
    outputs.file(filteredJar.map { it.asFile.resolveSibling("planner-owners.provenance.json") })
    val repository = rootProject.layout.projectDirectory.dir("../..").asFile
    commandLine("python3", filterScript.asFile, "--root", repository, "--input", appJar.get().asFile,
        "--owners", owners.asFile, "--output", filteredJar.get().asFile)
}
val fixtureDirectory = rootProject.layout.projectDirectory.dir("../../packages/healthmd-typescript/tests/fixtures")
val fixtures = listOf(
    Triple("automation-composer-draft-native-transitions-v1.json", 553, "3ce3256b3e90252ccdd5d736d4bf27e1e86e04164ca608dae4e63a1a21db896e"),
    Triple("automation-refresh-occurrence-native-v1.json", 43218, "f137be6e65deefaed66a9adb29579af356e4ec38ef71b188084f88d5bb5822cf"),
    Triple("android-frozen-scheduled-mixed-format-mask-host-frames-v1.json", 57661, "4a6225cc2e53f2763229ba21a5433fc534af0e225384f32ac654c596a2cdce29"),
    Triple("android-frozen-scheduled-mixed-body-drive-host-frames-v1.json", 86056, "245df582bf9cd41fadadf9261e0676c5ac359abaab10d729d5898659fee40c04"),
    Triple("android-frozen-berlin-api-native-capture-v1.json", 58663, "f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0"),
    Triple("android-frozen-foreground-gateway-renderer-host-frames-v1.json", 34451, "fff840c59baa87cc9f185d37598afb89990a8889242f6b106a02a50a1f5ffec6"),
    Triple("android-frozen-foreground-rich-summary-host-frames-v1.json", 424416, "16f36fe87aca5ba4d745b19e05ce7b1acabe30fcc188fe34c566b6ec1bcf6368"),
    Triple("android-frozen-foreground-rich-summary-format-family-host-frames-v1.json", 1738380, "110138f89d2efb2f6309b82fb73ae30d4ec3c8989541f011a95c37c8a4124ec6"),
    Triple("android-frozen-foreground-rich-summary-metadata-off-format-family-host-frames-v1.json", 1706062, "642d4cf07c68b53de090184ad172642c39c3728cbbe5204bd032cfdb723483df"),
    Triple("android-v5-sparse-steps-json-framed-owner-v1.json", 5052, "bfdd84028ea1c54ee54efbe6acb7ec832b948969995fd27f3aa83e4eb4bd5137"),
    Triple("android-v5-sparse-steps-json-csv-framed-owner-v1.json", 4870, "3bb6d5b54c2552cf93c4189bd50c6d9502ee1892d166008d6ca678f361e8432c"),
    Triple("android-v7-four-format-native-preview-v1.json", 60830, "99921d3a2f0ccbb78a5fd84dac1b3e57143b4929360b141f5d959f7e56f0ef27"),
    Triple("android-v7-existing-folder-modes-native-v1.json", 9683, "72cb822d09ba11faaa2c1e99d9a81f67ed7fe91567eaf845d3a83fb9af7ff297"),
    Triple("android-v7-metadata-native-writer-v1.json", 5197, "900c2d1e6e338e6cb27976bf58485b61cc1b0e0beaea2ace64e5afa9a8ae697a"),
    Triple("android-v7-three-group-native-preview-v1.json", 42076, "2f1df1664ae85de2da4e63de33149f3e3b0324850d80670125c3ee5c38262c43"),
    Triple("android-v7-body-native-preview-v1.json", 13677, "b46c757d1191b177cfaa98cfcfed21e9d79b55d91ebe42e74b071d756fef7be9"),
    Triple("android-v6-wake-date-preview-framed-owner-v1.json", 8026, "c86b206c5a483619f8c8a80094ad920ce9dd2c8f7ad4cb03637b0accd0e87502"),
    Triple("android-v6-wake-date-preview-two-day-oracle-v1.json", 12068, "32126305fa4a7ef5ad4b10b6e2638c6c67e0c2af639a882e7835a164f5423198"),
    Triple("android-v6-wake-date-preview-scalar-oracle-v1.json", 26020, "1c75a03d989dbdd358fc51bf1bee5f2a127d5dcbcdd16e865749e0f696720f76"),
    Triple("android-v6-wake-date-preview-format-oracle-v1.json", 208449, "36392ed2006a2137f44adc99cf5d54fff16ffc72c0f7ffc52d3143f40eccfefc"),
    Triple("android-v6-wake-date-preview-format-edge-oracle-v1.json", 12335, "56d239732250ce57c7e1dc4f028bacb5b00bca2724c3addb0fbcb5c7c6858daa"),
    Triple("android-v6-wake-date-preview-metadata-oracle-v1.json", 222344, "9868a6c9a09cf4addbe19ba8dd0eb73d9e8b2d263f88b2608217fd2b7db55426"),
    Triple("android-v6-wake-date-preview-timezone-oracle-v1.json", 251118, "0afc5e339cc729f943c16fc6d3693bd3dbcfeb7ae11f314fe97a8a513650b73f"),
    Triple("android-v6-wake-date-preview-rich-sleep-oracle-v1.json", 297136, "a28998f8a376e6eb37dbd7a507f3fa74496d0aa7ad998bdd6923b0dc2adf0d3d"),
    Triple("android-v6-wake-date-preview-configured-layout-oracle-v1.json", 183238, "fcc99534de4ef5bdea3d77964c264863a13c12d8bcc207711b12f1d8369b3575"),
    Triple("android-v6-wake-date-preview-configured-frontmatter-oracle-v1.json", 675776, "ff46f65737344de15ec341760dc961c8a6aef3f3e4a8e9a453c5b6c6eb4f773a"),
    Triple("android-v6-wake-date-preview-custom-markdown-oracle-v1.json", 373468, "8aa6619e7dc3a8f98a6a338d9278ab7f91a71b1347cc10d283bd724b1c5375d9"),
    Triple("android-v6-wake-date-preview-custom-markdown-boundary-oracle-v1.json", 545307, "0b8e9fd89c67876235cad63e6f040a4aaae3d4fb275aba1445ae7251e71ba935"),
    Triple("android-v6-wake-date-preview-broad-custom-markdown-replay-v1.json", 710682, "00865405e8015cccfcbf0176c34e18519f54b4efb0d556224fb87e5208080422"),
    Triple("android-v6-wake-date-preview-broad-custom-markdown-boundary-replay-v1.json", 469370, "e4d846485694aa23927a786396a2fa39438acc9efe12a333e454674b9273c86a"),
    Triple("android-v6-wake-date-preview-broad-aggregate-replay-v1.json", 364747, "8d98e3828c8ee5daed1c733f37f55a41e3c684c079106f23d531e25e805701a1"),
    Triple("android-v6-wake-date-preview-mixed-rich-sleep-replay-v1.json", 651018, "0f169ae20db9386cb209695386967eb1f5dbe826b1c1b917ccc9ab614cef5da6"),
    Triple("android-v6-wake-date-preview-mixed-rich-sleep-two-day-replay-v1.json", 660674, "8343b37197f030c2455ae94d171639699e968dc5dac63e7eceeb1eb4223a0985"),
    Triple("android-v6-wake-date-preview-semantic-replay-v1.json", 1086029, "c459c5336dd7211447e88a4c9978ba161e5c32952ba801f104b40d5f36d31208"),
    Triple("android-frozen-foreground-grouped-granular-metadata-off-host-frames-v1.json", 147361, "9b40316557d261faf29dd0ba366c11f3821fcc736d3a9cc7b15642f610658ea5"),
    Triple("android-frozen-foreground-grouped-granular-format-mask-host-frames-v1.json", 446666, "537889020e57d90b7cb5aec973d57325692f6f995f9b9d94e898ffa4d0d8f53e"),
    Triple("android-frozen-foreground-grouped-granular-json-host-frames-v1.json", 118690, "56ef5fab3d78a13bd97b854d1b541cf9accb3265e4c9ed35a1f091c10c38acd8"),
    Triple("android-frozen-foreground-berlin-detail-host-frames-v1.json", 147540, "e1b83f47e095c526096e5e9bf7076db47ee03abd7b7159b56d10717a2d3fd8e8"),
    Triple("android-frozen-foreground-rich-summary-metadata-off-host-frames-v1.json", 150101, "87e24f39c06628b7ede1b0ea29f6d9f9549cf261df4e92cdac0be9ed1df6542a"),
    Triple("android-frozen-foreground-grouped-granular-host-frames-v1.json", 336213, "f5f2badddefcf5fad1f541a658efe93d92052c680dfef5e2571014e97c7e0b84"),
    Triple("android-frozen-scheduled-drive-renderer-host-frames-v1.json", 15024, "d68d67755d7ff2de1ab4b93febf74a029176b55ba63b91cd7648ccfe19f9edf8"),
    Triple("android-frozen-scheduled-today-refresh-host-frames-v1.json", 61188, "e6cff01f4b22b2489512bf3ccf1ec6b6d7cfbf06502e2a093721704c6193be16"),
    Triple("android-frozen-scheduled-two-day-range-host-frames-v1.json", 142750, "0a91130301e0260df73702c0f93d15e1fa00d1918cf43905941b59a1891b989d"),
    Triple("android-frozen-foreground-update-payload-host-frames-v1.json", 80575, "73550c1bee1aaa211fa58232fcf6a29c0332a96a7c981846052fa93a8acd279c"),
    Triple("android-frozen-direct-update-native-capture-v1.json", 48613, "c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588"),
    Triple("android-frozen-direct-append-native-capture-v1.json", 48433, "e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f"),
    Triple("android-frozen-native-capture-v1.json", 40022, "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92"),
    Triple("android-frozen-foreground-markdown-owner-v1.json", 6992, "e21e06adf2ae840bff49e16faf1c4fc401c6a93a11c534ffd24359860d5883bb"),
    Triple("android-frozen-foreground-custom-date-key-owner-v1.json", 9010, "1e3a644f19bdc3dfac71f1d36bf0e570503a5d9cac8c361ca9988a88f8c02bab"),
    Triple("android-frozen-scheduled-first-capture-host-frames-v1.json", 11203, "244980d6a69a33c9af7031416047a52e61c1365814ec7a14f4a329fdfd817198"),
    Triple("android-frozen-scheduled-singleton-family-host-frames-v1.json", 33231, "c2df895d814452975dbe32b7a9ee259dec7c5e22d413f3a2ffe152a5fe524a1e"),
    Triple("android-frozen-scheduled-mixed-body-host-frames-v1.json", 32711, "357e92921c8ae081125c420c90baf2ded85dcae43810e1a8ce79e2162e519397"),
    Triple("android-frozen-foreground-journal-alternate-four-formats-host-frames-v1.json", 19230, "5bad0fd0b1f10136a6189470572b07c134f9729ca387f43e8631669de301166a"),
    Triple("android-frozen-foreground-journal-filename-host-frames-v1.json", 19058, "0d86942273e59bad68dadbb619b5c47ac42360e080fb5a31e47b563d8d3dec7b"),
    Triple("android-frozen-foreground-grouped-detail-host-frames-v1.json", 110932, "df99f75de089153dcf64f84e272a3142e6e763a450f3dfde5b1ceef72fd22465"),
    Triple("android-frozen-foreground-append-host-frames-v1.json", 22622, "06908696f652910733ef830db500369d16ba7df2eae544f9a58a6be3a129e101"),
    Triple("android-frozen-foreground-rich-aliases-host-frames-v1.json", 76459, "27d955c93dd304c28af2137c199ea2523d5329c5e774363304fff692a51dd870"),
    Triple("android-frozen-foreground-step-format-family-host-frames-v1.json", 838178, "0c050af6d221df66209b1f4a836e69f394789cdc0c234e5e27d07345c1030171"),
    Triple("android-frozen-foreground-step-metadata-off-masks-host-frames-v1.json", 605799, "4e850f3f2573894475128cb491f18435a745aaa7ac4da17b21ba564a326e385a"),
    Triple("android-frozen-foreground-metadata-pair-host-frames-v1.json", 76201, "28d85ae5e5bd8dc094a28a2ad07453a74b14bf1e450352d9085627e5cd4273fb"),
    Triple("android-frozen-foreground-journal-pair-host-frames-v1.json", 58994, "49fe92f9b202494929fb568514330477d5f6e75fba84e4c52f3d6bf1d953eedb"),
    Triple("android-frozen-foreground-format-subsets-v1.json", 23923, "5f4ecf42f2b829ef7997eb5732bf169fd263721cb03b673861cd24609c0a4af3"),
    Triple("android-frozen-foreground-format-subsets-host-frames-v1.json", 80798, "86c3c686e6af19559e3cd7a20606b2cafc8b0f16c0ec89afb8ec87b8346cacf7"),
    Triple("android-frozen-iso-week-native-capture-v1.json", 9268, "41b3a3263a0bf2a747cd35d4c3011a9159cb940b3138b293cf9d8d836831c67d"),
    Triple("android-frozen-foreground-step-iso-week-masks-host-frames-v1.json", 203602, "9c292f66df1e9c27b5e0ae11a00bef1674993a1a3a6e3ee978eee27483b03483"),
    Triple("android-frozen-foreground-step-iso-week-rollover-host-frames-v1.json", 53980, "bbb6981963dc2a396a5861c06d64714ecc03a19fc142f148d38baf9ef69233e9"),
    Triple("android-frozen-foreground-step-year-month-host-frames-v1.json", 26955, "4deb18288a81c484a357755d4c8534c3415a61c4d265a2282432e394ffcc6f14"),
    Triple("android-frozen-foreground-step-year-month-four-formats-host-frames-v1.json", 16736, "f37f8384887c8bfd89fa18cf7f8ecb06b4889ec41151d693c8ac9c5c8984f090"),
    Triple("android-frozen-foreground-step-year-and-month-host-frames-v1.json", 53464, "ae7ba7cbe0cd01c5f0e465fb62e72162aaaa38288dcc4e9e71457ad9d3420068"),
    Triple("android-frozen-foreground-fresh-la-pair-host-frames-v1.json", 50751, "715abb9888113a2e6c18d49efbdd2ef7580ea52acad570c9e0f8443b87c55084"),
    Triple("android-frozen-foreground-three-day-steps-host-frames-v1.json", 87389, "0c8eb5f7d08c6c0901fb70ff7a90faba51a8499af9ab2248af7a7c78f000a695"),
    Triple("android-frozen-foreground-step-range-masks-host-frames-v1.json", 547754, "6de290a550403a8193ad5647c3e614267a95ec0d78a36e9668935d61a1ec8076"),
    Triple("android-frozen-nonautc-local-native-capture-v1.json", 18957, "11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381"),
    Triple("android-frozen-metadata-disabled-native-capture-v1.json", 9124, "c0a003b5bb43b252d22b308966e89d19944dad146ebc6a884693f47b96cc54f7"),
    Triple("android-frozen-persisted-workout-owner-host-frames-v1.json", 16552, "e9c556d875485ae7a3b59f70aae562525599bfea2c4febd03f21588e313a2ded"),
    Triple("android-frozen-api-native-capture-v1.json", 138816, "421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e"),
    Triple("android-frozen-manual-api-steps-no-data-owner-v1.json", 12000, "2908640144de91679d281e0946c81758249b8d2ff08afd7a88f6d65806ea839f"),
    Triple("android-frozen-manual-api-two-success-owner-v1.json", 15253, "84cb5c9365379c1a43f48f6a76be5b82d32146863ed9b9ad089896fe5f35d86c"),
    Triple("android-frozen-manual-api-three-day-native-capture-v1.json", 26456, "0f96af3791b1f3f8be956a923ccd1c73ef18092f112afde137908892e59ebbd5"),
    Triple("android-frozen-manual-api-three-day-host-frames-v1.json", 19079, "f4b9aace61a9a13dedbd62f365e2cfd0385a4236477bcda593fd1127b45c48c8"),
    Triple("android-frozen-manual-api-eight-day-native-capture-v1.json", 46371, "f0f2dea27360dce566ecdd2fe90e0f67579deafec922a39eaf6eb6d6f080f6c2"),
    Triple("android-frozen-manual-api-eight-day-host-frames-v1.json", 47156, "6132790241682fa1ba8a84e55926023162b375c7245ad7d76eb70f805334e46f"),
    Triple("android-frozen-manual-api-contiguous-success-host-frames-v1.json", 235306, "72a8e0220dd9427a0a00276d2e1433a44163ce29247ece8a6cd070cdde8b2397"),
)
val fixtureAssets = layout.buildDirectory.dir("generated/synthetic-test-assets")
val packageFixture = tasks.register("packageSyntheticPlannerFixture") {
    inputs.files(fixtures.map { (name, _, _) -> fixtureDirectory.file(name) })
    inputs.property("fixtureInventory", fixtures.map { (name, size, sha) -> "$name:$size:$sha" })
    outputs.dir(fixtureAssets)
    doLast {
        val output = fixtureAssets.get()
        for ((name, size, expectedSha) in fixtures) {
            val bytes = fixtureDirectory.file(name).asFile.readBytes()
            val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
            check(bytes.size == size && sha == expectedSha) { "Frozen planner fixture changed: $name" }
            val target = output.file(name).asFile
            target.parentFile.mkdirs()
            target.writeBytes(bytes)
        }
        val declared = fixtures.mapTo(mutableSetOf()) { it.first }
        for (stale in output.asFile.listFiles().orEmpty().filter { it.name !in declared }) {
            check(stale.isFile && stale.delete()) { "Failed to remove stale staged planner fixture: ${stale.name}" }
        }
    }
}
val setupFixture = rootProject.layout.projectDirectory.file(
    "../../packages/contracts/shared-setup/v2/fixtures/transaction-scenarios-v1.json",
)
val setupBundle = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/build/shared-setup-host-conformance/shared-setup-candidate-host.js",
)
val setupEntry = layout.projectDirectory.file("src/androidTest/js/shared-setup-candidate-entry.js")
val setupGlue = rootProject.layout.projectDirectory.file("typescript-host/src/main/js/daily-shadow-native-glue.js")
val setupAssets = layout.buildDirectory.dir("generated/shared-setup-test-assets")
val setupPreviewFixtures = mapOf(
    "android-shared-setup-v2.json" to "1072b48321ec8a3a19c3dfd900108bac0527df62c57d0fd326ca82488ded72d0",
    "apple-shared-setup-v2.json" to "51c4151a040f487cc1f1b1fff1fa9cd0dc7891babf1395d5e1c5ade58e7807c0",
).mapKeys { (name, _) -> setupFixture.asFile.resolveSibling(name) }
val setupAssertionSources = layout.buildDirectory.dir("generated/shared-setup-test-sources")
val prepareSetupAssertions = tasks.register<Sync>("prepareSharedSetupCandidateAssertions") {
    from(rootProject.layout.projectDirectory.file(
        "app/src/test/java/com/healthmd/sharedsetup/SharedSetupCandidateAssertions.kt",
    ))
    into(setupAssertionSources)
}
val packageSetupFixture = tasks.register("packageSharedSetupCandidateFixture") {
    dependsOn(":typescript-host:buildHealthMdRegistryBundle")
    inputs.files(setupFixture, setupBundle, setupEntry, setupGlue)
    inputs.files(setupPreviewFixtures.keys)
    outputs.dir(setupAssets)
    doLast {
        val source = setupFixture.asFile.readBytes()
        val sha = MessageDigest.getInstance("SHA-256").digest(source).joinToString("") { "%02x".format(it.toInt() and 255) }
        check(source.size == 24794 && sha == "2f72266daa4ac8d0a61e724b7eb9cada5528593d50f5b8f0de28dff4bb5d9deb") {
            "Frozen Shared Setup transaction fixture changed"
        }
        val directory = setupAssets.get()
        directory.asFile.mkdirs()
        directory.file("transaction-scenarios-v1.json").asFile.writeBytes(source)
        for ((file, expected) in setupPreviewFixtures) {
            val bytes = file.readBytes()
            val digest = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
            check(digest == expected) { "Frozen Shared Setup preview fixture changed: ${file.name}" }
            directory.file(file.name).asFile.writeBytes(bytes)
        }
        directory.file("healthmd-shared-setup-candidate.android.js").asFile.writeText(
            setupBundle.asFile.readText() +
                "\nconst sharedSetupFixture = " + source.toString(Charsets.UTF_8) + ";\n" +
                setupEntry.asFile.readText() + "\n" + setupGlue.asFile.readText(),
        )
    }
}
fun packageComparisonHost(
    task: String,
    name: String,
    entry: RegularFile = layout.projectDirectory.file("src/androidTest/js/$name-entry.js"),
) =
    layout.buildDirectory.dir("generated/$name-test-assets").let { assets ->
        val bundle = rootProject.layout.projectDirectory.file(
            "../../packages/healthmd-typescript/build/$name-host-conformance/$name-host.js",
        )
        val packageTask = tasks.register(task) {
            dependsOn(":typescript-host:buildHealthMdRegistryBundle")
            inputs.files(bundle, entry, setupGlue)
            outputs.dir(assets)
            doLast {
                val destination = assets.get().file("healthmd-$name.android.js").asFile
                destination.parentFile.mkdirs()
                destination.writeBytes(
                    bundle.asFile.readBytes() + byteArrayOf(10) + entry.asFile.readBytes() +
                        byteArrayOf(10) + setupGlue.asFile.readBytes(),
                )
            }
        }
        assets to packageTask
    }
val (overlapAssets, packageOverlapHost) = packageComparisonHost("packageProfileOverlapHost", "profile-overlap")
val (composerAssets, packageComposerHost) = packageComparisonHost(
    "packageComposerDraftHost", "automation-composer-draft",
    rootProject.layout.projectDirectory.file("typescript-host/src/main/js/automation-composer-draft-entry.js"),
)
val (archiveEndpointAttentionAssets, packageArchiveEndpointAttentionHost) = packageComparisonHost(
    "packageArchiveEndpointAttentionHost", "archive-endpoint-attention",
    rootProject.layout.projectDirectory.file("typescript-host/src/main/js/archive-endpoint-attention-entry.js"),
)
val archiveEndpointAttentionCaseAssets = layout.buildDirectory.dir("generated/archive-endpoint-attention-cases")
val archiveEndpointAttentionCases = rootProject.layout.projectDirectory.file(
    "../../packages/healthmd-typescript/tests/fixtures/archive-endpoint-attention-v1.json",
)
val packageArchiveEndpointAttentionCases = tasks.register<Sync>("packageArchiveEndpointAttentionCases") {
    from(archiveEndpointAttentionCases)
    into(archiveEndpointAttentionCaseAssets)
    doFirst {
        val bytes = archiveEndpointAttentionCases.asFile.readBytes()
        val sha = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it.toInt() and 255) }
        check(bytes.size == 1982 && sha == "a3d841eab5baf8e7fd0b2bed4142064f08cdb1361e7bed9b12006133b1ce0c47") {
            "Frozen Archive endpoint attention cases changed"
        }
    }
}
android {
    namespace = "com.healthmd.migration.plannerconformance"
    testNamespace = defaultTestPackage
    compileSdk = 36
    defaultConfig {
        minSdk = 28
        targetSdk = 36
        testInstrumentationRunner = runner
        if (testPackage != defaultTestPackage) testApplicationId = testPackage
        providers.gradleProperty("healthmd.ciAbi").orNull?.let {
            require(it in setOf("arm64-v8a", "x86_64"))
            ndk.abiFilters += it
        }
    }
    sourceSets.getByName("androidTest").assets.srcDir(fixtureAssets)
    sourceSets.getByName("androidTest").assets.srcDir(setupAssets)
    sourceSets.getByName("androidTest").assets.srcDir(overlapAssets)
    sourceSets.getByName("androidTest").assets.srcDir(composerAssets)
    if (archiveEndpointAttentionFixture) {
        sourceSets.getByName("androidTest").assets.srcDir(archiveEndpointAttentionAssets)
        sourceSets.getByName("androidTest").assets.srcDir(archiveEndpointAttentionCaseAssets)
    }
    sourceSets.getByName("androidTest").java.srcDir(setupAssertionSources)
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}
dependencies {
    androidTestImplementation(files(filteredJar).builtBy(prepareOwnerJar))
    androidTestImplementation(project(":typescript-host"))
    androidTestImplementation(project(":healthmd-core"))
    androidTestImplementation(project(":direct-protocol")) {
        // The isolated observer uses the artifact DTOs without loading the crypto provider.
        exclude(group = "org.bouncycastle", module = "bcprov-jdk18on")
    }
    androidTestImplementation(libs.kotlinx.serialization.json)
    androidTestImplementation(libs.kotlinx.coroutines.android)
    androidTestImplementation(libs.datastore.preferences)
    androidTestImplementation(libs.truth)
    androidTestImplementation("javax.inject:javax.inject:1")
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.androidx.test.ext)
    androidTestImplementation(libs.androidx.test.runner)
}
tasks.matching { it.name == "preDebugAndroidTestBuild" }.configureEach {
    dependsOn(prepareOwnerJar, packageFixture, packageSetupFixture, prepareSetupAssertions, packageOverlapHost, packageComposerHost)
    if (archiveEndpointAttentionFixture) {
        dependsOn(packageArchiveEndpointAttentionHost, packageArchiveEndpointAttentionCases)
    }
}
tasks.withType<org.jetbrains.kotlin.gradle.tasks.KotlinCompile>()
    .matching { it.name == "compileDebugAndroidTestKotlin" }.configureEach {
        dependsOn(prepareOwnerJar)
        compilerOptions.freeCompilerArgs.add(filteredJar.map { "-Xfriend-paths=${it.asFile.absolutePath}" })
    }
// Manifest failure prevents APK packaging. This is a strict allowlist, not a list of examples.
tasks.matching { it.name == "processDebugAndroidTestManifest" }.configureEach {
    doLast {
        val manifest = layout.buildDirectory.file("intermediates/packaged_manifests/debugAndroidTest/processDebugAndroidTestManifest/AndroidManifest.xml").get().asFile
        val factory = DocumentBuilderFactory.newInstance()
        factory.isNamespaceAware = true
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        val document = factory.newDocumentBuilder().parse(manifest)
        val ns = "http://schemas.android.com/apk/res/android"
        val root = document.documentElement
        check(root.getAttribute("package") == testPackage)
        for (tag in listOf("provider", "service", "receiver", "activity", "activity-alias")) {
            check(document.getElementsByTagName(tag).length == 0) { "Unexpected synthetic component: $tag" }
        }
        val apps = document.getElementsByTagName("application")
        check(apps.length == 1)
        val app = apps.item(0) as org.w3c.dom.Element
        check(app.getAttributeNS(ns, "name") == "android.app.Application")
        check(app.getAttributeNS(ns, "allowBackup") == "false")
        val permissions = document.getElementsByTagName("uses-permission")
        for (i in 0 until permissions.length) {
            val permission = permissions.item(i) as org.w3c.dom.Element
            check(permission.getAttributeNS(ns, "name") == "$testPackage.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION")
        }
        val instrumentations = document.getElementsByTagName("instrumentation")
        check(instrumentations.length == 1)
        val instrumentation = instrumentations.item(0) as org.w3c.dom.Element
        check(instrumentation.getAttributeNS(ns, "name") == runner)
        check(instrumentation.getAttributeNS(ns, "targetPackage") == testPackage)
    }
}
