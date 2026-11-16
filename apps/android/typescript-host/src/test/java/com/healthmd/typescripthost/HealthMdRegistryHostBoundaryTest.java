package com.healthmd.typescripthost;

import org.junit.Test;

/** Runs the host's strict Unicode and native-package admission checks without a device. */
public final class HealthMdRegistryHostBoundaryTest {
    @Test public void nativeBoundaryRejectsLossyTextAndUnexpectedPackages() throws Exception {
        HealthMdRegistryHostBoundaryCheck.main(new String[0]);
    }
}
