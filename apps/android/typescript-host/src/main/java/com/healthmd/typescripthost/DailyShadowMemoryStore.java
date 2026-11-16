package com.healthmd.typescripthost;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * One private daily-shadow session's in-memory capabilities. A handle is useful only to the
 * instance that created it. No paths, Android context, SDK, credentials or external I/O exist here.
 * Methods serialize validation and mutation; returned/input bytes never alias retained pages.
 */
public final class DailyShadowMemoryStore implements AutoCloseable {
    public static final int MAX_CHUNK_BYTES = 65_536;
    public static final long MAX_SEMANTIC_BYTES = 33_554_432L;
    public static final long MAX_ARTIFACT_BYTES = 8_388_608L;
    /** Existing API-item exception; it shares the ordinary total-artifact quota. */
    public static final long MAX_API_ARTIFACT_BYTES = 33_554_432L;
    public static final long MAX_TOTAL_ARTIFACT_BYTES = 33_554_432L;
    public static final long MAX_NATIVE_SPOOL_BYTES = 67_108_864L;
    /** Private operational cap, including zero-byte spools and unfinished hash handles. */
    public static final int MAX_LIVE_HANDLES = 128;

    private final Map<String, HashState> hashes = new HashMap<>();
    private final Map<String, Spool> spools = new HashMap<>();
    private long reservedBytes;
    private long reservedArtifactBytes;
    private boolean disposed;

    public synchronized String createHash() throws StoreException {
        ensureOpen();
        ensureHandleCapacity();
        MessageDigest digest = sha256();
        String handle = newHandle();
        hashes.put(handle, new HashState(digest));
        return handle;
    }

    public synchronized void updateHash(String handle, byte[] bytes) throws StoreException {
        ensureOpen();
        HashState state = ownHash(handle);
        checkChunk(bytes);
        long nextBytes = checkedAdd(state.byteCount, bytes.length);
        // All current inputs/results/artifact plans fit this private operational bound.
        if (nextBytes > MAX_NATIVE_SPOOL_BYTES) throw failure("host_limit_exceeded");
        byte[] snapshot = bytes.clone();
        state.digest.update(snapshot);
        state.byteCount = nextBytes;
    }

    /** Finishing consumes the hash handle. Only unfinished handles may be discarded. */
    public synchronized String finishHash(String handle) throws StoreException {
        ensureOpen();
        HashState state = ownHash(handle);
        String result = hex(state.digest.digest());
        hashes.remove(handle);
        return result;
    }

    public synchronized void discardHash(String handle) throws StoreException {
        ensureOpen();
        HashState state = ownHash(handle);
        hashes.remove(handle);
        resetForDisposal(state.digest);
    }

    /** Reserve the declared maximum before admission, without allocating its body up front. */
    public synchronized String beginSpool(String purpose, String maximumByteCountDecimal)
            throws StoreException {
        ensureOpen();
        final boolean artifact;
        final long maximum;
        if ("semantic_result".equals(purpose)) {
            artifact = false;
            maximum = MAX_SEMANTIC_BYTES;
        } else if ("artifact".equals(purpose)) {
            artifact = true;
            maximum = MAX_ARTIFACT_BYTES;
        } else if ("api_artifact".equals(purpose)) {
            artifact = true;
            maximum = MAX_API_ARTIFACT_BYTES;
        } else throw failure("host_scope_unsupported");
        long requested = decimal(maximumByteCountDecimal);
        if (requested > maximum) throw failure("host_limit_exceeded");
        long nextReserved = checkedAdd(reservedBytes, requested);
        long nextArtifacts = artifact ? checkedAdd(reservedArtifactBytes, requested) : reservedArtifactBytes;
        if (nextReserved > MAX_NATIVE_SPOOL_BYTES || nextArtifacts > MAX_TOTAL_ARTIFACT_BYTES) {
            throw failure("host_limit_exceeded");
        }
        ensureHandleCapacity();
        String handle = newHandle();
        spools.put(handle, new Spool(requested, artifact));
        reservedBytes = nextReserved;
        reservedArtifactBytes = nextArtifacts;
        return handle;
    }

