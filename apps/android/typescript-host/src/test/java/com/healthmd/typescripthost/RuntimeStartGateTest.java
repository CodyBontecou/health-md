package com.healthmd.typescripthost;

import static org.junit.Assert.*;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.Test;

/** Deterministic submission/retirement ordering only; no RN process or app is started. */
public final class RuntimeStartGateTest {
    private static final class Owner {
        final Object lock = new Object();
        final AtomicBoolean disposed = new AtomicBoolean();
        final AtomicInteger starts = new AtomicInteger();
        final AtomicInteger destroys = new AtomicInteger();
        final AtomicBoolean owned = new AtomicBoolean(true);
        void close() {
            synchronized (lock) {
                disposed.set(true);
                if (owned.getAndSet(false)) destroys.incrementAndGet();
            }
        }
    }
    @Test public void closeWinsBarrierBeforeStartSubmissionSoNoRuntimeCanStart() throws Exception {
        Owner owner = new Owner();
        CountDownLatch obtainedReference = new CountDownLatch(1), releaseSubmit = new CountDownLatch(1);
        ExecutorService worker = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> result = worker.submit(() -> {
                obtainedReference.countDown(); // caller has captured its host reference
                if (!releaseSubmit.await(5, TimeUnit.SECONDS)) throw new AssertionError("barrier timeout");
                try {
                    RuntimeStartGate.submit(owner.lock, owner.disposed::get, () -> owner.starts.incrementAndGet());
                    return false;
                } catch (RuntimeStartGate.Closed error) { return true; }
            });
            assertTrue(obtainedReference.await(5, TimeUnit.SECONDS));
            owner.close(); releaseSubmit.countDown();
            assertTrue(result.get(5, TimeUnit.SECONDS));
            assertEquals(0, owner.starts.get()); assertEquals(1, owner.destroys.get());
        } finally { releaseSubmit.countDown(); worker.shutdownNow(); }
    }
    @Test public void startSubmissionWinsBarrierAndCloseDestroysTheOwnedRuntime() throws Exception {
        Owner owner = new Owner();
        CountDownLatch insideSubmit = new CountDownLatch(1), releaseSubmit = new CountDownLatch(1);
        CountDownLatch attemptingClose = new CountDownLatch(1);
        ExecutorService workers = Executors.newFixedThreadPool(2);
        try {
            Future<Integer> start = workers.submit(() -> RuntimeStartGate.submit(owner.lock, owner.disposed::get, () -> {
                owner.starts.incrementAndGet(); insideSubmit.countDown();
                try { if (!releaseSubmit.await(5, TimeUnit.SECONDS)) throw new AssertionError("barrier timeout"); }
                catch (InterruptedException error) { Thread.currentThread().interrupt(); throw new AssertionError("interrupted"); }
                // Close cannot destroy between guard and start submission.
                assertFalse(owner.disposed.get()); assertEquals(0, owner.destroys.get()); return 7;
            }));
            assertTrue(insideSubmit.await(5, TimeUnit.SECONDS));
            Future<?> close = workers.submit(() -> { attemptingClose.countDown(); owner.close(); });
            assertTrue(attemptingClose.await(5, TimeUnit.SECONDS)); releaseSubmit.countDown();
            assertEquals(Integer.valueOf(7), start.get(5, TimeUnit.SECONDS)); close.get(5, TimeUnit.SECONDS);
            assertEquals(1, owner.starts.get()); assertEquals(1, owner.destroys.get()); assertTrue(owner.disposed.get());
            owner.close(); assertEquals(1, owner.destroys.get());
        } finally { releaseSubmit.countDown(); workers.shutdownNow(); }
    }
}
