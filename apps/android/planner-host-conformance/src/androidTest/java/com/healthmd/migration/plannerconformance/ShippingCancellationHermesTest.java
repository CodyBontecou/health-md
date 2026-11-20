package com.healthmd.migration.plannerconformance;

import android.app.Application;
import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import com.healthmd.typescripthost.HealthMdDailyShadowHost;
import java.lang.reflect.Field;
import java.security.MessageDigest;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public final class ShippingCancellationHermesTest {
    @Test public void pendingNativeCallbackCancellationPreservesThePackagedHost() throws Exception {
        try (HealthMdDailyShadowHost host = new HealthMdDailyShadowHost(isolatedContext())) {
            JSONObject opened = (JSONObject) execute(host, control("open")
                    .put("operation", "android_frozen_v4_scoped_night_note_shadow"), "");
            assertEquals(1, opened.getInt("interfaceVersion"));
            host.cancel(); // No pending exchange, so this must have no effect.
            JSONObject begin = control("beginInput").put("kind", "scoped_note_input")
                    .put("ordinalDecimal", "0").put("byteCountDecimal", "0")
                    .put("sha256", sha256(new byte[0]));

            // Block the owned native queue before the first real SHA callback. Reflection is
            // confined to this test; the actual React context, bridge, asset, and control run.
            Field queueField = HealthMdDailyShadowHost.class.getDeclaredField("nativeQueue");
            queueField.setAccessible(true);
            ThreadPoolExecutor queue = (ThreadPoolExecutor) queueField.get(host);
            CountDownLatch blocking = new CountDownLatch(1);
            CountDownLatch unblock = new CountDownLatch(1);
            ExecutorService executor = Executors.newSingleThreadExecutor();
            JSONObject begun;
            try {
                Future<?> gate = queue.submit(() -> {
                    blocking.countDown();
                    assertTrue("synthetic native queue was not released", unblock.await(15, TimeUnit.SECONDS));
                    return null;
                });
                assertTrue("synthetic native queue barrier not reached", blocking.await(10, TimeUnit.SECONDS));
                Future<Object> pending = executor.submit(() -> execute(host, begin, ""));
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                while (queue.getQueue().isEmpty() && !pending.isDone() && System.nanoTime() < deadline) {
                    Thread.sleep(5);
                }
                assertFalse("the real first native capability must be queued", queue.getQueue().isEmpty());
                host.cancel();
                unblock.countDown();
                gate.get(10, TimeUnit.SECONDS);
                begun = (JSONObject) pending.get(10, TimeUnit.SECONDS);
            } finally {
                unblock.countDown();
                executor.shutdownNow();
            }
            assertEquals(2, begun.length());
            assertEquals("0", begun.getString("acceptedOffsetDecimal"));
            String upload = begun.getString("upload");
            assertTrue(upload.matches("[a-f0-9]{64}"));

            // A cancelled begin is allowed to return its upload handle. Its following
            // commit must observe the earlier callback before parsing any empty note.
            String cancelled = host.execute(control("commitInput").put("upload", upload).toString(), "");
            assertEquals("{\"ok\":false,\"error\":{\"stage\":\"host\",\"code\":\"host_cancelled\","
                    + "\"message\":\"shadow operation is cancelled\"}}", cancelled);
            assertSame(JSONObject.NULL, execute(host, control("disposeSession"), ""));
            assertSame(JSONObject.NULL, execute(host, control("disposeSession"), ""));
        }
    }

    private static Context isolatedContext() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals(StrictSyntheticRunner.PACKAGE, context.getPackageName());
        assertEquals(Application.class, context.getApplicationContext().getClass());
        return context;
    }

    private static JSONObject control(String op) throws Exception {
        return new JSONObject().put("version", 1).put("op", op);
    }

    private static Object execute(HealthMdDailyShadowHost host, JSONObject control, String chunk) throws Exception {
        JSONObject envelope = new JSONObject(host.execute(control.toString(), chunk));
        assertTrue(envelope.getBoolean("ok"));
        return envelope.get("result");
    }

    private static String sha256(byte[] bytes) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
        StringBuilder result = new StringBuilder();
        for (byte value : digest) result.append(String.format(Locale.ROOT, "%02x", value & 255));
        return result.toString();
    }
}