    /** Sequential, append-only mutation. Rejected offsets/limits cannot change stored bytes. */
    public synchronized void appendSpool(String handle, String offsetDecimal, byte[] bytes)
            throws StoreException {
        ensureOpen();
        Spool spool = ownSpool(handle);
        if (spool.sealed || decimal(offsetDecimal) != spool.byteCount) throw failure("host_sequence_invalid");
        checkChunk(bytes);
        long nextBytes = checkedAdd(spool.byteCount, bytes.length);
        if (nextBytes > spool.maximumBytes) throw failure("host_limit_exceeded");
        byte[] snapshot = bytes.clone();
        int requiredPages = (int) ((nextBytes + MAX_CHUNK_BYTES - 1) / MAX_CHUNK_BYTES);
        spool.pages.ensureCapacity(requiredPages);
        while (spool.pages.size() < requiredPages) {
            long pageStart = (long) spool.pages.size() * MAX_CHUNK_BYTES;
            int capacity = (int) Math.min(MAX_CHUNK_BYTES, spool.maximumBytes - pageStart);
            spool.pages.add(new byte[capacity]);
        }
        int consumed = 0;
        long position = spool.byteCount;
        while (consumed < snapshot.length) {
            byte[] page = spool.pages.get((int) (position / MAX_CHUNK_BYTES));
            int pageOffset = (int) (position % MAX_CHUNK_BYTES);
            int count = Math.min(snapshot.length - consumed, page.length - pageOffset);
            System.arraycopy(snapshot, consumed, page, pageOffset, count);
            consumed += count;
            position += count;
        }
        spool.byteCount = nextBytes;
    }

    /** Verify actual retained bytes independently. A bad descriptor does not seal or alter data. */
    public synchronized void sealSpool(String handle, String byteCountDecimal, String expectedSha256)
            throws StoreException {
        ensureOpen();
        Spool spool = ownSpool(handle);
        if (spool.sealed) throw failure("host_sequence_invalid");
        long expectedBytes = decimal(byteCountDecimal);
        if (expectedBytes != spool.byteCount || !lowercaseSha256(expectedSha256)) {
            throw failure("host_digest_mismatch");
        }
        MessageDigest digest = sha256();
        long remaining = spool.byteCount;
        for (byte[] page : spool.pages) {
            int count = (int) Math.min(page.length, remaining);
            digest.update(page, 0, count);
            remaining -= count;
        }
        if (!hex(digest.digest()).equals(expectedSha256)) throw failure("host_digest_mismatch");
        // A verified immutable spool no longer needs its unused append allowance. Trim the
        // retained allocation first so reducing the reservation cannot undercount live pages.
        if (!spool.pages.isEmpty()) {
            int last = spool.pages.size() - 1;
            byte[] page = spool.pages.get(last);
            int used = (int) (spool.byteCount - (long) last * MAX_CHUNK_BYTES);
            if (used < page.length) {
                byte[] trimmed = Arrays.copyOf(page, used);
                spool.pages.set(last, trimmed);
                Arrays.fill(page, (byte) 0);
            }
        }
        long released = spool.reservedBytes - spool.byteCount;
        reservedBytes -= released;
        if (spool.artifact) reservedArtifactBytes -= released;
        spool.reservedBytes = spool.byteCount;
        spool.sealed = true;
    }

    public synchronized byte[] readSpool(String handle, String offsetDecimal, int maximumBytes)
            throws StoreException {
        ensureOpen();
        Spool spool = ownSpool(handle);
        if (!spool.sealed) throw failure("host_sequence_invalid");
        long offset = decimal(offsetDecimal);
        if (maximumBytes <= 0 || maximumBytes > MAX_CHUNK_BYTES) throw failure("host_limit_exceeded");
        if (offset > spool.byteCount) throw failure("host_sequence_invalid");
        int size = (int) Math.min(maximumBytes, spool.byteCount - offset);
        byte[] copy = new byte[size];
        int written = 0;
        while (written < size) {
            byte[] page = spool.pages.get((int) (offset / MAX_CHUNK_BYTES));
            int pageOffset = (int) (offset % MAX_CHUNK_BYTES);
            int count = Math.min(size - written, page.length - pageOffset);
            System.arraycopy(page, pageOffset, copy, written, count);
            written += count;
            offset += count;
        }
        return copy;
    }

    public synchronized void dropSpool(String handle) throws StoreException {
        ensureOpen();
        Spool spool = ownSpool(handle);
        wipe(spool);
        spools.remove(handle);
        reservedBytes -= spool.reservedBytes;
        if (spool.artifact) reservedArtifactBytes -= spool.reservedBytes;
    }

