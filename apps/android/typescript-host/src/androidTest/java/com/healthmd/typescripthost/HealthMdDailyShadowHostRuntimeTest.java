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
