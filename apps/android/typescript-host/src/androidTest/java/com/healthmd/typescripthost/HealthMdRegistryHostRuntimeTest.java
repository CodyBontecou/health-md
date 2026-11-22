package com.healthmd.typescripthost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.fail;

import android.app.Application;
import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.facebook.react.bridge.BridgeReactContext;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Synthetic, credential-free library host probes; requires explicit device/runtime opt-in. */
@RunWith(AndroidJUnit4.class)
public final class HealthMdRegistryHostRuntimeTest {
    private static final String CORPUS_SHA256 =
            "9192bf9a36229894d14b479e51af9e6e89b31a37e3b53db5003c91ee0049e217";
    private static final String REQUEST = "{\"profile_id\":\"apple_health_data_v8\","
            + "\"registry_version\":1,\"registry_sha256\":"
            + "\"56def644baa3d81e0c6c2eda3733bfdd7ceee6554ca9ec609da80356c6578c99\"}";
    private static final String INVALID_RESPONSE = "{\"ok\":false,\"error\":{"
            + "\"code\":\"invalid_request\",\"message\":\"registry request is invalid\"}}";

    private static Context isolatedContext() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        // Fail before creating the host if accidentally retargeted to the real application.
        assertEquals("isolated library Application", Application.class,
                context.getApplicationContext().getClass());
        return context;
    }

    private static String sha256(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        char[] alphabet = "0123456789abcdef".toCharArray();
        char[] encoded = new char[digest.length * 2];
        for (int i = 0; i < digest.length; i++) {
            encoded[i * 2] = alphabet[(digest[i] & 255) >>> 4];
            encoded[i * 2 + 1] = alphabet[digest[i] & 15];
        }
        return new String(encoded);
    }

    private static JSONArray cases() throws Exception {
        Context testContext = InstrumentationRegistry.getInstrumentation().getContext();
        byte[] bytes;
        try (InputStream input = testContext.getAssets().open("registry-oracle-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[8_192];
            int count;
            while ((count = input.read(chunk)) != -1) output.write(chunk, 0, count);
            bytes = output.toByteArray();
        }
        assertEquals("immutable incumbent corpus", CORPUS_SHA256, sha256(bytes));
        JSONArray cases = new JSONObject(new String(bytes, StandardCharsets.UTF_8))
                .getJSONArray("cases");
        assertEquals("retained authority matrix count", 150, cases.length());
        return cases;
    }

    private static void assertCase(HealthMdRegistryHost host, JSONObject sample, int index)
            throws Exception {
        byte[] response = host.execute(sample.getString("request_utf8"))
                .getBytes(StandardCharsets.UTF_8);
        // Reports contain only corpus index, length and digest; never response payloads.
        assertEquals("case " + index + " byte count", sample.getInt("response_length"),
                response.length);
        assertEquals("case " + index + " digest", sample.getString("response_sha256"),
                sha256(response));
    }

    @Test public void packagedHermesMatchesAllFrozenAuthoritiesAndGrammar() throws Exception {
        try (HealthMdRegistryHost host = new HealthMdRegistryHost(isolatedContext())) {
            JSONArray cases = cases();
            for (int i = 0; i < cases.length(); i++) assertCase(host, cases.getJSONObject(i), i);
            String[] invalid = {
                "invalid", "{}", "[]", "null",
                REQUEST.replace("{", "{\"profile_id\":\"duplicate\","),
                REQUEST.replace("{", "{\"profile_\\u0069d\":\"duplicate\","),
                REQUEST.replace("\"registry_version\":1", "\"registry_version\":1.0"),
                REQUEST.replace("\"registry_version\":1", "\"registry_version\":1e0"),
                REQUEST.replace("\"registry_version\":1", "\"registry_version\":-0"),
                REQUEST.replace("\"registry_version\":1", "\"registry_version\":4294967296"),
                REQUEST.replace("{", "{\"extra\":true,"),
                "\u00a0" + REQUEST,
            };
            for (String request : invalid) assertEquals(INVALID_RESPONSE, host.execute(request));
            // A full limit-size request reaches shared validation; one byte more is host-rejected.
            assertEquals(INVALID_RESPONSE, host.execute(repeat(" ", 1_024)));
        }
    }

    @Test public void mainThreadIsRejectedBeforeAnyRuntimeStartup() {
        try (HealthMdRegistryHost host = new HealthMdRegistryHost(isolatedContext())) {
            AtomicReference<String> code = new AtomicReference<>();
            InstrumentationRegistry.getInstrumentation().runOnMainSync(() -> {
                try {
                    host.execute(REQUEST);
                    code.set("unexpected_success");
                } catch (HealthMdRegistryHost.HostException error) {
                    code.set(error.code);
                }
            });
            assertEquals("host_worker_required", code.get());
        }
    }

    @Test public void nullOversizedAndMultibyteInputsFailClosed() throws Exception {
        try (HealthMdRegistryHost host = new HealthMdRegistryHost(isolatedContext())) {
            for (String input : new String[] { null, repeat(" ", 1_025), repeat("é", 513), "\ud800", "\udc00", "a\ud800b" }) {
                assertHostError(host, input, "invalid_request");
            }
        }
    }

    @Test public void closeBeforeStartRepeatedCloseAndUseAfterClose() throws Exception {
        HealthMdRegistryHost host = new HealthMdRegistryHost(isolatedContext());
        host.close();
        host.close();
        assertHostError(host, REQUEST, "host_disposed");
    }

    @Test public void concurrentRequestsRemainExactAndLateCompletedTokenIsIgnored()
            throws Exception {
        Context context = isolatedContext();
        ExecutorService workers = Executors.newFixedThreadPool(4);
        try (HealthMdRegistryHost host = new HealthMdRegistryHost(context)) {
            JSONArray cases = cases();
            JSONObject successful = null;
            for (int i = 0; i < cases.length(); i++) {
                JSONObject sample = cases.getJSONObject(i);
                if (sample.getString("request_utf8").equals(REQUEST)) successful = sample;
            }
            assertNotNull("fixed synthetic successful case", successful);
            JSONObject expected = successful;
            assertCase(host, expected, 1);
            // Token 1 completed above. A repeated native callback must not alter later results.
            // A concrete callback context alone starts no engine; only execute() above runs RN.
            var hostField = HealthMdRegistryHost.class.getDeclaredField("host");
            hostField.setAccessible(true);
            Object runtime = ((java.util.concurrent.atomic.AtomicReference<?>) hostField.get(host)).get();
            assertNotNull(runtime);
            var resultsField = runtime.getClass().getDeclaredField("results");
            resultsField.setAccessible(true);
            HealthMdRegistryHost.ResultModule result = host.new ResultModule(
                    new BridgeReactContext(context),
                    (HealthMdRegistryHost.RuntimeResults) resultsField.get(runtime));
            result.complete("1", "stale synthetic response");
            CountDownLatch start = new CountDownLatch(1);
            List<Future<Void>> futures = new ArrayList<>();
            for (int i = 0; i < 4; i++) {
                futures.add(workers.submit(() -> {
                    if (!start.await(10, TimeUnit.SECONDS)) fail("concurrent start timeout");
                    assertCase(host, expected, 1);
                    return null;
                }));
            }
            start.countDown();
            for (Future<Void> future : futures) future.get(120, TimeUnit.SECONDS);
            host.close();
            result.complete("1", "stale synthetic response");
            assertHostError(host, REQUEST, "host_disposed");
        } finally {
            workers.shutdownNow();
        }
    }

    private static void assertHostError(HealthMdRegistryHost host, String request, String code)
            throws Exception {
        try {
            host.execute(request);
            fail("expected fixed host error");
        } catch (HealthMdRegistryHost.HostException error) {
            assertEquals(code, error.code);
            assertEquals(code, error.getMessage());
        }
    }

    private static String repeat(String value, int count) {
        StringBuilder result = new StringBuilder(value.length() * count);
        for (int i = 0; i < count; i++) result.append(value);
        return result.toString();
    }
}
