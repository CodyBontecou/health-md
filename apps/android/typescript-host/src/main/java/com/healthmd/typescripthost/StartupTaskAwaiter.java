package com.healthmd.typescripthost;

import com.facebook.react.interfaces.TaskInterface;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;

/** Observes local disposal without relying on asynchronous RN destruction to finish. */
final class StartupTaskAwaiter {
    private static final long SLICE_NANOS = TimeUnit.MILLISECONDS.toNanos(50);

    enum Result { READY, DISPOSED, UNAVAILABLE }

    private StartupTaskAwaiter() {}

    static Result await(TaskInterface<?> task, BooleanSupplier disposed, long timeout, TimeUnit unit)
            throws InterruptedException {
        return await(task, disposed, unit.toNanos(timeout), System::nanoTime);
    }

    // Inject only the monotonic clock for deterministic policy tests; this does not create a runtime.
    static Result await(TaskInterface<?> task, BooleanSupplier disposed, long timeoutNanos,
            LongSupplier nanoTime) throws InterruptedException {
        long started = nanoTime.getAsLong();
        while (true) {
            if (disposed.getAsBoolean()) return Result.DISPOSED;
            if (task.isCompleted()) {
                if (disposed.getAsBoolean()) return Result.DISPOSED;
                return task.isFaulted() || task.isCancelled() ? Result.UNAVAILABLE : Result.READY;
            }
            long remaining = timeoutNanos - (nanoTime.getAsLong() - started);
            if (remaining <= 0) return Result.UNAVAILABLE;
            task.waitForCompletion(Math.min(SLICE_NANOS, remaining), TimeUnit.NANOSECONDS);
        }
    }
}
