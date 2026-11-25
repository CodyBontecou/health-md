package com.healthmd.typescripthost;

import static org.junit.Assert.*;
import android.app.Application;
import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.Base64;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Synthetic library-only runtime probes. Running requires a separate explicit emulator opt-in. */
@RunWith(AndroidJUnit4.class)
public final class HealthMdDailyShadowHostRuntimeTest {
    private static final String FIXTURE_SHA256 = "43eada4081b1bff8a05d55ede6948bee666dbe79a519a8d524113b9cc27d9b92";
    private static Context isolatedContext() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("isolated synthetic Application", Application.class, context.getApplicationContext().getClass());
        return context;
    }
    private static String sha256(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder result = new StringBuilder();
        for (byte b : digest) result.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
        return result.toString();
    }
    private static JSONObject control(String op) throws Exception {
        return new JSONObject().put("version", 1).put("op", op);
    }
    private static Object execute(HealthMdDailyShadowHost host, JSONObject control, String chunk) throws Exception {
        JSONObject envelope = new JSONObject(host.execute(control.toString(), chunk));
        assertTrue("synthetic control rejected", envelope.getBoolean("ok"));
        return envelope.get("result");
    }
    private static void upload(HealthMdDailyShadowHost host, String kind, int ordinal, String text) throws Exception {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        JSONObject begun = (JSONObject) execute(host, control("beginInput").put("kind", kind)
                .put("ordinalDecimal", Integer.toString(ordinal)).put("byteCountDecimal", Integer.toString(bytes.length))
                .put("sha256", sha256(bytes)), "");
        String upload = begun.getString("upload");
        assertEquals("0", begun.getString("acceptedOffsetDecimal"));
        for (int offset = 0; offset < bytes.length; offset += 65536) {
            byte[] chunk = Arrays.copyOfRange(bytes, offset, Math.min(bytes.length, offset + 65536));
            JSONObject appended = (JSONObject) execute(host, control("appendInput").put("upload", upload)
                    .put("offsetDecimal", Integer.toString(offset)), Base64.getEncoder().encodeToString(chunk));
            assertEquals(Integer.toString(offset + chunk.length), appended.getString("acceptedOffsetDecimal"));
        }
        execute(host, control("commitInput").put("upload", upload), "");
    }
    private static byte[] read(HealthMdDailyShadowHost host, boolean artifact, int index, int length) throws Exception {
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            for (int offset = 0; offset < length; offset += 65536) {
                JSONObject command = control(artifact ? "readArtifact" : "readSemanticResult")
                        .put("offsetDecimal", Integer.toString(offset)).put("maximumBytes", Math.min(65536, length - offset));
                if (artifact) command.put("index", index);
                JSONObject result = (JSONObject) execute(host, command, "");
                assertEquals(Integer.toString(offset), result.getString("offsetDecimal"));
                byte[] chunk = Base64.getDecoder().decode(result.getString("chunkBase64"));
                assertEquals(Math.min(65536, length - offset), chunk.length);
                output.write(chunk);
            }
            return output.toByteArray();
        }
    }
    private static JSONArray cases() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] bytes;
        try (InputStream input = context.getAssets().open("android-frozen-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public synthetic fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            bytes = output.toByteArray();
        }
        assertEquals("immutable Kotlin capture", FIXTURE_SHA256, sha256(bytes));
        JSONArray cases = new JSONObject(new String(bytes, StandardCharsets.UTF_8)).getJSONArray("cases");
        assertEquals(2, cases.length()); return cases;
    }
    private static void registryProbe(HealthMdRegistryHost host) throws Exception {
        String request = "{\"profile_id\":\"apple_health_data_v8\",\"registry_version\":1,"
                + "\"registry_sha256\":\"56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99\"}";
        JSONObject result = new JSONObject(host.execute(request));
        assertTrue("registry host remains usable in shared RN process", result.getBoolean("ok"));
    }
    @Test public void automationSentenceMatchesBothFrozenNativeProjections() throws Exception {
        Context context = isolatedContext();
        Assume.assumeTrue("isolated automation sentence APK",
                HealthMdDailyShadowHost.AUTOMATION_SENTENCE_FIXTURE_PACKAGE.equals(context.getPackageName()));
        JSONObject fixture = readSentenceFixture(context, "automation-sentence-native-v1.json",
                "d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c");
        JSONArray cases = fixture.getJSONArray("cases");
        JSONArray periods = fixture.getJSONArray("periods");
        assertEquals(15, cases.length());
        assertEquals(26, periods.length());
        try (HealthMdDailyShadowHost host = HealthMdDailyShadowHost.forAutomationSentenceFixture(context)) {
            JSONObject rejected = new JSONObject(host.execute("[\"sentence\",15]", ""));
            assertFalse(rejected.getBoolean("ok"));
            assertEquals("automation_sentence_request_rejected", rejected.getJSONObject("error").getString("code"));
            for (int i = 0; i < cases.length(); i++) {
                JSONObject sample = cases.getJSONObject(i);
                String apple = normalizedSentence(sample.getJSONArray("apple")).toString();
                String android = normalizedSentence(sample.getJSONArray("android")).toString();
                Object actual = sentenceFixtureReply(host, "sentence", i);
                assertEquals("sentence fixture " + i, apple.equals(android) ? android : "null", actual.toString());
            }
            for (int i = 0; i < periods.length(); i++) {
                assertEquals(periods.getJSONArray(i).getString(1), sentenceFixtureReply(host, "period", i));
            }
        }
    }

    @Test public void automationOutputChoicesMatchBothFrozenNativeProjections() throws Exception {
        Context context = isolatedContext();
        Assume.assumeTrue("isolated automation sentence APK",
                HealthMdDailyShadowHost.AUTOMATION_SENTENCE_FIXTURE_PACKAGE.equals(context.getPackageName()));
        JSONObject fixture = readSentenceFixture(context, "automation-output-choices-native-v1.json",
                "a6e56898f91d4684f58a8ee57fdde8988c30b4a5f05b1a9ed9f17457262057fc");
        JSONArray cases = fixture.getJSONArray("cases");
        assertEquals(192, cases.length());
        assertEquals(2, fixture.getJSONArray("android_raw").length());
        try (HealthMdDailyShadowHost host = HealthMdDailyShadowHost.forAutomationSentenceFixture(context)) {
            JSONObject rejected = new JSONObject(host.execute("[\"output\",192]", ""));
            assertFalse(rejected.getBoolean("ok"));
            assertEquals("automation_sentence_request_rejected", rejected.getJSONObject("error").getString("code"));
            for (int i = 0; i < cases.length(); i++) {
                JSONArray row = cases.getJSONArray(i);
                boolean divergent = row.getString(0).equals("composer") && row.getInt(1) == 0;
                JSONArray expected = new JSONArray().put(divergent ? JSONObject.NULL : row.getJSONArray(4))
                        .put(divergent ? JSONObject.NULL : row.getJSONArray(5));
                assertEquals("output fixture " + i, expected.toString(), sentenceFixtureReply(host, "output", i).toString());
            }
            for (int i = 0; i < 2; i++) {
                assertEquals(JSONObject.NULL, sentenceFixtureReply(host, "output-raw", i));
            }
        }
    }

    @Test public void automationRangesMatchBothFrozenNativeProjections() throws Exception {
        Context context = isolatedContext();
        Assume.assumeTrue("isolated automation sentence APK",
                HealthMdDailyShadowHost.AUTOMATION_SENTENCE_FIXTURE_PACKAGE.equals(context.getPackageName()));
        JSONArray cases = readSentenceFixture(context, "automation-range-native-v1.json",
                "eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02").getJSONArray("cases");
        assertEquals(114, cases.length());
        try (HealthMdDailyShadowHost host = HealthMdDailyShadowHost.forAutomationSentenceFixture(context)) {
            JSONObject rejected = new JSONObject(host.execute("[\"range\",114]", ""));
            assertFalse(rejected.getBoolean("ok"));
            assertEquals("automation_sentence_request_rejected", rejected.getJSONObject("error").getString("code"));
            for (int i = 0; i < cases.length(); i++) {
                JSONArray row = cases.getJSONArray(i);
                JSONArray actual = (JSONArray) sentenceFixtureReply(host, "range", i);
                assertEquals(2, actual.length());
                for (int owner = 0; owner < 2; owner++) {
                    JSONArray nativeRange = row.getJSONArray(5 + owner);
                    String label = nativeRange.getString(0);
                    boolean rolling = nativeRange.getString(nativeRange.length() - 1).equals("multi");
                    long count = rolling ? Long.parseLong(label.split(" ")[2].replace(",", "")) : 1;
                    JSONArray expected = new JSONArray().put(rolling ? "rolling" : label).put(count);
                    assertEquals("range fixture " + i + " owner " + owner, expected.toString(),
                            actual.getJSONArray(owner).toString());
                }
            }
        }
    }

    private static JSONObject readSentenceFixture(Context context, String name, String digest) throws Exception {
        byte[] bytes;
        try (InputStream input = context.getAssets().open(name);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int count; (count = input.read(chunk)) != -1;) {
                assertTrue("bounded synthetic sentence fixture", output.size() + count <= 64 * 1024);
                output.write(chunk, 0, count);
            }
            bytes = output.toByteArray();
        }
        assertEquals("immutable sentence fixture", digest, sha256(bytes));
        return new JSONObject(new String(bytes, StandardCharsets.UTF_8));
    }

    private static Object sentenceFixtureReply(HealthMdDailyShadowHost host, String kind, int index) throws Exception {
        String request = new JSONArray().put(kind).put(index).toString();
        JSONObject envelope = new JSONObject(host.execute(request, ""));
        assertTrue("sentence fixture request completed", envelope.getBoolean("ok"));
        return envelope.get("result");
    }

    private static JSONArray normalizedSentence(JSONArray rows) throws Exception {
        JSONArray result = new JSONArray();
        for (int i = 0; i < rows.length(); i++) {
            JSONArray row = rows.getJSONArray(i);
            int last = result.length() - 1;
            if ("text".equals(row.getString(0)) && last >= 0 && "text".equals(result.getJSONArray(last).getString(0))) {
                JSONArray previous = result.getJSONArray(last);
                previous.put(1, previous.getString(1) + row.getString(1));
            } else {
                result.put(new JSONArray(row.toString()));
            }
        }
        return result;
    }

    // Run each method alone in a fresh instrumentation process to establish both cold-start orders.
    // Running the whole class proves both use orders/reuse, but cannot cold-start RN twice in one process.
    @Test public void mixedHostsRegistryThenDailyShareOneBootstrap() throws Exception {
        Context context = isolatedContext();
        try (HealthMdRegistryHost registry = new HealthMdRegistryHost(context);
                HealthMdDailyShadowHost daily = new HealthMdDailyShadowHost(context)) {
            registryProbe(registry);
            execute(daily, control("open").put("operation", "android_frozen_v4_daily_overwrite_shadow"), "");
            registryProbe(registry);
            execute(daily, control("disposeSession"), "");
            execute(daily, control("disposeSession"), "");
        }
        try (HealthMdRegistryHost next = new HealthMdRegistryHost(context)) { registryProbe(next); }
    }
    @Test public void mixedHostsDailyThenRegistryShareOneBootstrap() throws Exception {
        Context context = isolatedContext();
        try (HealthMdDailyShadowHost daily = new HealthMdDailyShadowHost(context);
                HealthMdRegistryHost registry = new HealthMdRegistryHost(context)) {
            execute(daily, control("open").put("operation", "android_frozen_v4_daily_overwrite_shadow"), "");
            registryProbe(registry);
            execute(daily, control("disposeSession"), "");
            registryProbe(registry);
        }
        try (HealthMdDailyShadowHost next = new HealthMdDailyShadowHost(context)) {
            execute(next, control("open").put("operation", "android_frozen_v4_daily_overwrite_shadow"), "");
            execute(next, control("disposeSession"), "");
        }
    }
    @Test public void packagedHermesOwnsActualCapturedSemanticAndAllFourArtifacts() throws Exception {
        JSONArray cases = cases();
        for (int caseIndex = 0; caseIndex < cases.length(); caseIndex++) {
            JSONObject sample = cases.getJSONObject(caseIndex);
            try (HealthMdDailyShadowHost host = new HealthMdDailyShadowHost(isolatedContext())) {
                execute(host, control("open").put("operation", "android_frozen_v4_daily_overwrite_shadow"), "");
                upload(host, "semantic_configuration", 0, sample.getString("semantic_configuration_utf8"));
                JSONArray batches = sample.getJSONArray("semantic_batches_utf8");
                for (int i = 0; i < batches.length(); i++) upload(host, "semantic_batch", i, batches.getString(i));
                JSONObject semantic = (JSONObject) execute(host, control("semanticDescriptor"), "");
                byte[] expectedSemantic = sample.getString("semantic_result_utf8").getBytes(StandardCharsets.UTF_8);
                assertEquals("semantic byte count case " + caseIndex, Integer.toString(expectedSemantic.length), semantic.getString("byteCountDecimal"));
                assertEquals("semantic digest case " + caseIndex, sha256(expectedSemantic), semantic.getString("sha256"));
                byte[] actualSemantic = read(host, false, 0, expectedSemantic.length);
                // Length+SHA assertions avoid reporting synthetic contents in test failure output.
                assertEquals(expectedSemantic.length, actualSemantic.length);
                assertEquals(sha256(expectedSemantic), sha256(actualSemantic));
                assertTrue("exact semantic bytes case " + caseIndex, Arrays.equals(expectedSemantic, actualSemantic));
                upload(host, "render_configuration", 0, sample.getString("render_configuration_utf8"));
                batches = sample.getJSONArray("render_batches_utf8");
                for (int i = 0; i < batches.length(); i++) upload(host, "render_batch", i, batches.getString(i));
                JSONObject header = (JSONObject) execute(host, control("finishPlan"), "");
                JSONObject expectedPlan = new JSONObject(sample.getString("artifact_plan_utf8"));
                JSONArray items = expectedPlan.getJSONArray("items");
                assertEquals(4, items.length()); assertEquals(items.length(), header.getInt("artifactCount"));
                assertEquals(expectedPlan.getString("request_id"), header.getString("requestId"));
                assertEquals(expectedPlan.getString("session_id"), header.getString("sessionId"));
                assertEquals(expectedPlan.getString("total_byte_count"), header.getString("totalByteCountDecimal"));
                for (int i = 0; i < items.length(); i++) {
                    JSONObject expected = items.getJSONObject(i);
                    JSONObject actual = (JSONObject) execute(host, control("artifactDescriptor").put("index", i), "");
                    for (String[] names : new String[][] {{"artifact_id","artifactId"},{"relative_path","relativePath"},
                            {"media_type","mediaType"},{"write_mode","writeMode"},{"sha256","sha256"},{"byte_count","byteCountDecimal"}}) {
                        assertEquals("artifact field " + i + " " + names[0], expected.getString(names[0]), actual.getString(names[1]));
                    }
                    byte[] bytes = read(host, true, i, expected.getInt("byte_count"));
                    assertEquals(expected.getInt("byte_count"), bytes.length);
                    assertEquals(expected.getString("sha256"), sha256(bytes));
                    byte[] expectedBytes = Base64.getDecoder().decode(expected.getString("content_base64"));
                    assertTrue("exact ordered artifact bytes " + i, Arrays.equals(expectedBytes, bytes));
                }
                execute(host, control("disposeSession"), "");
            }
        }
    }
    @Test public void packagedHermesMatchesBothQualifiedForegroundDatesInOrder() throws Exception {
        Context context = isolatedContext();
        Context tests = InstrumentationRegistry.getInstrumentation().getContext();
        String operation = "android_frozen_v4_daily_overwrite_shadow";
        byte[] fixture;
        try (InputStream input = tests.getAssets().open("android-frozen-two-day-foreground-host-frames-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192];
            for (int count; (count = input.read(chunk)) != -1;) {
                assertTrue("bounded two-day foreground corpus", output.size() + count <= 262144);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(129973, fixture.length);
        assertEquals("d0f014cdfa82f08f6176d7b3aba1d436140631629186130cf3510b42878df535", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_two_day_foreground_host_frames", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        assertEquals(1, corpus.getInt("native_range_capture_count"));
        assertEquals(operation, corpus.getString("operation"));

        try (HealthMdRegistryHost host = new HealthMdRegistryHost(context)) {
            String result = host.execute(corpus.getString("registry_request_utf8"));
            byte[] expected = corpus.getString("registry_response_utf8").getBytes(StandardCharsets.UTF_8);
            byte[] actual = result.getBytes(StandardCharsets.UTF_8);
            assertEquals(expected.length, actual.length);
            assertEquals(sha256(expected), sha256(actual));
            assertTrue("exact Kotlin-planner authority bytes", Arrays.equals(expected, actual));
        }

        JSONArray captures = corpus.getJSONArray("cases");
        String[] dates = {"2026-03-15", "2026-03-16"};
        String[] suffixes = {".md", "-bases.md", ".json", ".csv"};
        assertEquals(dates.length, captures.length());
        for (int index = 0; index < dates.length; index++) {
            JSONObject capture = captures.getJSONObject(index);
            assertEquals("foreground-" + dates[index], capture.getString("id"));
            assertEquals(dates[index], capture.getString("owner_date"));
            JSONObject plan = new JSONObject(capture.getString("artifact_plan_utf8"));
            JSONArray artifacts = plan.getJSONArray("items");
            assertEquals(suffixes.length, artifacts.length());
            for (int i = 0; i < suffixes.length; i++) {
                assertEquals("health/" + dates[index] + suffixes[i], artifacts.getJSONObject(i).getString("relative_path"));
                assertEquals("overwrite", artifacts.getJSONObject(i).getString("write_mode"));
            }
            assertPlanScenario(capture, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8",
                    4, "local.foreground.two-day.steps", operation);
        }
    }

    @Test public void packagedHermesMatchesHistoricalProviderSleepWithSessionBounds() throws Exception {
        isolatedContext();
        Context tests = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = tests.getAssets().open("android-frozen-provider-sleep-host-frames-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int count; (count = input.read(chunk)) != -1;) {
                assertTrue("bounded historical sleep corpus", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(19329, fixture.length);
        assertEquals("e06ebe4508bdbaf4d4d30bcee5a6d207b12dd7a56cb22b681673056771da0e76", sha256(fixture));
        JSONObject capture = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_historical_provider_sleep_host_frames", capture.getString("schema"));
        assertEquals(1, capture.getInt("schema_version"));
        assertEquals("health_connect", capture.getString("provider"));
        assertEquals("2026-03-15", capture.getString("owner_date"));
        assertPlanScenario(capture, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8",
                4, "local.historical.provider.sleep", "android_frozen_v4_daily_overwrite_shadow");
    }

    /** New API scope: authorize this method's ten synthetic scenarios separately from local4. */
    @Test public void packagedHermesApiLaneMatchesFrozenNativeCandidateFixtures() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-api-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public API fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(138816, fixture.length);
        assertEquals("421c6615663835913c19bd7c057bdfd96877632e787c563c92bf3b560de2657e", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        int originalCases = 0, candidateCases = 0, combinedCases = 0;
        for (int sample = 0; sample < cases.length(); sample++) {
            JSONArray variants = cases.getJSONObject(sample).getJSONArray("variants");
            assertEquals(2, variants.length());
            for (int variantIndex = 0; variantIndex < variants.length(); variantIndex++) {
                JSONObject variant = variants.getJSONObject(variantIndex);
                String originalClass = "original.default_false";
                String candidateClass = variant.getString("input_policy");
                assertEquals("candidate.native_api_units.v1", candidateClass);
                assertTrue(variant.getBoolean("native_api_units"));
                assertFalse("two retained input-policy classes", originalClass.equals(candidateClass));
                assertApiScenario(variant, "original_default_false_render_configuration_utf8",
                        "original_default_false_render_batches_utf8", "original_default_false_rust_plan_utf8", 2, originalClass);
                originalCases++;
                assertApiScenario(variant, "render_configuration_utf8", "render_batches_utf8",
                        "full_rust_artifact_plan_utf8", 2, candidateClass);
                candidateCases++;
            }
        }
        JSONArray derived = corpus.getJSONArray("derived_combined_five");
        JSONArray unchangedLocalCases = cases();
        assertEquals(2, derived.length());
        for (int i = 0; i < derived.length(); i++) {
            JSONObject combined = derived.getJSONObject(i);
            assertTrue("derived provenance remains explicit", combined.getString("source_kind").startsWith("Derived:"));
            assertTrue(combined.getBoolean("first_four_items_exact_unchanged"));
            String suffix = "-derived-local-four-plus-api";
            String id = combined.getString("id");
            assertTrue("recognized combined fixture identity", id.endsWith(suffix));
            String localId = id.substring(0, id.length() - suffix.length());
            JSONObject original = null;
            for (int j = 0; j < unchangedLocalCases.length(); j++) {
                JSONObject local = unchangedLocalCases.getJSONObject(j);
                if (localId.equals(local.getString("id"))) { assertNull(original); original = local; }
            }
            assertNotNull("unchanged actual local capture", original);
            JSONObject localPlan = new JSONObject(original.getString("artifact_plan_utf8"));
            JSONObject combinedPlan = new JSONObject(combined.getString("artifact_plan_utf8"));
            assertEquals(localPlan.getString("request_id"), combinedPlan.getString("request_id"));
            assertEquals(localPlan.getString("session_id"), combinedPlan.getString("session_id"));
            JSONArray firstFour = localPlan.getJSONArray("items");
            JSONArray combinedItems = combinedPlan.getJSONArray("items");
            assertEquals(4, firstFour.length()); assertEquals(5, combinedItems.length());
            for (int j = 0; j < firstFour.length(); j++) {
                JSONObject old = firstFour.getJSONObject(j), retained = combinedItems.getJSONObject(j);
                assertEquals(old.length(), retained.length());
                for (String key : new String[] {"artifact_id", "relative_path", "media_type", "write_mode",
                        "byte_count", "sha256", "content_base64"}) {
                    assertEquals("unchanged local fixture item " + j + " " + key, old.getString(key), retained.getString(key));
                }
                assertEquals("overwrite", retained.getString("write_mode"));
            }
            assertEquals("api_post", combinedItems.getJSONObject(4).getString("write_mode"));
            assertApiScenario(combined, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 5, "derived.combined_five");
            combinedCases++;
        }
        assertEquals(4, originalCases); assertEquals(4, candidateCases); assertEquals(2, combinedCases);
        assertEquals(10, originalCases + candidateCases + combinedCases);
    }

    /** Separate new eight-case failure scope; requires explicit authorization after APK build. */
    @Test public void packagedHermesFailureOnlyApiMatchesAllEightNativeProducerCases() throws Exception {
        assertFailureOnlyCases("android-frozen-api-failure-native-capture-v1.json", 106240,
                "2631568d3c3b8d01bcb49c38b09b4c8fae408318dc44d3ec127235ccc930a572", 8, "no_health_data");
    }

    @Test public void packagedHermesBeforeFirstUnlockApiMatchesExactNativeProducer() throws Exception {
        assertFailureOnlyCases("android-frozen-api-device-locked-native-capture-v1.json", 23770,
                "7fd3b19c1c2bd705e543af9e12f46572eec704457b83ed4f46c4277d6b841af7", 1, "device_locked");
    }

    private void assertFailureOnlyCases(String asset, int byteCount, String digest, int caseCount, String reason) throws Exception {
        isolatedContext();
        Context context = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = context.getAssets().open(asset);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public failure fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(byteCount, fixture.length);
        assertEquals(digest, sha256(fixture));
        JSONArray cases = new JSONObject(new String(fixture, StandardCharsets.UTF_8)).getJSONArray("cases");
        assertEquals(caseCount, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertFalse(sample.getBoolean("native_api_units"));
            assertEquals(0, sample.getInt("successful_capture_count"));
            assertEquals("UTC", sample.getString("calendar_time_zone"));
            JSONObject semantic = new JSONObject(sample.getString("semantic_result_utf8"));
            assertEquals("completed", semantic.getString("state"));
            assertEquals(1, semantic.getInt("next_batch_index"));
            assertEquals(0, semantic.getInt("records_accepted")); assertEquals(0, semantic.getInt("records_filtered"));
            for (String key : new String[] {"days", "rollups", "retained_extensions"}) assertEquals(0, semantic.getJSONArray(key).length());
            JSONArray semanticBatches = sample.getJSONArray("semantic_batches_utf8"); assertEquals(1, semanticBatches.length());
            JSONObject empty = new JSONObject(semanticBatches.getString(0));
            assertEquals(0, empty.getJSONArray("owner_dates").length()); assertEquals(0, empty.getJSONArray("records").length());
            JSONObject configuration = new JSONObject(sample.getString("render_configuration_utf8"));
            assertEquals("UTC", configuration.getString("calendar_time_zone"));
            JSONObject api = configuration.getJSONObject("api");
            JSONArray failures = api.getJSONArray("failed_date_details"); assertEquals(1, failures.length());
            JSONObject failure = failures.getJSONObject(0);
            assertEquals(reason, failure.getString("reason"));
            assertEquals(failure.getString("owner_date") + "T00:00:00Z", failure.getString("timestamp"));
            if ("device_locked".equals(reason)) {
                assertTrue(failure.isNull("error_details"));
                assertEquals(7, api.getInt("max_days_per_batch"));
                assertEquals(8388608, api.getInt("max_encoded_bytes"));
            } else if (!failure.isNull("error_details")) {
                String details = failure.getString("error_details");
                for (int j = 0; j < details.length(); j++) assertTrue(details.charAt(j) >= 0x20 && details.charAt(j) <= 0x7e);
            }
            JSONArray renderBatches = sample.getJSONArray("render_batches_utf8"); assertEquals(1, renderBatches.length());
            JSONObject emptyRender = new JSONObject(renderBatches.getString(0));
            assertEquals(0, emptyRender.getJSONArray("days").length()); assertTrue(emptyRender.getBoolean("final_batch"));
            JSONObject plan = new JSONObject(sample.getString("full_rust_artifact_plan_utf8"));
            assertEquals(1, plan.getJSONArray("items").length());
            assertEquals("api_post", plan.getJSONArray("items").getJSONObject(0).getString("write_mode"));
            assertApiScenario(sample, "render_configuration_utf8", "render_batches_utf8", "full_rust_artifact_plan_utf8", 1, "failure." + reason);
        }
    }

    /** Separate runtime permission gate: both captured models, details and all five batch controls. */
    @Test public void packagedHermesMixedApiMatchesAllTwentyNativeProducerCases() throws Exception {
        isolatedContext();
        Context context = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = context.getAssets().open("android-frozen-mixed-api-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public mixed fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(657297, fixture.length);
        assertEquals("683b9c82a49a569c2b260b564faa0b656a6d7f102de1fc3d2e73403daa9df53b", sha256(fixture));
        JSONArray cases = new JSONObject(new String(fixture, StandardCharsets.UTF_8)).getJSONArray("cases");
        assertEquals(20, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertTrue(sample.getBoolean("native_api_units"));
            assertEquals(1, sample.getInt("capture_count"));
            assertEquals(1, sample.getInt("successful_capture_count")); assertEquals(1, sample.getInt("failed_outcome_count"));
            assertEquals("UTC", sample.getString("calendar_time_zone"));
            JSONObject semantic = new JSONObject(sample.getString("semantic_result_utf8"));
            assertEquals(1, semantic.getJSONArray("days").length());
            JSONObject configuration = new JSONObject(sample.getString("render_configuration_utf8"));
            JSONObject api = configuration.getJSONObject("api");
            JSONArray failures = api.getJSONArray("failed_date_details"); assertEquals(1, failures.length());
            JSONObject failure = failures.getJSONObject(0);
            assertEquals("no_health_data", failure.getString("reason"));
            assertEquals(failure.getString("owner_date") + "T00:00:00Z", failure.getString("timestamp"));
            assertEquals(api.getString("date_range_start"), semantic.getJSONArray("days").getJSONObject(0).getString("owner_date"));
            assertEquals(api.getString("date_range_end"), failure.getString("owner_date"));
            assertEquals(java.time.LocalDate.parse(api.getString("date_range_start")).plusDays(1).toString(), failure.getString("owner_date"));
            if (!failure.isNull("error_details")) {
                String details = failure.getString("error_details");
                for (int j = 0; j < details.length(); j++) assertTrue(details.charAt(j) >= 0x20 && details.charAt(j) <= 0x7e);
            }
            JSONObject full = sample.getJSONObject("rust_native_units_full_plan");
            JSONArray all = full.getJSONArray("items");
            JSONArray nativeApi = sample.getJSONObject("native_api_plan").getJSONArray("items");
            assertTrue(nativeApi.length() >= 1 && nativeApi.length() <= 2);
            assertEquals(1 + nativeApi.length(), all.length());
            assertEquals("overwrite", all.getJSONObject(0).getString("write_mode"));
            for (int j = 0; j < nativeApi.length(); j++) {
                JSONObject expected = nativeApi.getJSONObject(j); JSONObject actual = all.getJSONObject(j + 1);
                assertEquals("api_post", actual.getString("write_mode"));
                for (String key : new String[] {"artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256", "content_base64"}) {
                    assertEquals("source-pinned mixed API projection " + key, expected.getString(key), actual.getString(key));
                }
            }
            JSONObject scenario = new JSONObject(sample.toString());
            scenario.put("mixed_full_plan_utf8", full.toString());
            assertApiScenario(scenario, "render_configuration_utf8", "render_batches_utf8", "mixed_full_plan_utf8", all.length(), "mixed.adjacent_no_health_data");
        }
    }

    /** Separate unrun permission gate: two successful adjacent days across all ten controls. */
    @Test public void packagedHermesTwoSuccessApiMatchesAllTenNativeProducerCases() throws Exception {
        isolatedContext();
        Context context = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = context.getAssets().open("android-frozen-two-success-api-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public two-success fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(430604, fixture.length);
        assertEquals("fbdabbfb52d74bcbd37f21851c7b989a65398f1c15a92b4aca54ad2cda8275d6", sha256(fixture));
        JSONArray cases = new JSONObject(new String(fixture, StandardCharsets.UTF_8)).getJSONArray("cases");
        assertEquals(10, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertTrue(sample.getBoolean("native_api_units"));
            assertEquals(1, sample.getInt("capture_count"));
            assertEquals(2, sample.getInt("successful_model_count"));
            assertEquals(0, sample.getInt("failed_outcome_count"));
            assertEquals("synthetic copy(date=first+1), not a second SDK capture", sample.getString("second_day_provenance"));
            assertEquals("UTC", sample.getString("calendar_time_zone"));
            JSONObject semantic = new JSONObject(sample.getString("semantic_result_utf8"));
            assertEquals("completed", semantic.getString("state")); assertEquals(2, semantic.getInt("next_batch_index"));
            JSONArray days = semantic.getJSONArray("days"); assertEquals(2, days.length());
            String firstDate = days.getJSONObject(0).getString("owner_date");
            String secondDate = days.getJSONObject(1).getString("owner_date");
            assertEquals(java.time.LocalDate.parse(firstDate).plusDays(1).toString(), secondDate);
            JSONArray semanticBatches = sample.getJSONArray("semantic_batches_utf8"); assertEquals(2, semanticBatches.length());
            for (int j = 0; j < semanticBatches.length(); j++) {
                JSONObject batch = new JSONObject(semanticBatches.getString(j));
                assertEquals(j, batch.getInt("batch_index")); assertEquals(j == 1, batch.getBoolean("final_batch"));
                assertEquals(1, batch.getJSONArray("owner_dates").length());
                assertEquals(days.getJSONObject(j).getString("owner_date"), batch.getJSONArray("owner_dates").getString(0));
            }
            JSONObject configuration = new JSONObject(sample.getString("render_configuration_utf8"));
            JSONObject api = configuration.getJSONObject("api");
            assertEquals(0, api.getJSONArray("failed_date_details").length());
            assertEquals(firstDate, api.getString("date_range_start")); assertEquals(secondDate, api.getString("date_range_end"));
            JSONObject full = new JSONObject(sample.getString("rust_native_units_full_plan"));
            JSONArray all = full.getJSONArray("items"), nativeApi = sample.getJSONObject("native_api_plan").getJSONArray("items");
            assertTrue(nativeApi.length() >= 1 && nativeApi.length() <= 2); assertEquals(2 + nativeApi.length(), all.length());
            for (int j = 0; j < 2; j++) {
                JSONObject helper = all.getJSONObject(j);
                assertEquals("health/" + days.getJSONObject(j).getString("owner_date") + ".json", helper.getString("relative_path"));
                assertEquals("overwrite", helper.getString("write_mode")); assertEquals("application/json", helper.getString("media_type"));
            }
            for (int j = 0; j < nativeApi.length(); j++) {
                JSONObject expected = nativeApi.getJSONObject(j), actual = all.getJSONObject(j + 2);
                assertEquals("api_post", actual.getString("write_mode"));
                for (String key : new String[] {"artifact_id", "relative_path", "media_type", "write_mode", "byte_count", "sha256", "content_base64"}) {
                    assertEquals("source-pinned two-success API projection " + key, expected.getString(key), actual.getString(key));
                }
            }
            assertApiScenario(sample, "render_configuration_utf8", "render_batches_utf8", "rust_native_units_full_plan",
                    all.length(), "two_success.native_api_units.v1");
        }
    }

    /** APPEND is a separate synthetic permission gate; no destination is opened or written. */
    @Test public void packagedHermesAppendMatchesBothNativeCapturedFourFormatPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-direct-append-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public APPEND fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(48433, fixture.length);
        assertEquals("e3876f139b5eee0ae761616225b7fb2704ccc99732a169f914fc1271452af98f", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_direct_append_native_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(i == 0 ? "steps-only" : "steps-body-bmi", sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertEquals(1, sample.getJSONObject("native_append_corroboration").getInt("capture_calls"));
            JSONObject configuration = new JSONObject(sample.getString("render_configuration_utf8"));
            assertEquals("append", configuration.getString("write_mode"));
            JSONObject plan = new JSONObject(sample.getString("artifact_plan_utf8"));
            JSONArray items = plan.getJSONArray("items");
            assertEquals(4, items.length());
            for (int j = 0; j < items.length(); j++) assertEquals("append", items.getJSONObject(j).getString("write_mode"));
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                    "direct.append", "android_frozen_v4_daily_append_shadow");
        }
    }

    /** One frozen detailed step APPEND plan, using the isolated native Hermes host. */
    @Test public void packagedHermesDetailedStepAppendMatchesFrozenNativeAndRust() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-step-detail-append-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded detailed Direct APPEND fixture", output.size() + count <= 16384);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(8793, fixture.length);
        assertEquals("c5ea61a2b2a0e36c68f560e99fa4ada871bdcd48f5c2847129ad026271b11812", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_detailed_append_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(1, cases.length());
        JSONObject sample = cases.getJSONObject(0);
        assertEquals("steps-granular", sample.getString("id"));
        assertEquals(1, sample.getInt("capture_count"));
        assertEquals("append", new JSONObject(sample.getString("render_configuration_utf8")).getString("write_mode"));
        JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
        assertEquals(1, items.length());
        assertEquals("append", items.getJSONObject(0).getString("write_mode"));
        assertEquals(269, items.getJSONObject(0).getInt("byte_count"));
        assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 1,
                "direct.append", "android_frozen_v4_daily_append_shadow");
    }

    /** Direct UPDATE is a separate synthetic permission gate; no destination is opened or written. */
    @Test public void packagedHermesDirectUpdateMatchesBothNativeCapturedFourFormatPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-direct-update-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded public Direct UPDATE fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(48613, fixture.length);
        assertEquals("c6cf17252a5e92df301e11c1ccbda251b7c73c321630e08b3a4c9fa44faf9588", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_direct_update_native_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(i == 0 ? "steps-only" : "steps-body-bmi", sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertEquals(1, sample.getJSONObject("native_update_corroboration").getInt("capture_calls"));
            JSONObject configuration = new JSONObject(sample.getString("render_configuration_utf8"));
            assertEquals("update", configuration.getString("write_mode"));
            JSONObject plan = new JSONObject(sample.getString("artifact_plan_utf8"));
            JSONArray items = plan.getJSONArray("items");
            assertEquals(4, items.length());
            JSONArray nativeItems = sample.getJSONObject("native_update_corroboration").getJSONArray("items");
            assertEquals(4, nativeItems.length());
            for (int j = 0; j < items.length(); j++) {
                assertEquals(j == 0 ? "markdown_merge" : "overwrite", items.getJSONObject(j).getString("write_mode"));
                assertEquals(j == 0 ? "MERGE_MARKDOWN" : "OVERWRITE", nativeItems.getJSONObject(j).getString("write_mode"));
            }
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                    "direct.update", "android_frozen_v4_daily_direct_update_shadow");
        }
    }

    /** Separate eight-tuple synthetic note gate; runtime requires its own explicit permission. */
    @Test public void packagedHermesScopedNightNoteMatchesAllEightNativeInputPatches() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("scoped-night-note-native-inputs-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded synthetic note fixture", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(14353, fixture.length);
        assertEquals("eb59a7d056c928faad080a158cb5148a0104dac57d87014b309a3c421b7d68e5", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_scoped_android_night_note_inputs", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(8, cases.length());
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            String source = sample.getString("source_capture_id");
            assertTrue(source.equals("steps-only") || source.equals("steps-body-bmi"));
            boolean sections = sample.getBoolean("inject_sections");
            boolean create = sample.getBoolean("create_if_missing");
            String id = source + "-sections-" + sections + "-create-" + create;
            assertEquals(id, sample.getString("case_id"));
            assertTrue("each native tuple once", seen.add(id));
            assertEquals("ANDROID_FROZEN_V4", sample.getString("profile"));
            assertEquals("UTC", sample.getString("calendar_timezone"));
            JSONObject note = new JSONObject().put("profile", "android_frozen_v4")
                    .put("calendar_timezone", sample.getString("calendar_timezone"))
                    .put("record_json", sample.getString("record_json_utf8"))
                    .put("bases", sample.getString("bases_utf8"))
                    .put("markdown", sample.getString("markdown_utf8"))
                    .put("selected_properties", sample.getJSONArray("selected_properties"))
                    .put("inject_sections", sections);
            assertEquals("closed native DTO only", 7, note.length());
            if (!sections) assertEquals("", note.getString("markdown"));
            byte[] request = note.toString().getBytes(StandardCharsets.UTF_8);
            assertTrue("native upload ceiling", request.length <= 262144);
            byte[] expected = sample.getString("actual_patch_utf8").getBytes(StandardCharsets.UTF_8);
            assertTrue("native patch ceiling", expected.length <= 8388608);
            assertEquals(sample.getString("actual_patch_sha256"), sha256(expected));
            try (HealthMdDailyShadowHost host = new HealthMdDailyShadowHost(isolatedContext())) {
                JSONObject opened = (JSONObject) execute(host, control("open")
                        .put("operation", "android_frozen_v4_scoped_night_note_shadow"), "");
                assertEquals(1, opened.length()); assertEquals(1, opened.getInt("interfaceVersion"));
                uploadScopedNote(host, request);
                JSONObject descriptor = (JSONObject) execute(host, control("notePatchDescriptor"), "");
                assertEquals(2, descriptor.length());
                assertTrue(descriptor.get("byteCountDecimal") instanceof String);
                assertEquals(Integer.toString(expected.length), descriptor.getString("byteCountDecimal"));
                assertTrue(descriptor.get("sha256") instanceof String);
                assertEquals(sample.getString("actual_patch_sha256"), descriptor.getString("sha256"));
                byte[] actual = readScopedNote(host, expected.length);
                assertEquals(expected.length, actual.length);
                assertEquals(sample.getString("actual_patch_sha256"), sha256(actual));
                assertTrue("exact own native patch " + id, Arrays.equals(expected, actual));
                assertSame(JSONObject.NULL, execute(host, control("disposeSession"), ""));
            }
        }
        assertEquals(8, seen.size());
    }

    private static void uploadScopedNote(HealthMdDailyShadowHost host, byte[] bytes) throws Exception {
        JSONObject begun = (JSONObject) execute(host, control("beginInput").put("kind", "scoped_note_input")
                .put("ordinalDecimal", "0").put("byteCountDecimal", Integer.toString(bytes.length))
                .put("sha256", sha256(bytes)), "");
        assertEquals(2, begun.length());
        String upload = begun.getString("upload"); assertTrue(upload.matches("[a-f0-9]{64}"));
        assertEquals("0", begun.getString("acceptedOffsetDecimal"));
        for (int offset = 0; offset < bytes.length; offset += 65536) {
            byte[] chunk = Arrays.copyOfRange(bytes, offset, Math.min(bytes.length, offset + 65536));
            JSONObject accepted = (JSONObject) execute(host, control("appendInput").put("upload", upload)
                    .put("offsetDecimal", Integer.toString(offset)), Base64.getEncoder().encodeToString(chunk));
            assertEquals(1, accepted.length());
            assertEquals(Integer.toString(offset + chunk.length), accepted.getString("acceptedOffsetDecimal"));
        }
        assertSame(JSONObject.NULL, execute(host, control("commitInput").put("upload", upload), ""));
    }

    private static byte[] readScopedNote(HealthMdDailyShadowHost host, int length) throws Exception {
        try (ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            for (int offset = 0; offset < length; offset += 65536) {
                int count = Math.min(65536, length - offset);
                JSONObject chunk = (JSONObject) execute(host, control("readNotePatch")
                        .put("offsetDecimal", Integer.toString(offset)).put("maximumBytes", count), "");
                assertEquals(2, chunk.length());
                assertTrue(chunk.get("offsetDecimal") instanceof String);
                assertEquals(Integer.toString(offset), chunk.getString("offsetDecimal"));
                assertTrue(chunk.get("chunkBase64") instanceof String);
                String encoded = chunk.getString("chunkBase64");
                assertEquals((count + 2) / 3 * 4, encoded.length());
                byte[] bytes = Base64.getDecoder().decode(encoded);
                assertEquals(encoded, Base64.getEncoder().encodeToString(bytes));
                assertEquals(count, bytes.length); output.write(bytes);
            }
            return output.toByteArray();
        }
    }

    /** Separate two-capture weight-entry runtime gate; no provider or destination is supplied. */
    @Test public void packagedHermesWeightEntryMatchesBothNativePlannerCases() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-weight-entry-native-planner-uploads-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded synthetic native weight uploads", output.size() + count <= 1048576);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(35643, fixture.length);
        assertEquals("9521624a51798cf71364bb894fa0dd22e1dcd9669c0617fe61fb370c6d5f692c", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_weight_entry_native_planner_uploads", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(i == 0 ? "steps-only" : "steps-body-bmi", sample.getString("case_id"));
            assertEquals("b2c97d47349b2f9017b3e7a4ec2ee5ad0c6a78b653e4511885a174578bbc2160",
                    sample.getString("original_native_fixture_sha256"));
            assertEquals("passed", sample.getString("comparison_status"));
            JSONObject scenario = new JSONObject();
            JSONArray uploads = sample.getJSONArray("actual_uploads");
            assertEquals(4, uploads.length());
            String[] kinds = {"semantic_configuration", "semantic_batch", "render_configuration", "render_batch"};
            for (int j = 0; j < uploads.length(); j++) {
                JSONObject upload = uploads.getJSONObject(j);
                assertEquals(kinds[j], upload.getString("kind")); assertEquals(0, upload.getInt("ordinal"));
                String text = upload.getString("json_utf8"); byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
                assertEquals(Integer.toString(bytes.length), upload.getString("byte_count_decimal"));
                assertEquals(upload.getString("sha256"), sha256(bytes));
                int maximum = j == 0 || j == 2 ? 262144 : j == 1 ? 1048576 : 2097152;
                assertTrue("bounded native adapter upload", bytes.length <= maximum);
                if (j == 0) scenario.put("semantic_configuration_utf8", text);
                else if (j == 1) scenario.put("semantic_batches_utf8", new JSONArray().put(text));
                else if (j == 2) scenario.put("render_configuration_utf8", text);
                else scenario.put("render_batches_utf8", new JSONArray().put(text));
            }
            String semantic = sample.getString("actual_semantic_result_utf8");
            assertEquals(sample.getString("actual_semantic_result_sha256"), sha256(semantic.getBytes(StandardCharsets.UTF_8)));
            scenario.put("semantic_result_utf8", semantic);
            scenario.put("artifact_plan_utf8", sample.getString("actual_plan_utf8"));
            JSONArray items = new JSONObject(sample.getString("actual_plan_utf8")).getJSONArray("items");
            assertEquals(i == 0 ? 1 : 2, items.length());
            String date = new JSONObject(sample.getString("source_capture_utf8")).getString("date");
            assertEquals("health/" + date + ".json", items.getJSONObject(0).getString("relative_path"));
            assertEquals("application/json", items.getJSONObject(0).getString("media_type"));
            for (int j = 0; j < items.length(); j++) assertEquals("overwrite", items.getJSONObject(j).getString("write_mode"));
            if (i == 1) {
                assertEquals("entries/body/weight-" + date + "-00-00.md", items.getJSONObject(1).getString("relative_path"));
                assertEquals("text/markdown; charset=utf-8", items.getJSONObject(1).getString("media_type"));
            }
            assertPlanScenario(scenario, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", items.length(),
                    "weight.entry", "android_frozen_v4_weight_entry_overwrite_shadow");
        }
    }

    /** One source-attested coarse sleep capture; no SDK, destination or credential is supplied. */
    @Test public void packagedHermesCoarseSleepMatchesNativeCapturedFourFormatPlan() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-coarse-sleep-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded native coarse sleep fixture", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(14352, fixture.length);
        assertEquals("036dd01c92b36bdf6370e1ab6b02ae5a73fe3444d75872314901bac984baced4", sha256(fixture));
        JSONObject sample = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("native-coarse-sleep-summary", sample.getString("id"));
        assertEquals(1, sample.getInt("capture_count"));
        assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
        byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
        assertEquals("6a9231d50fc5de26e6924b0a66fc372038854a60f0e5a46c72840e59bef41eb3", sha256(plan));
        JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
        assertEquals(4, items.length());
        for (int i = 0; i < items.length(); i++) assertEquals("overwrite", items.getJSONObject(i).getString("write_mode"));
        assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                "coarse.sleep.sdk", "android_frozen_v4_daily_overwrite_shadow");
    }

    /** One source-attested workout summary capture; no SDK, destination or credential is supplied. */
    @Test public void packagedHermesWorkoutSummaryMatchesNativeCapturedFourFormatPlan() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-workout-summary-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded native workout summary fixture", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(16280, fixture.length);
        assertEquals("5ab63924947bb21c35616f97c68b70273a84552f572b2bfe5697997057b82ba2", sha256(fixture));
        JSONObject sample = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("native-workout-summary", sample.getString("id"));
        assertEquals(1, sample.getInt("capture_count"));
        assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
        byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
        assertEquals("11ca7dd72adcc10b260a743f775f127e5c667b119ba27d3826937a398470dda7", sha256(plan));
        JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
        assertEquals(4, items.length());
        for (int i = 0; i < items.length(); i++) assertEquals("overwrite", items.getJSONObject(i).getString("write_mode"));
        assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                "workout.summary.sdk", "android_frozen_v4_daily_overwrite_shadow");
    }

    /** Two untimed contexts only: exact native handoffs, no DST intervals, SDK or destination. */
    @Test public void packagedHermesUtcAndLosAngelesMatchBothNativeUntimedPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-nonautc-local-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded native explicit-context fixture", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(18957, fixture.length);
        assertEquals("11190b0c18dde231e9b57eb1f2c032c6a906588ec62cdcd3b993650e1b338381", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_nonautc_local_native_capture", corpus.getString("schema"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        String[] zones = {"UTC", "America/Los_Angeles"};
        String[] ids = {"native-local-timezone-utc", "native-local-timezone-los-angeles"};
        String[] planHashes = {"ab66c5399bcb2556b823326185b5c221a470db8a62cf73a6ce9369e0f9fd4ac6",
                "a787a97816110abd15685ce161afc23b11e1abb152cb0bf187a29e3aa9dc1592"};
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(ids[i], sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
            assertEquals(zones[i], sample.getString("calendar_time_zone"));
            JSONObject captureContext = new JSONObject(sample.getString("capture_context_utf8"));
            assertEquals(zones[i], captureContext.getString("calendarTimeZoneIdentifier"));
            assertEquals("night_begins", captureContext.getString("sleepDayAttribution"));
            assertEquals("android-frozen-v4", captureContext.getString("exportProfileID"));
            assertEquals(zones[i], new JSONObject(sample.getString("semantic_configuration_utf8")).getString("calendar_time_zone"));
            assertEquals(zones[i], new JSONObject(sample.getString("render_configuration_utf8")).getString("calendar_time_zone"));
            byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
            assertEquals(planHashes[i], sha256(plan));
            JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
            assertEquals(4, items.length());
            for (int j = 0; j < items.length(); j++) assertEquals("overwrite", items.getJSONObject(j).getString("write_mode"));
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                    "local.untimed.context", "android_frozen_v4_daily_overwrite_shadow");
        }
    }

    /** Separate frozen-v4 step-detail selector: two exact legacy JSON plans, no SDK/destination. */
    @Test public void packagedHermesStepDetailMatchesBothNativeCapturedJsonPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-step-detail-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded frozen-v4 step detail fixture", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(30631, fixture.length);
        assertEquals("8184ed6e9b5a4dafa9bfbbc0f5ff2acf23ddc4b90b10230d1e158b2bd94ecce1", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_v4_step_detail_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        assertEquals("android_frozen_v4", corpus.getString("profile"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        String[] ids = {"steps-summary-control", "steps-granular"};
        String[] planHashes = {"801504f468b57272070cfa58fb0303466f585299ca2d9dc0b591e835aeef6d4b",
                "923d83a059b9532ec60e8dae8b78131e745ee27f682711653f2f0c4bda988965"};
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(ids[i], sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
            assertEquals("UTC", new JSONObject(sample.getString("semantic_configuration_utf8")).getString("calendar_time_zone"));
            assertEquals("UTC", new JSONObject(sample.getString("render_configuration_utf8")).getString("calendar_time_zone"));
            byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
            assertEquals(planHashes[i], sha256(plan));
            JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
            assertEquals(1, items.length());
            assertEquals("application/json", items.getJSONObject(0).getString("media_type"));
            assertEquals("overwrite", items.getJSONObject(0).getString("write_mode"));
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 1,
                    "local.step.detail", "android_frozen_v4_daily_overwrite_shadow");
        }
    }

    /** Separate frozen-v4 grouped detail selector: two exact legacy four-format plans, no SDK/destination. */
    @Test public void packagedHermesGroupedDetailMatchesBothNativeCapturedFourFormatPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-grouped-detail-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded frozen-v4 grouped detail fixture", output.size() + count <= 524288);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(376645, fixture.length);
        assertEquals("a7af6e5fd367776f99ae7d3e3b579babbc7c3fb60d9c97a1cb9c7ffe34f7966a", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_v4_grouped_detail_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        assertEquals("android_frozen_v4", corpus.getString("profile"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        String[] ids = {"full-day-summary-control", "full-day-granular"};
        String[] planHashes = {"09d259d609396067da8e6043c56dc0ff4f9bcfef3881a5eccf496ec58ba78333",
                "beb2e635141ce36ef535c8635babdb87cab25b16f27114feb9edd9e4ba2dd06b"};
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(ids[i], sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
            assertEquals("UTC", new JSONObject(sample.getString("semantic_configuration_utf8")).getString("calendar_time_zone"));
            assertEquals("UTC", new JSONObject(sample.getString("render_configuration_utf8")).getString("calendar_time_zone"));
            byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
            assertEquals(planHashes[i], sha256(plan));
            JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
            assertEquals(4, items.length());
            for (int j = 0; j < items.length(); j++) {
                assertEquals("overwrite", items.getJSONObject(j).getString("write_mode"));
            }
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                    "local.grouped.detail", "android_frozen_v4_daily_overwrite_shadow");
        }
    }

    /** Separate frozen-v4 rich detail selector: four exact source-backed four-format plans, no SDK/destination. */
    @Test public void packagedHermesRichDetailMatchesFourNativeCapturedFourFormatPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-rich-detail-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded frozen-v4 rich detail fixture", output.size() + count <= 262144);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(194728, fixture.length);
        assertEquals("9eb66f60df9826c594ae2db2565abd920366a66c81226af9086b27f8501560d1", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_v4_rich_detail_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        assertEquals("android_frozen_v4", corpus.getString("profile"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(4, cases.length());
        String[] ids = {"fidelity-default", "fidelity-android-aliases", "workout-summary", "workout-granular"};
        String[] planHashes = {"299e38c2f43bbfa25642cd3fa22540d43dc65a982fd8d5262cd12169e70f5f51",
                "a3f79ba279f2aee1af34dd0560750099b7fb1d7d519701be7da49c52d5dc4eda",
                "6e628d94859024abb8cec54a0655303d5fd6bc842d3658305d0c925c81ccb588",
                "2aa3eeb6f378a13a58f6d0edf766ee7af97c19766c4d974b2e01087bc8980dbd"};
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(ids[i], sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
            assertEquals("UTC", new JSONObject(sample.getString("semantic_configuration_utf8")).getString("calendar_time_zone"));
            assertEquals("UTC", new JSONObject(sample.getString("render_configuration_utf8")).getString("calendar_time_zone"));
            byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
            assertEquals(planHashes[i], sha256(plan));
            JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
            assertEquals(4, items.length());
            for (int j = 0; j < items.length(); j++) {
                assertEquals("overwrite", items.getJSONObject(j).getString("write_mode"));
            }
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", 4,
                    "local.rich.detail", "android_frozen_v4_daily_overwrite_shadow");
        }
    }

    /** Separate frozen-v4 mixed-policy selector: four exact Berlin plans and nine artifacts, no SDK/destination. */
    @Test public void packagedHermesMixedPolicyMatchesFourNativeBerlinPlans() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-mixed-policy-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded frozen-v4 mixed-policy fixture", output.size() + count <= 262144);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(176015, fixture.length);
        assertEquals("d8adcd2693ce8b3acf6100840665ed69460ec933f02afbbe598dde413d7ab507", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_v4_mixed_policy_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        assertEquals("android_frozen_v4", corpus.getString("profile"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(4, cases.length());
        String[] ids = {"sleep-detailed-all-formats", "heart-summary-json-csv", "sleep-sessions-markdown-bases", "berlin-global-detail-json-control"};
        int[] expectedCounts = {4, 2, 2, 1};
        String[] planHashes = {"6ce1f56d9bc2398cfca15a8ffafa4c963c0d96f7f28e481666bd027286a0a253",
                "3a993f58b70f703f256eec290cd307acfc164cb882775f69723d108700e2f98f",
                "8db9558d3dfb42f4efdaa6816b608cf53712104ed201bf8e4e2a0449aa9360ae",
                "c35377f4f915891f67b6e1993e464a6bdcc7cdef2cd6c74f3fa5a481e1366702"};
        for (int i = 0; i < cases.length(); i++) {
            JSONObject sample = cases.getJSONObject(i);
            assertEquals(ids[i], sample.getString("id"));
            assertEquals(1, sample.getInt("capture_count"));
            assertTrue(sample.getBoolean("all_incumbent_artifact_bytes_match"));
            assertEquals("Europe/Berlin", new JSONObject(sample.getString("semantic_configuration_utf8")).getString("calendar_time_zone"));
            assertEquals("Europe/Berlin", new JSONObject(sample.getString("render_configuration_utf8")).getString("calendar_time_zone"));
            byte[] plan = sample.getString("artifact_plan_utf8").getBytes(StandardCharsets.UTF_8);
            assertEquals(planHashes[i], sha256(plan));
            JSONArray items = new JSONObject(sample.getString("artifact_plan_utf8")).getJSONArray("items");
            assertEquals(expectedCounts[i], items.length());
            for (int j = 0; j < items.length(); j++) {
                assertEquals("overwrite", items.getJSONObject(j).getString("write_mode"));
            }
            assertPlanScenario(sample, "render_configuration_utf8", "render_batches_utf8", "artifact_plan_utf8", expectedCounts[i],
                    "local.mixed.policy", "android_frozen_v4_daily_overwrite_shadow");
        }
    }

    /** Historical Berlin API-v1 DST summary and sleep-detail frames through the native Hermes host. */
    @Test public void packagedHermesBerlinApiPreservesFrozenSleepTimestamps() throws Exception {
        isolatedContext();
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] fixture;
        try (InputStream input = testContext.getAssets().open("android-frozen-berlin-api-native-capture-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8192]; int count;
            while ((count = input.read(chunk)) != -1) {
                assertTrue("bounded Berlin API fixture", output.size() + count <= 65536);
                output.write(chunk, 0, count);
            }
            fixture = output.toByteArray();
        }
        assertEquals(58663, fixture.length);
        assertEquals("f65f4e8f65b3b30d3c71174730102c4e42504de527fde04d5a6847611579c4a0", sha256(fixture));
        JSONObject corpus = new JSONObject(new String(fixture, StandardCharsets.UTF_8));
        assertEquals("healthmd.migration_android_frozen_api_berlin_capture", corpus.getString("schema"));
        assertEquals(1, corpus.getInt("schema_version"));
        JSONArray cases = corpus.getJSONArray("cases");
        assertEquals(2, cases.length());
        String[] ids = {"berlin-sleep-summary", "berlin-sleep-detail"};
        for (int i = 0; i < ids.length; i++) {
            JSONObject scenario = cases.getJSONObject(i);
            assertEquals(ids[i], scenario.getString("id"));
            assertEquals(1, scenario.getInt("capture_count"));
            JSONObject configuration = new JSONObject(scenario.getString("render_configuration_utf8"));
            assertEquals("Europe/Berlin", configuration.getString("calendar_time_zone"));
            JSONObject plan = new JSONObject(scenario.getString("artifact_plan_utf8"));
            JSONArray items = plan.getJSONArray("items");
            assertEquals(2, items.length());
            assertEquals("overwrite", items.getJSONObject(0).getString("write_mode"));
            JSONObject apiItem = items.getJSONObject(1);
            assertEquals("api_post", apiItem.getString("write_mode"));
            JSONArray nativeItems = scenario.getJSONObject("native_api_plan").getJSONArray("items");
            assertEquals(1, nativeItems.length());
            for (String key : new String[] {"artifact_id", "relative_path", "media_type", "write_mode",
                    "byte_count", "sha256", "content_base64"}) {
                assertEquals(nativeItems.getJSONObject(0).getString(key), apiItem.getString(key));
            }
            assertApiScenario(scenario, "render_configuration_utf8", "render_batches_utf8",
                    "artifact_plan_utf8", 2, "api.berlin.sleep");
        }
    }

    /** Uses this isolated session's own semantic output and compares every bounded artifact byte. */
    private static void assertApiScenario(JSONObject input, String configurationKey, String batchesKey,
            String planKey, int expectedCount, String inputClass) throws Exception {
        assertTrue("fixed provenance class", inputClass.equals("original.default_false")
                || inputClass.equals("candidate.native_api_units.v1") || inputClass.equals("derived.combined_five")
                || inputClass.equals("failure.no_health_data") || inputClass.equals("failure.device_locked")
                || inputClass.equals("mixed.adjacent_no_health_data")
                || inputClass.equals("two_success.native_api_units.v1") || inputClass.equals("api.berlin.sleep"));
        assertPlanScenario(input, configurationKey, batchesKey, planKey, expectedCount, inputClass,
                "android_frozen_v4_api_v1_shadow");
    }

    /** Exact readout is shared; the API wrapper restricts its own capture provenance. */
    private static void assertPlanScenario(JSONObject input, String configurationKey, String batchesKey,
            String planKey, int expectedCount, String inputClass, String operation) throws Exception {
        assertTrue("fixed operation and provenance", (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && (inputClass.equals("local.untimed.context") || inputClass.equals("local.foreground.two-day.steps")
                    || inputClass.equals("local.historical.provider.sleep")))
                || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("local.step.detail")) || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("local.grouped.detail")) || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("local.rich.detail")) || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("local.mixed.policy")) || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("workout.summary.sdk")) || (operation.equals("android_frozen_v4_daily_overwrite_shadow")
                && inputClass.equals("coarse.sleep.sdk")) || (operation.equals("android_frozen_v4_daily_append_shadow")
                && inputClass.equals("direct.append")) || (operation.equals("android_frozen_v4_daily_direct_update_shadow")
                && inputClass.equals("direct.update")) || (operation.equals("android_frozen_v4_weight_entry_overwrite_shadow")
                && inputClass.equals("weight.entry")) || (operation.equals("android_frozen_v4_api_v1_shadow")
                && !inputClass.equals("direct.append") && !inputClass.equals("direct.update") && !inputClass.equals("weight.entry")
                && !inputClass.equals("local.step.detail") && !inputClass.equals("local.grouped.detail") && !inputClass.equals("local.rich.detail") && !inputClass.equals("local.mixed.policy")));
        try (HealthMdDailyShadowHost host = new HealthMdDailyShadowHost(isolatedContext())) {
            execute(host, control("open").put("operation", operation), "");
            upload(host, "semantic_configuration", 0, input.getString("semantic_configuration_utf8"));
            JSONArray batches = input.getJSONArray("semantic_batches_utf8");
            for (int i = 0; i < batches.length(); i++) upload(host, "semantic_batch", i, batches.getString(i));
            byte[] semantic = input.getString("semantic_result_utf8").getBytes(StandardCharsets.UTF_8);
            assertTrue("bounded semantic fixture", semantic.length <= 33554432);
            JSONObject descriptor = (JSONObject) execute(host, control("semanticDescriptor"), "");
            assertEquals(Integer.toString(semantic.length), descriptor.getString("byteCountDecimal"));
            assertEquals(sha256(semantic), descriptor.getString("sha256"));
            assertTrue("exact own semantic bytes " + inputClass, Arrays.equals(semantic, read(host, false, 0, semantic.length)));
            upload(host, "render_configuration", 0, input.getString(configurationKey));
            batches = input.getJSONArray(batchesKey);
            for (int i = 0; i < batches.length(); i++) upload(host, "render_batch", i, batches.getString(i));
            JSONObject header = (JSONObject) execute(host, control("finishPlan"), "");
            JSONObject expected = new JSONObject(input.getString(planKey));
            JSONArray items = expected.getJSONArray("items");
            assertEquals(expectedCount, items.length()); assertEquals(expectedCount, header.getInt("artifactCount"));
            assertEquals(expected.getString("schema"), header.getString("schema"));
            assertEquals(expected.getInt("artifact_plan_version"), header.getInt("artifactPlanVersion"));
            assertEquals(expected.getString("request_id"), header.getString("requestId"));
            assertEquals(expected.getString("session_id"), header.getString("sessionId"));
            assertEquals(expected.getString("profile"), header.getString("profile"));
            assertEquals(expected.getString("total_byte_count"), header.getString("totalByteCountDecimal"));
            long total = 0;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                int count = item.getInt("byte_count");
                assertTrue("bounded artifact fixture", count >= 0 && count <= (item.getString("write_mode").equals("api_post") ? 33554432 : 8388608));
                total += count; assertTrue("bounded artifact total", total <= 33554432);
                JSONObject actual = (JSONObject) execute(host, control("artifactDescriptor").put("index", i), "");
                for (String[] names : new String[][] {{"artifact_id","artifactId"},{"relative_path","relativePath"},
                        {"media_type","mediaType"},{"write_mode","writeMode"},{"sha256","sha256"},{"byte_count","byteCountDecimal"}}) {
                    assertEquals("artifact metadata " + inputClass + " " + i + " " + names[0], item.getString(names[0]), actual.getString(names[1]));
                }
                byte[] bytes = read(host, true, i, count);
                byte[] expectedBytes = Base64.getDecoder().decode(item.getString("content_base64"));
                assertEquals(count, expectedBytes.length); assertEquals(count, bytes.length);
                assertEquals(item.getString("sha256"), sha256(bytes));
                assertTrue("exact ordered artifact bytes " + inputClass + " " + i, Arrays.equals(expectedBytes, bytes));
            }
            assertEquals(Long.toString(total), header.getString("totalByteCountDecimal"));
            execute(host, control("disposeSession"), "");
        }
    }

    @Test public void nativeInputBoundsWorkerRequirementAndDisposalFailClosed() throws Exception {
        try (HealthMdDailyShadowHost host = new HealthMdDailyShadowHost(isolatedContext())) {
            for (String text : new String[] {null, "\ud800", "\udc00"}) {
                try { host.execute(text, ""); fail("invalid native control accepted"); }
                catch (HealthMdDailyShadowHost.HostException error) { assertEquals("host_sequence_invalid", error.code); }
            }
            for (String text : new String[] {new String(new char[1025]).replace('\0','x'),
                    new String(new char[513]).replace('\0','é')}) {
                try { host.execute(text, ""); fail("oversize native control accepted"); }
                catch (HealthMdDailyShadowHost.HostException error) { assertEquals("host_limit_exceeded", error.code); }
            }
            try { host.execute("{}", new String(new char[87385]).replace('\0','A')); fail("oversize native chunk accepted"); }
            catch (HealthMdDailyShadowHost.HostException error) { assertEquals("host_limit_exceeded", error.code); }
            AtomicReference<String> code = new AtomicReference<>();
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
                try { host.execute("{}", ""); code.set("unexpected_success"); }
                catch (HealthMdDailyShadowHost.HostException error) { code.set(error.code); }
            });
            assertEquals("host_worker_required", code.get());
            host.close(); host.close(); host.cancel();
            try { host.execute("{}", ""); fail("disposed host accepted"); }
            catch (HealthMdDailyShadowHost.HostException error) { assertEquals("host_disposed", error.code); }
        }
    }
}
