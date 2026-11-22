package com.healthmd.typescripthost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertThrows;

import java.util.concurrent.ExecutionException;
import org.junit.Test;

/** Runs the host's strict Unicode and native-package admission checks without a device. */
public final class HealthMdRegistryHostBoundaryTest {
    @Test public void nativeBoundaryRejectsLossyTextAndUnexpectedPackages() throws Exception {
        HealthMdRegistryHostBoundaryCheck.main(new String[0]);
    }

    @Test public void retiredRuntimeCannotFailOrCompleteReplacementRequest() throws Exception {
        var retired = new HealthMdRegistryHost.RuntimeResults();
        var previous = new HealthMdRegistryHost.Pending("1");
        retired.begin(previous);
        retired.fail("host_unavailable");
        assertError(previous, "host_unavailable");
        retired.end(previous);

        var replacement = new HealthMdRegistryHost.RuntimeResults();
        var current = new HealthMdRegistryHost.Pending("2");
        replacement.begin(current);
        retired.fail("host_unavailable");
        retired.complete(current.token, "{}");
        replacement.complete(previous.token, "{}");
        assertFalse(current.result.isDone());

        replacement.complete(current.token, "{\"exact\":true}");
        assertEquals("{\"exact\":true}", current.result.get());
        replacement.end(current);
    }

    @Test public void owningRuntimeStillRejectsInvalidOutputAndReleasesOnClose() {
        var runtime = new HealthMdRegistryHost.RuntimeResults();
        var invalid = new HealthMdRegistryHost.Pending("1");
        runtime.begin(invalid);
        runtime.complete(invalid.token, "\uD800");
        assertError(invalid, "host_output_invalid");
        runtime.end(invalid);

        var closed = new HealthMdRegistryHost.Pending("2");
        runtime.begin(closed);
        runtime.fail("host_disposed");
        runtime.complete(closed.token, "{}");
        assertError(closed, "host_disposed");
    }

    private static void assertError(HealthMdRegistryHost.Pending pending, String code) {
        ExecutionException failure = assertThrows(ExecutionException.class, pending.result::get);
        assertEquals(code, ((HealthMdRegistryHost.HostException) failure.getCause()).code);
    }
}
