package com.healthmd.typescripthost;

import static org.junit.Assert.*;
import org.junit.Test;

public final class DailyShadowResponseValidatorTest {
    private static void rejected(String value) throws Exception {
        try { DailyShadowResponseValidator.validate(value); fail("expected strict response rejection"); }
        catch (DailyShadowResponseValidator.Failure error) { assertEquals("host_output_invalid", error.getMessage()); }
    }
    @Test public void envelopeAndNestedDecodedDuplicateKeysAreRejected() throws Exception {
        for (String value : new String[] {
            "{\"ok\":true,\"ok\":false,\"result\":null}",
            "{\"ok\":true,\"o\\u006b\":true,\"result\":null}",
            "{\"ok\":true,\"result\":{\"x\":0,\"\\u0078\":1}}",
            "{\"ok\":true,\"result\":[{\"x\":0,\"x\":1}]}",
            "{\"ok\":false,\"error\":{\"stage\":\"host\",\"code\":\"a\",\"message\":\"x\",\"code\":\"b\"}}",
            "{\"ok\":true,\"unknown\":null}", "{\"ok\":true,\"result\":null,\"unknown\":1}",
            "{\"ok\":false,\"error\":{\"stage\":\"unknown\",\"code\":\"a\",\"message\":\"x\"}}",
            "{\"ok\":\"true\",\"result\":null}", "{\"ok\":false,\"error\":null}",
            "{\"ok\":true,\"result\":null}false", "[]", "null", "{}",
            "{\"ok\":true,\"result\":\"\\ud800\"}", "{\"ok\":true,\"result\":\"\udc00\"}",
        }) rejected(value);
        assertNull(DailyShadowResponseValidator.validate("{\"ok\":true,\"result\":{\"x\":1,\"y\":[false,null,{\"z\":\"\\ud83d\\ude00\"}]}}"));
    }
    @Test public void allNumberTokensAreStrictWithoutRounding() throws Exception {
        for (String number : new String[] {"+1", "01", "-01", "1.", ".1", "1e", "1e+", "NaN", "Infinity", "--1", "1 1"}) {
            rejected("{\"ok\":true,\"result\":" + number + "}");
        }
        for (String number : new String[] {"0", "-0", "1", "-1", "1.5", "1e+25", "1E-25", "9007199254740993", "18446744073709551615"}) {
            assertNull(DailyShadowResponseValidator.validate("{\"ok\":true,\"result\":" + number + "}"));
        }
    }
    @Test public void depthAndUtf8BoundsFailClosed() throws Exception {
        rejected("{\"ok\":true,\"result\":" + "[".repeat(64) + "0" + "]".repeat(64) + "}");
        assertNull(DailyShadowResponseValidator.validate("{\"ok\":true,\"result\":" + "[".repeat(62) + "0" + "]".repeat(62) + "}"));
        rejected("{\"ok\":true,\"result\":\"" + "é".repeat(49152) + "\"}");
        rejected(null);
    }
    @Test public void fixedFatalCatalogOnlyAppliesToHostStage() throws Exception {
        for (String code : new String[] {"host_unavailable", "host_output_invalid", "host_disposed"}) {
            assertEquals(code, DailyShadowResponseValidator.validate("{\"ok\":false,\"error\":{\"stage\":\"host\",\"code\":\"" + code + "\",\"message\":\"fixed\"}}"));
        }
        assertNull(DailyShadowResponseValidator.validate("{\"ok\":false,\"error\":{\"stage\":\"semantic\",\"code\":\"invalid_batch\",\"message\":\"fixed\"}}"));
        assertNull(DailyShadowResponseValidator.validate("{\"ok\":false,\"error\":{\"stage\":\"host\",\"code\":\"host_sequence_invalid\",\"message\":\"fixed\"}}"));
    }
}
