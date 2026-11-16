package com.healthmd.typescripthost;

import static org.junit.Assert.*;
import java.util.Base64;
import org.junit.Test;

public final class DailyShadowBridgeCodecTest {
    private interface Check { void run() throws Exception; }
    private static void rejected(Check check) throws Exception {
        try { check.run(); fail("expected fixed rejection"); }
        catch (DailyShadowBridgeCodec.Failure error) { assertEquals(error.code, error.getMessage()); }
        catch (DailyShadowMemoryStore.StoreException error) { assertEquals(error.code, error.getMessage()); }
    }
    @Test public void strictFlatDecodedKeysTypesAndTrailingInput() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            for (String args : new String[] {"[]", "null", "{", "{}x", "{\"x\":true}",
                    "{\"x\":{}}", "{\"x\":[]}", "{\"x\":1.0}", "{\"x\":1e0}",
                    "{\"x\":-0}", "{\"x\":01}", "{\"x\":0,}", "{\"x\":\"\\ud800\"}",
                    "{\"handle\":\"a\",\"h\\u0061ndle\":\"b\"}", "{\"x\":\"a\n\"}",
                    "{\"x\":\"\\uＦＦＦＦ\"}"}) {
                rejected(() -> DailyShadowBridgeCodec.dispatch(store, "sha_update", args, ""));
            }
            rejected(() -> DailyShadowBridgeCodec.dispatch(store, "sha_create", "{\"extra\":1}", ""));
            rejected(() -> DailyShadowBridgeCodec.dispatch(store, "sha_create", "{}", "YQ=="));
            rejected(() -> DailyShadowBridgeCodec.dispatch(store, "unknown", "{}", ""));
            rejected(() -> DailyShadowBridgeCodec.dispatch(store, "spool_read", "{\"handle\":\"a\",\"offsetDecimal\":\"0\",\"maximumBytes\":\"1\"}", ""));
            assertEquals("null", DailyShadowBridgeCodec.dispatch(store, "tick", " \n { } \t", ""));
        }
    }
    @Test public void canonicalBase64IsBoundedBeforeDecodeAndRoundTrips() throws Exception {
        for (String encoded : new String[] {"A", "AA", "AAA", "====", "YQ=", "YQ===", "YQ==\n", "Y Q==", "YQ--", "YR==", "YWJ=", "éé==", "AAAA===="}) {
            rejected(() -> DailyShadowBridgeCodec.decodeChunk(encoded));
        }
        byte[] bytes = new byte[65536];
        for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) i;
        assertArrayEquals(bytes, DailyShadowBridgeCodec.decodeChunk(Base64.getEncoder().encodeToString(bytes)));
        rejected(() -> DailyShadowBridgeCodec.decodeChunk(Base64.getEncoder().encodeToString(new byte[65537])));
        assertArrayEquals(new byte[0], DailyShadowBridgeCodec.decodeChunk(""));
    }
    @Test public void realJcaAndSpoolCapabilitiesUseOnlyClosedBridgeOperations() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String hash = DailyShadowBridgeCodec.dispatch(store, "sha_create", "{}", "");
            assertEquals("null", DailyShadowBridgeCodec.dispatch(store, "sha_update", "{\"handle\":"+hash+"}", "YWJj"));
            String digest = DailyShadowBridgeCodec.dispatch(store, "sha_finish", "{\"handle\":"+hash+"}", "");
            assertEquals("\"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad\"", digest);
            String spool = DailyShadowBridgeCodec.dispatch(store, "spool_begin", "{\"purpose\":\"artifact\",\"maximumByteCountDecimal\":\"3\"}", "");
            assertEquals("null", DailyShadowBridgeCodec.dispatch(store, "spool_append", "{\"handle\":"+spool+",\"offsetDecimal\":\"0\"}", "YWJj"));
            assertEquals("null", DailyShadowBridgeCodec.dispatch(store, "spool_seal", "{\"handle\":"+spool+",\"byteCountDecimal\":\"3\",\"sha256\":"+digest+"}", ""));
            assertEquals("\"YWJj\"", DailyShadowBridgeCodec.dispatch(store, "spool_read", "{\"handle\":"+spool+",\"offsetDecimal\":\"0\",\"maximumBytes\":3}", ""));
            assertEquals("null", DailyShadowBridgeCodec.dispatch(store, "spool_drop", "{\"handle\":"+spool+"}", ""));
            rejected(() -> DailyShadowBridgeCodec.dispatch(store, "sha_finish", "{\"handle\":"+hash+"}", ""));
        }
    }
    @Test public void terminalCatalogRetiresOnlyFatalOrDisposedHostErrors() {
        for (String code : new String[] {"host_unavailable", "host_output_invalid", "host_disposed"})
            assertTrue(DailyShadowBridgeCodec.terminalHostCode(code));
        for (String code : new String[] {null, "host_sequence_invalid", "host_cancelled", "host_busy", "invalid_batch"})
            assertFalse(DailyShadowBridgeCodec.terminalHostCode(code));
    }
    private static void code(String expected, Check check) throws Exception {
        try { check.run(); fail("expected fixed boundary code"); }
        catch (DailyShadowBridgeCodec.Failure error) { assertEquals(expected, error.code); }
    }
    @Test public void frozenPortableFramingCodesMatchNativeForSingleInvalidInputs() throws Exception {
        for (String value : new String[] {null, "\ud800", "\udc00", "a\ud800b"})
            code("host_sequence_invalid", () -> DailyShadowBridgeCodec.validateControl(value));
        for (String value : new String[] {"x".repeat(1025), "é".repeat(513), "😀".repeat(257), "x".repeat(1024) + "\ud800"})
            code("host_limit_exceeded", () -> DailyShadowBridgeCodec.validateControl(value));
        DailyShadowBridgeCodec.validateControl("x".repeat(1024));
        DailyShadowBridgeCodec.validateControl("é".repeat(512));
        DailyShadowBridgeCodec.validateControl("😀".repeat(256));
        for (String value : new String[] {null, "A", "YR==", "YQ=", "YQ==\n", "éé=="})
            code("host_sequence_invalid", () -> DailyShadowBridgeCodec.decodeChunk(value));
        code("host_limit_exceeded", () -> DailyShadowBridgeCodec.decodeChunk("A".repeat(87385)));
        code("host_sequence_invalid", () -> DailyShadowBridgeCodec.decodeChunk("!".repeat(87384)));
        code("host_limit_exceeded", () -> DailyShadowBridgeCodec.decodeChunk(Base64.getEncoder().encodeToString(new byte[65537])));
    }
    @Test public void textBoundsRejectMalformedUtf16WithoutLossyEncoding() {
        assertFalse(DailyShadowBridgeCodec.boundedText("\ud800", 1024));
        assertFalse(DailyShadowBridgeCodec.boundedText("\udc00", 1024));
        assertTrue(DailyShadowBridgeCodec.boundedText("😀", 4));
        assertFalse(DailyShadowBridgeCodec.boundedText("😀", 3));
        assertFalse(DailyShadowBridgeCodec.boundedText(null, 1024));
    }
}
