package com.healthmd.typescripthost;

import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/** Start submission shares its lifetime lock with native owner removal/destruction. */
final class RuntimeStartGate {
    private RuntimeStartGate() {}
    static final class Closed extends Exception {
        private static final long serialVersionUID = 1L;
        Closed() { super("host_disposed"); }
    }
    static <T> T submit(Object lifetimeLock, BooleanSupplier disposed, Supplier<T> start) throws Closed {
        synchronized (lifetimeLock) {
            if (disposed.getAsBoolean()) throw new Closed();
            return start.get();
        }
    }
}
