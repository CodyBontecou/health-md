package com.healthmd.typescripthost;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.Test;

/** Actual Java/JCA service tests; no Android application, native engine or external store. */
public final class DailyShadowMemoryStoreTest {
    private static final String EMPTY = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    private static final String ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

    @Test public void nativeSha256MatchesKnownVectorsAndConsumesFinishedHandles() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String empty = store.createHash();
            assertEquals(EMPTY, store.finishHash(empty));
            expect("host_sequence_invalid", () -> store.finishHash(empty));
            expect("host_sequence_invalid", () -> store.discardHash(empty));
            String abc = store.createHash();
            store.updateHash(abc, bytes("a"));
            store.updateHash(abc, bytes("bc"));
            assertEquals(ABC, store.finishHash(abc));
            String million = store.createHash();
            byte[] chunk = new byte[10_000];
            Arrays.fill(chunk, (byte) 'a');
            for (int i = 0; i < 100; i++) store.updateHash(million, chunk);
            assertEquals("cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0",
                    store.finishHash(million));
        }
    }

    @Test public void rejectedHashUpdatesAreAtomicAndInputDoesNotAliasDigest() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.createHash();
            expect("host_limit_exceeded", () -> store.updateHash(handle,
                    new byte[DailyShadowMemoryStore.MAX_CHUNK_BYTES + 1]));
            expect("host_sequence_invalid", () -> store.updateHash(handle, null));
            byte[] input = bytes("abc");
            store.updateHash(handle, input);
            input[0] = 0;
            assertEquals(ABC, store.finishHash(handle));
            String discarded = store.createHash();
            store.discardHash(discarded);
            expect("host_sequence_invalid", () -> store.updateHash(discarded, bytes("x")));
        }
    }

    @Test public void spoolAppendSealAndReadEnforceExactBytesAndTerminalState() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.beginSpool("artifact", "3");
            byte[] input = bytes("abc");
            store.appendSpool(handle, "0", input);
            input[0] = 0;
            expect("host_sequence_invalid", () -> store.appendSpool(handle, "0", bytes("x")));
            expect("host_sequence_invalid", () -> store.appendSpool(handle, "03", bytes("x")));
            expect("host_sequence_invalid", () -> store.readSpool(handle, "0", 3));
            expect("host_limit_exceeded", () -> store.appendSpool(handle, "3", bytes("x")));
            expect("host_digest_mismatch", () -> store.sealSpool(handle, "2", ABC));
            expect("host_digest_mismatch", () -> store.sealSpool(handle, "3", ABC.toUpperCase(java.util.Locale.ROOT)));
            expect("host_digest_mismatch", () -> store.sealSpool(handle, "3", EMPTY));
            store.appendSpool(handle, "3", new byte[0]);
            store.sealSpool(handle, "3", ABC);
            byte[] read = store.readSpool(handle, "0", 3);
            assertArrayEquals(bytes("abc"), read);
            read[0] = 0;
            assertArrayEquals(bytes("abc"), store.readSpool(handle, "0", 3));
            expect("host_sequence_invalid", () -> store.appendSpool(handle, "3", new byte[0]));
            expect("host_sequence_invalid", () -> store.sealSpool(handle, "3", ABC));
            expect("host_sequence_invalid", () -> store.readSpool(handle, "4", 1));
            expect("host_limit_exceeded", () -> store.readSpool(handle, "0", -1));
            expect("host_limit_exceeded", () -> store.readSpool(handle, "0", 65_537));
            assertEquals(0, store.readSpool(handle, "3", 65_536).length);
            expect("host_limit_exceeded", () -> store.readSpool(handle, "0", 0));
            store.dropSpool(handle);
            expect("host_sequence_invalid", () -> store.readSpool(handle, "0", 1));
            expect("host_sequence_invalid", () -> store.dropSpool(handle));
        }
    }

    @Test public void malformedAndOverflowedDecimalOffsetsCannotBecomeRoundedNumbers() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.beginSpool("artifact", "1");
            for (String invalid : new String[] {null, "", "00", "01", "+1", "-1", "-0", " 1", "1 ",
                    "1.0", "1e0", "١", "１", "9223372036854775808", "18446744073709551615"}) {
                expect("host_sequence_invalid", () -> store.beginSpool("artifact", invalid));
                expect("host_sequence_invalid", () -> store.appendSpool(handle, invalid, bytes("x")));
            }
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "9223372036854775807"));
            expect("host_sequence_invalid", () -> store.appendSpool(handle, "9007199254740993", bytes("x")));
            store.appendSpool(handle, "0", bytes("x"));
            store.sealSpool(handle, "1", digest(bytes("x")));
            expect("host_sequence_invalid", () -> store.readSpool(handle, "9007199254740993", 1));
            assertArrayEquals(bytes("x"), store.readSpool(handle, "0", 1));
        }
    }

    @Test public void quotaReservationsAdmitSemanticReplacementThenArtifactsAndFailedBeginIsAtomic() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            expect("host_scope_unsupported", () -> store.beginSpool("destination", "1"));
            expect("host_limit_exceeded", () -> store.beginSpool("semantic_result", "33554433"));
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "8388609"));
            String oldResult = store.beginSpool("semantic_result", "33554432");
            String nextResult = store.beginSpool("semantic_result", "33554432");
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            expect("host_limit_exceeded", () -> store.beginSpool("semantic_result", "1"));
            store.dropSpool(oldResult);
            List<String> artifacts = new ArrayList<>();
            for (int i = 0; i < 4; i++) artifacts.add(store.beginSpool("artifact", "8388608"));
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            store.dropSpool(nextResult);
            // Artifact aggregate remains capped even with 32 MiB of native quota free.
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            String replacement = store.beginSpool("semantic_result", "33554432");
            store.dropSpool(replacement);
            for (String handle : artifacts) store.dropSpool(handle);
            // No failed begin leaked either quota counter.
            store.dropSpool(store.beginSpool("semantic_result", "33554432"));
            store.dropSpool(store.beginSpool("artifact", "8388608"));
        }
    }

    @Test public void retainedPagesStayBoundedForTinyAppendsAndCrossPageCopies() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            byte[] expected = new byte[2 * DailyShadowMemoryStore.MAX_CHUNK_BYTES + 7];
            for (int i = 0; i < expected.length; i++) expected[i] = (byte) (i * 31);
            String handle = store.beginSpool("artifact", Integer.toString(expected.length));
            int offset = 0;
            for (int size : new int[] {1, 65_536, 65_536, 6}) {
                store.appendSpool(handle, Integer.toString(offset), Arrays.copyOfRange(expected, offset, offset + size));
                offset += size;
            }
            store.sealSpool(handle, Integer.toString(expected.length), digest(expected));
            assertArrayEquals(Arrays.copyOfRange(expected, 65_530, 65_530 + 65_536),
                    store.readSpool(handle, "65530", 65_536));
            assertArrayEquals(Arrays.copyOfRange(expected, expected.length - 7, expected.length),
                    store.readSpool(handle, Integer.toString(expected.length - 7), 65_536));
            String tiny = store.beginSpool("artifact", "10000");
            byte[] unit = bytes("a");
            for (int i = 0; i < 10_000; i++) store.appendSpool(tiny, Integer.toString(i), unit);
            // Validate retained allocation bounds, including the clipped final page. No per-append
            // objects may turn a byte quota into unbounded native metadata retention.
            var spools = DailyShadowMemoryStore.class.getDeclaredField("spools");
            spools.setAccessible(true);
            Object state = ((Map<?, ?>) spools.get(store)).get(tiny);
            var pages = state.getClass().getDeclaredField("pages");
            pages.setAccessible(true);
            List<?> retained = (List<?>) pages.get(state);
            assertEquals(1, retained.size());
            assertEquals(10_000, ((byte[]) retained.get(0)).length);
        }
    }

    @Test public void onlyOneConcurrentAppendCanClaimAnOffset() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.beginSpool("artifact", "1");
            ExecutorService workers = Executors.newFixedThreadPool(2);
            CountDownLatch start = new CountDownLatch(1);
            AtomicInteger accepted = new AtomicInteger();
            AtomicInteger rejected = new AtomicInteger();
            AtomicReference<byte[]> winner = new AtomicReference<>();
            try {
                List<Future<?>> futures = new ArrayList<>();
                for (byte value : new byte[] {1, 2}) {
                    futures.add(workers.submit(() -> {
                        try {
                            if (!start.await(5, TimeUnit.SECONDS)) throw new AssertionError("start timeout");
                            store.appendSpool(handle, "0", new byte[] {value});
                            winner.set(new byte[] {value});
                            accepted.incrementAndGet();
                        } catch (DailyShadowMemoryStore.StoreException error) {
                            assertEquals("host_sequence_invalid", error.code);
                            rejected.incrementAndGet();
                        } catch (InterruptedException error) {
                            Thread.currentThread().interrupt();
                            throw new AssertionError("worker interrupted");
                        }
                    }));
                }
                start.countDown();
                for (Future<?> future : futures) future.get(5, TimeUnit.SECONDS);
                assertEquals(1, accepted.get());
                assertEquals(1, rejected.get());
                store.sealSpool(handle, "1", digest(winner.get()));
                assertArrayEquals(winner.get(), store.readSpool(handle, "0", 1));
            } finally { workers.shutdownNow(); }
        }
    }

    @Test public void handlesAreSessionOwnedAndCloseCannotAffectAnotherOwner() throws Exception {
        try (DailyShadowMemoryStore first = new DailyShadowMemoryStore();
                DailyShadowMemoryStore other = new DailyShadowMemoryStore()) {
            String firstHash = first.createHash();
            String firstSpool = first.beginSpool("artifact", "0");
            String otherHash = other.createHash();
            String otherSpool = other.beginSpool("artifact", "0");
            expect("host_sequence_invalid", () -> other.updateHash(firstHash, bytes("x")));
            expect("host_sequence_invalid", () -> other.finishHash(firstHash));
            expect("host_sequence_invalid", () -> other.discardHash(firstHash));
            expect("host_sequence_invalid", () -> other.appendSpool(firstSpool, "0", new byte[0]));
            expect("host_sequence_invalid", () -> other.sealSpool(firstSpool, "0", EMPTY));
            expect("host_sequence_invalid", () -> other.readSpool(firstSpool, "0", 0));
            expect("host_sequence_invalid", () -> other.dropSpool(firstSpool));
            first.close();
            first.close();
            expect("host_disposed", () -> first.createHash());
            expect("host_disposed", () -> first.updateHash(firstHash, new byte[0]));
            expect("host_disposed", () -> first.finishHash(firstHash));
            expect("host_disposed", () -> first.discardHash(firstHash));
            expect("host_disposed", () -> first.beginSpool("artifact", "0"));
            expect("host_disposed", () -> first.appendSpool(firstSpool, "0", new byte[0]));
            expect("host_disposed", () -> first.sealSpool(firstSpool, "0", EMPTY));
            expect("host_disposed", () -> first.readSpool(firstSpool, "0", 0));
            expect("host_disposed", () -> first.dropSpool(firstSpool));
            assertEquals(EMPTY, other.finishHash(otherHash));
            other.sealSpool(otherSpool, "0", EMPTY);
            assertEquals(0, other.readSpool(otherSpool, "0", 65_536).length);
        }
    }

    @Test public void zeroByteResourcesAndConsumedHashesCannotBypassLiveHandleCap() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String zero = store.beginSpool("artifact", "0");
            List<String> hashes = new ArrayList<>();
            for (int i = 1; i < DailyShadowMemoryStore.MAX_LIVE_HANDLES; i++) hashes.add(store.createHash());
            expect("host_limit_exceeded", () -> store.createHash());
            expect("host_limit_exceeded", () -> store.beginSpool("semantic_result", "0"));
            assertEquals(EMPTY, store.finishHash(hashes.remove(0)));
            String admitted = store.beginSpool("semantic_result", "0");
            store.dropSpool(admitted);
            store.discardHash(hashes.remove(0));
            store.dropSpool(store.beginSpool("artifact", "0"));
            store.appendSpool(zero, "0", new byte[0]);
            store.sealSpool(zero, "0", EMPTY);
            assertEquals(0, store.readSpool(zero, "0", 1).length);
        }
    }

    @Test public void successfulSealReleasesOnlyUnusedReservationAndAllowsMoreThanFourTinyArtifacts() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            List<String> sealed = new ArrayList<>();
            for (int i = 0; i < 12; i++) {
                String handle = store.beginSpool("artifact", "8388608");
                store.appendSpool(handle, "0", bytes("abc"));
                store.sealSpool(handle, "3", ABC);
                sealed.add(handle);
                assertEquals(3L * sealed.size(), counter(store, "reservedBytes"));
                assertEquals(3L * sealed.size(), counter(store, "reservedArtifactBytes"));
                assertEquals(3L, retainedBytes(store, handle));
                expect("host_sequence_invalid", () -> store.appendSpool(handle, "3", bytes("x")));
            }
            String dropped = sealed.remove(0);
            store.dropSpool(dropped);
            long afterDrop = 3L * sealed.size();
            expect("host_sequence_invalid", () -> store.dropSpool(dropped));
            assertEquals(afterDrop, counter(store, "reservedBytes"));
            assertEquals(afterDrop, counter(store, "reservedArtifactBytes"));
            for (String handle : sealed) store.dropSpool(handle);
            assertEquals(0L, counter(store, "reservedBytes"));
            assertEquals(0L, counter(store, "reservedArtifactBytes"));
        }
    }

    @Test public void failedAndRepeatedSealsCannotReleaseReservationsOrAlterRetainedBytes() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.beginSpool("artifact", "8388608");
            store.appendSpool(handle, "0", bytes("abc"));
            List<String> unfinished = new ArrayList<>();
            for (int i = 0; i < 3; i++) unfinished.add(store.beginSpool("artifact", "8388608"));
            long before = counter(store, "reservedArtifactBytes");
            for (String[] bad : new String[][] {{"2", ABC}, {"3", EMPTY}, {"3", ABC.toUpperCase(java.util.Locale.ROOT)}}) {
                expect("host_digest_mismatch", () -> store.sealSpool(handle, bad[0], bad[1]));
                assertEquals(before, counter(store, "reservedBytes"));
                assertEquals(before, counter(store, "reservedArtifactBytes"));
                assertEquals(65_536L, retainedBytes(store, handle));
                expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            }
            store.sealSpool(handle, "3", ABC);
            long after = 3L * 8_388_608L + 3L;
            expect("host_sequence_invalid", () -> store.sealSpool(handle, "3", ABC));
            assertEquals(after, counter(store, "reservedBytes"));
            assertEquals(after, counter(store, "reservedArtifactBytes"));
            assertArrayEquals(bytes("abc"), store.readSpool(handle, "0", 3));
            String admitted = store.beginSpool("artifact", "8388605");
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            store.dropSpool(admitted);
            store.dropSpool(handle);
            assertEquals(3L * 8_388_608L, counter(store, "reservedArtifactBytes"));
            for (String pending : unfinished) store.dropSpool(pending);
            assertEquals(0L, counter(store, "reservedBytes"));
        }
    }

    @Test public void sealedFinalPageAndZeroByteSpoolsRetainExactlyTheirChargedBytes() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String handle = store.beginSpool("semantic_result", "33554432");
            byte[] first = new byte[65_536];
            Arrays.fill(first, (byte) 17);
            byte[] tail = bytes("abcdefg");
            store.appendSpool(handle, "0", first);
            store.appendSpool(handle, "65536", tail);
            assertEquals(131_072L, retainedBytes(store, handle));
            byte[] expected = Arrays.copyOf(first, first.length + tail.length);
            System.arraycopy(tail, 0, expected, first.length, tail.length);
            store.sealSpool(handle, Integer.toString(expected.length), digest(expected));
            assertEquals(expected.length, retainedBytes(store, handle));
            assertEquals(expected.length, counter(store, "reservedBytes"));
            assertArrayEquals(tail, store.readSpool(handle, "65536", 65_536));
            String empty = store.beginSpool("artifact", "8388608");
            store.sealSpool(empty, "0", EMPTY);
            assertEquals(0L, retainedBytes(store, empty));
            assertEquals(0L, counter(store, "reservedArtifactBytes"));
            assertEquals(expected.length, counter(store, "reservedBytes"));
            store.dropSpool(empty);
            store.dropSpool(handle);
            assertEquals(0L, counter(store, "reservedBytes"));
        }
    }

    @Test public void apiArtifactMaximumIs32MiBWhileLocalMaximumAndUnknownPurposeStayUnchanged() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String api = store.beginSpool("api_artifact", "33554432");
            assertEquals(33_554_432L, DailyShadowMemoryStore.MAX_API_ARTIFACT_BYTES);
            assertEquals(33_554_432L, counter(store, "reservedBytes"));
            assertEquals(33_554_432L, counter(store, "reservedArtifactBytes"));
            expect("host_limit_exceeded", () -> store.beginSpool("api_artifact", "33554433"));
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "8388609"));
            expect("host_scope_unsupported", () -> store.beginSpool("api", "1"));
            store.dropSpool(api);
            store.dropSpool(store.beginSpool("artifact", "8388608"));
            store.dropSpool(store.beginSpool("semantic_result", "33554432"));
            assertEquals(0L, counter(store, "reservedBytes"));
        }
    }

    @Test public void sealedJsonHelperAndApiArtifactShareOneTotalAndNativeReservationBudget() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String helper = store.beginSpool("artifact", "8388608");
            store.appendSpool(helper, "0", bytes("abc"));
            store.sealSpool(helper, "3", ABC);
            expect("host_limit_exceeded", () -> store.beginSpool("api_artifact", "33554432"));
            String api = store.beginSpool("api_artifact", "33554429");
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            expect("host_limit_exceeded", () -> store.beginSpool("api_artifact", "1"));
            String semantic = store.beginSpool("semantic_result", "33554432");
            assertEquals(67_108_864L, counter(store, "reservedBytes"));
            assertEquals(33_554_432L, counter(store, "reservedArtifactBytes"));
            expect("host_limit_exceeded", () -> store.beginSpool("semantic_result", "1"));
            store.dropSpool(semantic);
            store.dropSpool(api);
            assertEquals(3L, counter(store, "reservedArtifactBytes"));
            store.dropSpool(helper);
            assertEquals(0L, counter(store, "reservedBytes"));
            String halfApi = store.beginSpool("api_artifact", "16777216");
            String localOne = store.beginSpool("artifact", "8388608");
            String localTwo = store.beginSpool("artifact", "8388608");
            expect("host_limit_exceeded", () -> store.beginSpool("api_artifact", "1"));
            store.dropSpool(localOne);
            String apiRemaining = store.beginSpool("api_artifact", "8388608");
            expect("host_limit_exceeded", () -> store.beginSpool("artifact", "1"));
            store.dropSpool(halfApi); store.dropSpool(localTwo); store.dropSpool(apiRemaining);
            assertEquals(0L, counter(store, "reservedArtifactBytes"));
        }
    }

    @Test public void tinyApiSealTrimsAndCopiesBeforeReleasingQuotaAndCannotReleaseTwice() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String api = store.beginSpool("api_artifact", "33554432");
            byte[] input = bytes("abc");
            store.appendSpool(api, "0", input); input[0] = 0;
            expect("host_digest_mismatch", () -> store.sealSpool(api, "3", EMPTY));
            assertEquals(33_554_432L, counter(store, "reservedArtifactBytes"));
            assertEquals(65_536L, retainedBytes(store, api));
            store.sealSpool(api, "3", ABC);
            assertEquals(3L, retainedBytes(store, api));
            assertEquals(3L, counter(store, "reservedArtifactBytes"));
            assertEquals(3L, counter(store, "reservedBytes"));
            byte[] output = store.readSpool(api, "0", 3); output[0] = 0;
            assertArrayEquals(bytes("abc"), store.readSpool(api, "0", 65_536));
            expect("host_sequence_invalid", () -> store.appendSpool(api, "3", bytes("x")));
            expect("host_sequence_invalid", () -> store.sealSpool(api, "3", ABC));
            assertEquals(3L, counter(store, "reservedArtifactBytes"));
            store.dropSpool(api);
            expect("host_sequence_invalid", () -> store.dropSpool(api));
            assertEquals(0L, counter(store, "reservedBytes"));
            assertEquals(0L, counter(store, "reservedArtifactBytes"));
        }
    }

    @Test public void apiArtifactCanRetainMoreThanLocalLimitWithSameChunkAndIndependentDigestRules() throws Exception {
        try (DailyShadowMemoryStore store = new DailyShadowMemoryStore()) {
            String api = store.beginSpool("api_artifact", "33554432");
            byte[] chunk = new byte[65_536]; Arrays.fill(chunk, (byte) 41);
            MessageDigest expected = MessageDigest.getInstance("SHA-256");
            for (int i = 0; i < 129; i++) {
                store.appendSpool(api, Integer.toString(i * chunk.length), chunk);
                expected.update(chunk);
            }
            expect("host_limit_exceeded", () -> store.appendSpool(api, Integer.toString(129 * chunk.length), new byte[65_537]));
            StringBuilder hash = new StringBuilder();
            for (byte part : expected.digest()) hash.append(String.format(java.util.Locale.ROOT, "%02x", part & 255));
            long length = 129L * chunk.length;
            store.sealSpool(api, Long.toString(length), hash.toString());
            assertTrue(length > DailyShadowMemoryStore.MAX_ARTIFACT_BYTES);
            assertEquals(length, retainedBytes(store, api));
            assertEquals(length, counter(store, "reservedArtifactBytes"));
            assertArrayEquals(chunk, store.readSpool(api, "8388608", 65_536));
        }
    }

    private static long counter(DailyShadowMemoryStore store, String name) throws Exception {
        var field = DailyShadowMemoryStore.class.getDeclaredField(name);
        field.setAccessible(true);
        return field.getLong(store);
    }
    private static long retainedBytes(DailyShadowMemoryStore store, String handle) throws Exception {
        var field = DailyShadowMemoryStore.class.getDeclaredField("spools");
        field.setAccessible(true);
        Object spool = ((Map<?, ?>) field.get(store)).get(handle);
        var pages = spool.getClass().getDeclaredField("pages");
        pages.setAccessible(true);
        long bytes = 0;
        for (Object page : (List<?>) pages.get(spool)) bytes += ((byte[]) page).length;
        var reserved = spool.getClass().getDeclaredField("reservedBytes");
        reserved.setAccessible(true);
        assertTrue(bytes <= reserved.getLong(spool));
        return bytes;
    }

    private static byte[] bytes(String value) { return value.getBytes(StandardCharsets.UTF_8); }
    private static String digest(byte[] bytes) throws Exception {
        StringBuilder result = new StringBuilder();
        for (byte part : MessageDigest.getInstance("SHA-256").digest(bytes)) {
            result.append(String.format(java.util.Locale.ROOT, "%02x", part & 255));
        }
        return result.toString();
    }
    private interface Action { void run() throws Exception; }
    private static void expect(String code, Action action) throws Exception {
        try { action.run(); fail("expected fixed native-store failure"); }
        catch (DailyShadowMemoryStore.StoreException error) {
            assertEquals(code, error.code);
            assertEquals(code, error.getMessage());
            assertNull(error.getCause());
        }
    }
}
