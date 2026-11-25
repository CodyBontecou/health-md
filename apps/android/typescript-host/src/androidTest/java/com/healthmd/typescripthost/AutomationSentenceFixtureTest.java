package com.healthmd.typescripthost;

import static org.junit.Assert.*;

import android.app.Instrumentation;
import android.content.Intent;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.Layout;
import android.text.Spanned;
import android.text.style.UnderlineSpan;
import android.view.MotionEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.TextView;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class AutomationSentenceFixtureTest {
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();

    @Test public void mountedSentencePreservesNativeTextAndAccessibleChoiceIdentity() throws Exception {
        var context = instrumentation.getTargetContext();
        Assume.assumeTrue(AutomationSentenceFixtureActivity.PACKAGE.equals(context.getPackageName()));
        JSONArray cases;
        try (InputStream input = context.getAssets().open("automation-sentence-native-v1.json");
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int count; (count = input.read(chunk)) != -1;) {
                assertTrue("bounded fixture", output.size() + count <= 16 * 1024);
                output.write(chunk, 0, count);
            }
            byte[] data = output.toByteArray();
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
            assertEquals("immutable fixture", "d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c", hex.toString());
            cases = new JSONObject(new String(data, StandardCharsets.UTF_8)).getJSONArray("cases");
        }
        Intent intent = new Intent(context, AutomationSentenceFixtureActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        var activity = (AutomationSentenceFixtureActivity) instrumentation.startActivitySync(intent);
        try {
            for (int index : new int[] {0, 4, 5, 8}) {
                Reading actual = awaitReading(activity, "sentence-" + index, null);
                JSONObject sample = cases.getJSONObject(index);
                String expected = nativeText(sample.getJSONArray("apple"));
                assertEquals(expected, nativeText(sample.getJSONArray("android")));
                assertEquals("mounted text " + index, expected, actual.text());
                assertEquals("accessible text " + index, expected, actual.label());
                if (index == 5) assertEquals("Arabic paragraph direction", Layout.DIR_RIGHT_TO_LEFT, actual.direction());
                if (index == 4 || index == 5) {
                    assertEquals("read-only text exposes no editable spans", 0, actual.editableSpans());
                    assertTrue("read-only text exposes no edit actions", actual.editActions().isEmpty());
                }
                if (index == 0) {
                    assertTrue("complete sentence wraps at the fixture width", actual.lineCount() > 1);
                    assertEquals(6, actual.editableSpans());
                    assertEquals(6, actual.editActions().size());
                }
                if (index == 8) {
                    assertEquals("both occurrences render as inline choices", 2, actual.editableSpans());
                    assertEquals("one accessible action for repeated identity", List.of("Edit timing"), actual.editActions());
                }
            }
            tapRangeChoice(activity);
            assertEquals("0/range", awaitReading(activity, "sentence-selection", "0/range").text());
            AtomicBoolean invoked = new AtomicBoolean();
            AtomicBoolean refusedWasMounted = new AtomicBoolean();
            instrumentation.runOnMainSync(() -> {
                var root = activity.getWindow().getDecorView();
                refusedWasMounted.set(root.findViewWithTag("sentence-11") != null);
                var repeated = (TextView) root.findViewWithTag("sentence-8");
                for (AccessibilityNodeInfo.AccessibilityAction action : repeated.createAccessibilityNodeInfo().getActionList()) {
                    if ("Edit timing".contentEquals(action.getLabel() == null ? "" : action.getLabel())) {
                        invoked.set(repeated.performAccessibilityAction(action.getId(), new Bundle()));
                    }
                }
            });
            assertFalse("divergent fixture produced no sentence view", refusedWasMounted.get());
            assertTrue("native accessibility activation reached the choice", invoked.get());
            assertEquals("8/when", awaitReading(activity, "sentence-selection", "8/when").text());
        } finally {
            instrumentation.runOnMainSync(activity::finish);
            instrumentation.waitForIdleSync();
        }
    }

    private static String nativeText(JSONArray rows) throws Exception {
        StringBuilder text = new StringBuilder();
        for (int i = 0; i < rows.length(); i++) {
            JSONArray row = rows.getJSONArray(i);
            text.append(row.getString(row.length() - 1));
        }
        return text.toString();
    }

    private void tapRangeChoice(AutomationSentenceFixtureActivity activity) {
        float[] point = new float[2];
        instrumentation.runOnMainSync(() -> {
            var view = (TextView) activity.getWindow().getDecorView().findViewWithTag("sentence-0");
            int offset = view.getText().toString().indexOf("yesterday") + 2;
            Layout layout = view.getLayout();
            int line = layout.getLineForOffset(offset);
            int[] position = new int[2];
            view.getLocationOnScreen(position);
            point[0] = position[0] + view.getTotalPaddingLeft() + layout.getPrimaryHorizontal(offset);
            point[1] = position[1] + view.getTotalPaddingTop() + (layout.getLineTop(line) + layout.getLineBottom(line)) / 2f;
        });
        long now = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, point[0], point[1], 0);
        MotionEvent up = MotionEvent.obtain(now, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, point[0], point[1], 0);
        try {
            instrumentation.sendPointerSync(down);
            instrumentation.sendPointerSync(up);
        } finally {
            down.recycle();
            up.recycle();
        }
    }

    private Reading awaitReading(AutomationSentenceFixtureActivity activity, String tag, String expected) {
        long deadline = SystemClock.uptimeMillis() + 15_000;
        AtomicReference<Reading> found = new AtomicReference<>();
        do {
            Throwable failure = activity.rendererFailure();
            if (failure != null) throw new AssertionError("Synthetic renderer startup failed", failure);
            instrumentation.runOnMainSync(() -> {
                if (activity.getWindow().getDecorView().findViewWithTag(tag) instanceof TextView view
                        && view.getLayout() != null && view.getLineCount() != 0) {
                    var info = view.createAccessibilityNodeInfo();
                    var labels = new ArrayList<String>();
                    for (var action : info.getActionList()) {
                        if (action.getLabel() != null && action.getLabel().toString().startsWith("Edit ")) labels.add(action.getLabel().toString());
                    }
                    CharSequence text = view.getText();
                    int spans = text instanceof Spanned styled
                            ? styled.getSpans(0, text.length(), UnderlineSpan.class).length : 0;
                    found.set(new Reading(text.toString(), view.getContentDescription() == null ? "" :
                            view.getContentDescription().toString(), view.getLineCount(),
                            view.getLayout().getParagraphDirection(0), spans, labels));
                }
            });
            if (found.get() != null && (expected == null || expected.equals(found.get().text()))) return found.get();
            SystemClock.sleep(50);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("Synthetic text did not mount: " + tag);
    }

    private record Reading(String text, String label, int lineCount, int direction,
                           int editableSpans, List<String> editActions) {}
}