    /** Idempotent; it releases only this instance's resources and invalidates all its handles. */
    @Override public synchronized void close() {
        if (disposed) return;
        disposed = true;
        for (HashState hash : hashes.values()) resetForDisposal(hash.digest);
        for (Spool spool : spools.values()) wipe(spool);
        hashes.clear();
        spools.clear();
        reservedBytes = 0;
        reservedArtifactBytes = 0;
    }

    private void ensureOpen() throws StoreException {
        if (disposed) throw failure("host_disposed");
    }

    private void ensureHandleCapacity() throws StoreException {
        if (hashes.size() + spools.size() >= MAX_LIVE_HANDLES) throw failure("host_limit_exceeded");
    }

    private String newHandle() {
        String handle;
        do { handle = UUID.randomUUID().toString(); }
        while (hashes.containsKey(handle) || spools.containsKey(handle));
        return handle;
    }

    private HashState ownHash(String handle) throws StoreException {
        HashState state = handle != null && handle.length() == 36 ? hashes.get(handle) : null;
        if (state == null) throw failure("host_sequence_invalid");
        return state;
    }

    private Spool ownSpool(String handle) throws StoreException {
        Spool spool = handle != null && handle.length() == 36 ? spools.get(handle) : null;
        if (spool == null) throw failure("host_sequence_invalid");
        return spool;
    }

    private static void checkChunk(byte[] bytes) throws StoreException {
        if (bytes == null) throw failure("host_sequence_invalid");
        if (bytes.length > MAX_CHUNK_BYTES) throw failure("host_limit_exceeded");
    }

    private static long decimal(String value) throws StoreException {
        if (value == null || value.length() == 0 || value.length() > 19
                || (value.length() > 1 && value.charAt(0) == '0')) throw failure("host_sequence_invalid");
        long result = 0;
        for (int i = 0; i < value.length(); i++) {
            int digit = value.charAt(i) - '0';
            if (digit < 0 || digit > 9) throw failure("host_sequence_invalid");
            try { result = Math.addExact(Math.multiplyExact(result, 10), digit); }
            catch (ArithmeticException error) { throw failure("host_sequence_invalid"); }
        }
        return result;
    }

    private static long checkedAdd(long left, long right) throws StoreException {
        try { return Math.addExact(left, right); }
        catch (ArithmeticException error) { throw failure("host_limit_exceeded"); }
    }

    private static boolean lowercaseSha256(String value) {
        if (value == null || value.length() != 64) return false;
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
        }
        return true;
    }

    private static MessageDigest sha256() throws StoreException {
        try { return MessageDigest.getInstance("SHA-256"); }
        catch (NoSuchAlgorithmException error) { throw failure("host_unavailable"); }
    }

    private static String hex(byte[] bytes) {
        char[] text = new char[bytes.length * 2];
        String alphabet = "0123456789abcdef";
        for (int i = 0; i < bytes.length; i++) {
            text[i * 2] = alphabet.charAt((bytes[i] & 255) >>> 4);
            text[i * 2 + 1] = alphabet.charAt(bytes[i] & 15);
        }
        return new String(text);
    }

    private static void wipe(Spool spool) {
        for (byte[] page : spool.pages) Arrays.fill(page, (byte) 0);
        spool.pages.clear();
    }

    private static void resetForDisposal(MessageDigest digest) {
        try { digest.reset(); }
        catch (RuntimeException ignored) { /* No failed provider state is retained or reused. */ }
    }

    private static StoreException failure(String code) { return new StoreException(code); }

    public static final class StoreException extends Exception {
        private static final long serialVersionUID = 1L;
        public final String code;
        private StoreException(String code) { super(code); this.code = code; }
    }

    private static final class HashState {
        final MessageDigest digest;
        long byteCount;
        HashState(MessageDigest digest) { this.digest = digest; }
    }

    private static final class Spool {
        final long maximumBytes;
        long reservedBytes;
        final boolean artifact;
        final ArrayList<byte[]> pages = new ArrayList<>();
        long byteCount;
        boolean sealed;
        Spool(long maximumBytes, boolean artifact) {
            this.maximumBytes = maximumBytes;
            this.reservedBytes = maximumBytes;
            this.artifact = artifact;
        }
    }
}
