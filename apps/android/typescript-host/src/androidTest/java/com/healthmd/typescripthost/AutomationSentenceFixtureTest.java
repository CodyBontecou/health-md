package com.healthmd.typescripthost;

import static org.junit.Assert.*;

import android.app.Instrumentation;
import android.content.Context;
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
        JSONArray cases = readCases(context, "automation-sentence-native-v1.json",
                "d6c42ecf8068a0eff01388e6cbf0ab92470331900b0fba9b8d01c65ab142af0c");
        JSONArray outputCases = readCases(context, "automation-output-choices-native-v1.json",
                "a6e56898f91d4684f58a8ee57fdde8988c30b4a5f05b1a9ed9f17457262057fc");
        JSONArray rangeCases = readCases(context, "automation-range-native-v1.json",
                "eb594ecdcf8d69a5ae4aaa29dcba77ace562cc778335e42556e7f7ddfb95ce02");
        JSONArray timingCases = readCases(context, "automation-timing-native-v1.json",
                "08b0bcda9344945076834e88e54340a91b437f4f5ab0717d689f9b5462d1f863");
        Intent intent = new Intent(context, AutomationSentenceFixtureActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        var activity = (AutomationSentenceFixtureActivity) instrumentation.startActivitySync(intent);
        try {
            verifyMountedSentences(activity, cases);
            verifyMountedOutput(activity, outputCases);
            verifyMountedRange(activity, rangeCases);
            verifyMountedTiming(activity, timingCases, rangeCases, outputCases);
        } finally {
            instrumentation.runOnMainSync(activity::finish);
            instrumentation.waitForIdleSync();
        }
    }

    private static JSONArray readCases(Context context, String name, String pin) throws Exception {
        try (InputStream input = context.getAssets().open(name);
                ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[4096];
            for (int count; (count = input.read(chunk)) != -1;) {
                assertTrue("bounded fixture", output.size() + count <= 32 * 1024);
                output.write(chunk, 0, count);
            }
            byte[] data = output.toByteArray();
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(data);
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format(java.util.Locale.ROOT, "%02x", b & 255));
            assertEquals("immutable fixture", pin, hex.toString());
            return new JSONObject(new String(data, StandardCharsets.UTF_8)).getJSONArray("cases");
        }
    }

    private void verifyMountedSentences(AutomationSentenceFixtureActivity activity, JSONArray cases) throws Exception {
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
    }

    private void verifyMountedOutput(AutomationSentenceFixtureActivity activity, JSONArray cases) throws Exception {
        assertEquals(192, cases.length());
        JSONArray defaults = cases.getJSONArray(10).getJSONArray(5);
        assertEquals("[null,null,null]", defaults.toString());
        Reading summary = awaitReading(activity, "output-summary", "Write to Fixture folder.");
        assertEquals(summary.text(), summary.label());
        assertTrue(summary.editActions().isEmpty());

        String before = outputSentence(cases, 105);
        Reading initial = awaitReading(activity, "output-composer", before);
        assertEquals(before, initial.label());
        assertEquals(3, initial.editableSpans());
        assertEquals(List.of("Edit metrics", "Edit formats", "Edit note"), initial.editActions());
        assertTrue(invokeChoice(activity, "output-composer", "Edit formats"));
        String after = outputSentence(cases, 153);
        Reading refreshed = awaitReading(activity, "output-composer", after);
        assertEquals(after, refreshed.label());
        assertEquals(initial.editActions(), refreshed.editActions());
        assertEquals("output/formats", awaitReading(activity, "sentence-selection", "output/formats").text());
    }

    private void verifyMountedRange(AutomationSentenceFixtureActivity activity, JSONArray cases) throws Exception {
        assertEquals(114, cases.length());
        String summaryText = rangeSentence(cases.getJSONArray(94).getJSONArray(6));
        Reading summary = awaitReading(activity, "range-summary", summaryText);
        assertEquals(summaryText, summary.label());
        assertTrue(summary.editActions().isEmpty());

        String initialText = rangeSentence(cases.getJSONArray(0).getJSONArray(6));
        Reading initial = awaitReading(activity, "range-composer", initialText);
        assertEquals(initialText, initial.label());
        assertEquals(1, initial.editableSpans());
        assertEquals(List.of("Edit date range"), initial.editActions());
        assertTrue(invokeChoice(activity, "range-composer", "Edit date range"));
        String savedText = rangeSentence(cases.getJSONArray(39).getJSONArray(6));
        Reading saved = awaitReading(activity, "range-composer", savedText);
        assertEquals(savedText, saved.label());
        assertEquals(1, saved.editableSpans());
        assertEquals(initial.editActions(), saved.editActions());
        assertEquals("range/range", awaitReading(activity, "sentence-selection", "range/range").text());
    }

    private boolean invokeChoice(AutomationSentenceFixtureActivity activity, String viewId, String label) {
        AtomicBoolean invoked = new AtomicBoolean();
        instrumentation.runOnMainSync(() -> {
            var composer = (TextView) activity.getWindow().getDecorView().findViewWithTag(viewId);
            for (var action : composer.createAccessibilityNodeInfo().getActionList()) {
                if (label.equals(String.valueOf(action.getLabel()))) {
                    invoked.set(composer.performAccessibilityAction(action.getId(), new Bundle()));
                }
            }
        });
        return invoked.get();
    }

    private void verifyMountedTiming(AutomationSentenceFixtureActivity activity, JSONArray timing, JSONArray ranges,
                                     JSONArray outputs) throws Exception {
        assertEquals(172, timing.length());
        String manual = "[\"manual\",false,\"none\",null,null]";
        assertEquals(manual, timing.getJSONArray(164).getJSONArray(3).toString());
        assertEquals(manual, timing.getJSONArray(90).getJSONArray(3).toString());
        assertEquals("[\"weekly\",false,\"clock\",7,null]", timing.getJSONArray(128).getJSONArray(3).toString());
        String pausedRange = ranges.getJSONArray(94).getJSONArray(6).getString(0);
        String summaryText = "Manually, write " + pausedRange + ".";
        Reading summary = awaitReading(activity, "timing-summary", summaryText);
        assertEquals(summaryText, summary.label());
        assertTrue(summary.editActions().isEmpty());

        String range = ranges.getJSONArray(39).getJSONArray(6).getString(0);
        String formats = outputs.getJSONArray(153).getJSONArray(5).getString(1);
        String suffix = ", write " + range + " as " + formats + ".";
        String initialText = "Manually" + suffix;
        Reading initial = awaitReading(activity, "timing-composer", initialText);
        assertEquals(initialText, initial.label());
        assertEquals(List.of("Edit timing", "Edit date range", "Edit formats"), initial.editActions());
        assertTrue(invokeChoice(activity, "timing-composer", "Edit timing"));
        String savedText = "Every Sunday at 5:15 PM" + suffix;
        Reading saved = awaitReading(activity, "timing-composer", savedText);
        assertEquals(savedText, saved.label());
        assertEquals(3, saved.editableSpans());
        assertTrue(saved.editableChoices().containsAll(List.of("5:15 PM", range, formats)));
        assertEquals(initial.editActions(), saved.editActions());
        assertEquals("timing/when", awaitReading(activity, "sentence-selection", "timing/when").text());
    }

    private static String rangeSentence(JSONArray nativeRange) throws Exception {
        String label = nativeRange.getString(0);
        return nativeRange.getString(nativeRange.length() - 1).equals("multi")
                ? "Write metrics for " + label + "." : "Write " + label + "’s metrics.";
    }

    private static String outputSentence(JSONArray cases, int index) throws Exception {
        JSONArray row = cases.getJSONArray(index);
        JSONArray nativeOutput = row.getJSONArray(5);
        assertEquals(row.getJSONArray(4).toString(), nativeOutput.toString());
        return "Write " + nativeOutput.getString(0) + " as " + nativeOutput.getString(1) + " and " + nativeOutput.getString(2) + ".";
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
                    var choices = new ArrayList<String>();
                    if (text instanceof Spanned styled) {
                        for (UnderlineSpan span : styled.getSpans(0, text.length(), UnderlineSpan.class)) {
                            choices.add(text.subSequence(styled.getSpanStart(span), styled.getSpanEnd(span)).toString());
                        }
                    }
                    found.set(new Reading(text.toString(), view.getContentDescription() == null ? "" :
                            view.getContentDescription().toString(), view.getLineCount(),
                            view.getLayout().getParagraphDirection(0), choices, labels));
                }
            });
            if (found.get() != null && (expected == null || expected.equals(found.get().text()))) return found.get();
            SystemClock.sleep(50);
        } while (SystemClock.uptimeMillis() < deadline);
        throw new AssertionError("Synthetic text did not mount: " + tag);
    }

    private record Reading(String text, String label, int lineCount, int direction,
                           List<String> editableChoices, List<String> editActions) {
        int editableSpans() { return editableChoices.size(); }
    }
}
