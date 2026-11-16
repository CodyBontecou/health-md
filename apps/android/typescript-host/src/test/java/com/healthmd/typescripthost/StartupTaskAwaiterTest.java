package com.healthmd.typescripthost;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import com.facebook.react.interfaces.TaskInterface;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.Test;

/** Policy tests use a controllable Task, not an engine or a claim of RN runtime success. */
public final class StartupTaskAwaiterTest {
    @Test public void disposalDoesNotWaitForUnfinishedNativeStartup() throws Exception {
        AtomicBoolean disposed = new AtomicBoolean();
        FakeTask task = new FakeTask();
        task.onWait = () -> disposed.set(true);
        assertEquals(StartupTaskAwaiter.Result.DISPOSED,
                StartupTaskAwaiter.await(task, disposed::get, TimeUnit.SECONDS.toNanos(30), task.clock::get));
        assertEquals(1, task.waits);
        assertEquals(TimeUnit.MILLISECONDS.toNanos(50), task.maxWaitNanos);
        assertTrue(!task.completed);
    }

    @Test public void totalDeadlineIsNotRestartedByPolling() throws Exception {
        FakeTask task = new FakeTask();
        assertEquals(StartupTaskAwaiter.Result.UNAVAILABLE,
                StartupTaskAwaiter.await(task, () -> false, TimeUnit.MILLISECONDS.toNanos(125), task.clock::get));
        assertEquals(3, task.waits);
        assertEquals(TimeUnit.MILLISECONDS.toNanos(125), task.clock.get());
        assertEquals(TimeUnit.MILLISECONDS.toNanos(50), task.maxWaitNanos);
    }

    @Test public void completedFaultedCancelledAndDisposedTasksStayDistinct() throws Exception {
        FakeTask task = new FakeTask();
        task.completed = true;
        assertEquals(StartupTaskAwaiter.Result.READY,
                StartupTaskAwaiter.await(task, () -> false, 1, task.clock::get));
        task.faulted = true;
        assertEquals(StartupTaskAwaiter.Result.UNAVAILABLE,
                StartupTaskAwaiter.await(task, () -> false, 1, task.clock::get));
        task.faulted = false;
        task.cancelled = true;
        assertEquals(StartupTaskAwaiter.Result.UNAVAILABLE,
                StartupTaskAwaiter.await(task, () -> false, 1, task.clock::get));
        assertEquals(StartupTaskAwaiter.Result.DISPOSED,
                StartupTaskAwaiter.await(task, () -> true, 1, task.clock::get));
        assertEquals(0, task.waits);
    }

    @Test public void disposalWinsWhenStartupCompletesInTheSameSlice() throws Exception {
        AtomicBoolean disposed = new AtomicBoolean();
        FakeTask task = new FakeTask();
        task.onWait = () -> { task.completed = true; disposed.set(true); };
        assertEquals(StartupTaskAwaiter.Result.DISPOSED,
                StartupTaskAwaiter.await(task, disposed::get, TimeUnit.SECONDS.toNanos(30), task.clock::get));
        assertEquals(1, task.waits);
    }

    @Test public void interruptionIsPropagatedToTheHostCancellationBoundary() throws Exception {
        FakeTask task = new FakeTask();
        task.interrupt = true;
        try {
            StartupTaskAwaiter.await(task, () -> false, TimeUnit.SECONDS.toNanos(30), task.clock::get);
            fail("expected interruption");
        } catch (InterruptedException expected) {
            assertEquals(1, task.waits);
        }
    }

    private static final class FakeTask implements TaskInterface<Void> {
        final AtomicLong clock = new AtomicLong();
        Runnable onWait = () -> {};
        boolean completed;
        boolean cancelled;
        boolean faulted;
        boolean interrupt;
        int waits;
        long maxWaitNanos;

        @Override public boolean waitForCompletion(long duration, TimeUnit unit)
                throws InterruptedException {
            waits++;
            long nanos = unit.toNanos(duration);
            maxWaitNanos = Math.max(maxWaitNanos, nanos);
            if (interrupt) throw new InterruptedException();
            clock.addAndGet(nanos);
            onWait.run();
            return completed;
        }
        @Override public void waitForCompletion() { throw new AssertionError("unbounded wait"); }
        @Override public Void getResult() { return null; }
        @Override public Exception getError() { return null; }
        @Override public boolean isCompleted() { return completed; }
        @Override public boolean isCancelled() { return cancelled; }
        @Override public boolean isFaulted() { return faulted; }
    }
}
