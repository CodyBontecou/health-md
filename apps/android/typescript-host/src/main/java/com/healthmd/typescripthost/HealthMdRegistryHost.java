package com.healthmd.typescripthost;

import android.content.Context;
import android.os.Looper;
import com.facebook.react.BaseReactPackage;
import com.facebook.react.ReactHost;
import com.facebook.react.ReactPackage;
import com.facebook.react.ReactPackageTurboModuleManagerDelegate;
import com.facebook.react.bridge.JSBundleLoader;
import com.facebook.react.bridge.JavaScriptModule;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.defaults.DefaultComponentsRegistry;
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint;
import com.facebook.react.defaults.DefaultReactHostDelegate;
import com.facebook.react.defaults.DefaultTurboModuleManagerDelegate;
import com.facebook.react.fabric.ComponentFactory;
import com.facebook.react.interfaces.TaskInterface;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.react.runtime.ReactHostImpl;
import com.facebook.react.runtime.CoreReactPackage;
import com.facebook.react.runtime.hermes.HermesInstance;
import com.facebook.react.soloader.OpenSourceMergedSoMapping;
import com.facebook.soloader.SoLoader;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import kotlin.Unit;

/**
 * Packaged, headless React Native/Hermes registry adapter. The caller owns its lifetime and must
 * execute on a worker thread. No Activity, Metro, permissions, secrets or user stores are used.
 * This read-only migration path never changes the existing export authority.
 */
public final class HealthMdRegistryHost implements AutoCloseable {
    private static final int MAX_REQUEST_BYTES = 1_024;
    private static final int MAX_RESPONSE_BYTES = 2 * 1_024 * 1_024;
    // Operational upper bound only; it is not a measured performance qualification budget.
    private static final long WAIT_SECONDS = 30;
    private static boolean initialized;
    private final Context context;
    private final Object executionLock = new Object();
    private final Object lifetimeLock = new Object();
    private final AtomicBoolean disposed = new AtomicBoolean();
    private final AtomicReference<RuntimeInstance> host = new AtomicReference<>();
    private final AtomicLong sequence = new AtomicLong();

    public HealthMdRegistryHost(Context context) {
        this.context = context.getApplicationContext();
    }

    /** Returns the exact shared operation response. Host failures use health-free fixed codes. */
    public String execute(String requestJSON) throws HostException {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            throw new HostException("host_worker_required");
        }
        if (requestJSON == null || requestJSON.length() > MAX_REQUEST_BYTES
                || !hasWellFormedUTF16(requestJSON)
                || requestJSON.getBytes(StandardCharsets.UTF_8).length > MAX_REQUEST_BYTES) {
            throw new HostException("invalid_request");
        }
        synchronized (executionLock) {
            ensureOpen();
            Pending operation = new Pending(Long.toUnsignedString(sequence.incrementAndGet()));
            RuntimeInstance runtime = null;
            try {
                runtime = getOrCreateHost();
                ReactHost instance = runtime.host;
                synchronized (lifetimeLock) {
                    ensureOpen();
                    runtime.results.begin(operation);
                }
                TaskInterface<Void> startup = RuntimeStartGate.submit(lifetimeLock, disposed::get, instance::start);
                StartupTaskAwaiter.Result started = StartupTaskAwaiter.await(
                        startup, disposed::get, WAIT_SECONDS, TimeUnit.SECONDS);
                if (started == StartupTaskAwaiter.Result.DISPOSED) {
                    throw new HostException("host_disposed");
                }
                if (started != StartupTaskAwaiter.Result.READY) {
                    throw new HostException("host_unavailable");
                }
                ensureOpen();
                if (instance.getCurrentReactContext() == null) {
                    throw new HostException("host_unavailable");
                }
                RegistryCallable callable = instance.getCurrentReactContext()
                        .getJSModule(RegistryCallable.class);
                if (callable == null) throw new HostException("host_unavailable");
                callable.execute(operation.token, requestJSON);
                return operation.result.get(WAIT_SECONDS, TimeUnit.SECONDS);
            } catch (RuntimeStartGate.Closed error) {
                discardHost();
                throw new HostException("host_disposed");
            } catch (HostException error) {
                discardHost();
                throw error;
            } catch (InterruptedException error) {
                discardHost();
                Thread.currentThread().interrupt();
                throw new HostException("host_cancelled");
            } catch (ExecutionException error) {
                discardHost();
                if (error.getCause() instanceof HostException) {
                    throw (HostException) error.getCause();
                }
                throw new HostException("host_unavailable");
            } catch (Exception | LinkageError error) {
                discardHost();
                ensureOpen();
                throw new HostException("host_unavailable");
            } finally {
                if (runtime != null) runtime.results.end(operation);
            }
        }
    }

    private RuntimeInstance getOrCreateHost() throws Exception {
        RuntimeInstance existing = host.get();
        if (existing != null) return existing;
        initializeRuntime(context);
        RuntimeResults results = new RuntimeResults();
        ResultPackage resultPackage = new ResultPackage(results);
        DefaultReactHostDelegate delegate = new DefaultReactHostDelegate(
                "healthmd-registry",
                JSBundleLoader.createAssetLoader(context, "assets://healthmd-registry.android.js", true),
                Collections.singletonList(resultPackage),
                new HermesInstance(),
                null,
                error -> {
                    results.fail("host_unavailable");
                    return Unit.INSTANCE;
                },
                new RegistryModuleDelegateBuilder(resultPackage));
        ComponentFactory components = new ComponentFactory();
        DefaultComponentsRegistry.register(components);
        RuntimeInstance created = new RuntimeInstance(
                new ReactHostImpl(context, delegate, components, false, false), results);
        synchronized (lifetimeLock) {
            if (!disposed.get()) {
                host.set(created);
                return created;
            }
        }
        destroy(created);
        throw new HostException("host_disposed");
    }

    static synchronized void initializeRuntime(Context context) throws Exception {
        if (!initialized) {
            SoLoader.init(context, OpenSourceMergedSoMapping.INSTANCE);
            DefaultNewArchitectureEntryPoint.load();
            initialized = true;
        }
    }

    private void ensureOpen() throws HostException {
        if (disposed.get()) throw new HostException("host_disposed");
    }

    private void discardHost() {
        RuntimeInstance existing;
        synchronized (lifetimeLock) {
            existing = host.getAndSet(null);
        }
        destroy(existing);
    }

    private static void destroy(RuntimeInstance runtime) {
        if (runtime == null) return;
        try {
            runtime.host.destroy("registry host operation ended", null);
        } catch (Exception | LinkageError ignored) {
            // The failed instance is never reused. Preserve the original fixed operation error.
        }
    }

    /** Cancels local waiting and asynchronously disposes the owned RN runtime. */
    @Override public void close() {
        RuntimeInstance existing;
        synchronized (lifetimeLock) {
            if (!disposed.compareAndSet(false, true)) return;
            existing = host.getAndSet(null);
            if (existing != null) existing.results.fail("host_disposed");
        }
        destroy(existing);
    }

    public interface RegistryCallable extends JavaScriptModule {
        void execute(String token, String requestJSON);
    }

    public static final class HostException extends Exception {
        public final String code;
        private HostException(String code) {
            super(code);
            this.code = code;
        }
    }

    private static final class RuntimeInstance {
        final ReactHost host;
        final RuntimeResults results;
        RuntimeInstance(ReactHost host, RuntimeResults results) {
            this.host = host;
            this.results = results;
        }
    }

    static final class Pending {
        final String token;
        final CompletableFuture<String> result = new CompletableFuture<>();
        Pending(String token) { this.token = token; }
    }

    /** Each delegate and native module can address only the requests of its own RN instance. */
    static final class RuntimeResults {
        private final AtomicReference<Pending> pending = new AtomicReference<>();

        void begin(Pending operation) { pending.set(operation); }
        void end(Pending operation) { pending.compareAndSet(operation, null); }

        void fail(String code) {
            Pending operation = pending.get();
            if (operation != null) operation.result.completeExceptionally(new HostException(code));
        }

        void complete(String token, String responseJSON) {
            Pending operation = pending.get();
            if (operation == null || !operation.token.equals(token)) return;
            if (responseJSON == null || responseJSON.length() > MAX_RESPONSE_BYTES
                    || !hasWellFormedUTF16(responseJSON)
                    || responseJSON.getBytes(StandardCharsets.UTF_8).length > MAX_RESPONSE_BYTES) {
                operation.result.completeExceptionally(new HostException("host_output_invalid"));
            } else {
                operation.result.complete(responseJSON);
            }
        }
    }

    /** Validates code units before any native/UTF-8 bridge can replace malformed text. */
    static boolean hasWellFormedUTF16(String value) {
        for (int i = 0; i < value.length(); i++) {
            char unit = value.charAt(i);
            if (Character.isHighSurrogate(unit)) {
                if (++i >= value.length() || !Character.isLowSurrogate(value.charAt(i))) return false;
            } else if (Character.isLowSurrogate(unit)) return false;
        }
        return true;
    }

    /**
     * RN 0.86.3 prepends CoreReactPackage to delegate packages. Validate that exact shape and
     * remove Core before building module providers, so its native modules are never constructed.
     * RN's default C++ engine intrinsics (microtasks/performance/DOM) remain; no OS package,
     * legacy/Core logging module, MainReactPackage, or developer package is admitted here.
     */
    static List<ReactPackage> restrictedPackages(List<? extends ReactPackage> packages, ReactPackage allowed) {
        if (allowed == null || packages.size() != 2) {
            throw new IllegalStateException("host_unavailable");
        }
        boolean sawCore = false;
        boolean sawAllowed = false;
        for (ReactPackage candidate : packages) {
            if (candidate == allowed && !sawAllowed) {
                sawAllowed = true;
            } else if (candidate != null && !sawCore
                    && candidate.getClass() == CoreReactPackage.class) {
                sawCore = true;
            } else {
                throw new IllegalStateException("host_unavailable");
            }
        }
        if (!sawCore || !sawAllowed) throw new IllegalStateException("host_unavailable");
        return Collections.singletonList(allowed);
    }

    private static final class RegistryModuleDelegateBuilder
            extends ReactPackageTurboModuleManagerDelegate.Builder {
        private final ReactPackage allowed;
        RegistryModuleDelegateBuilder(ReactPackage allowed) { this.allowed = allowed; }

        @Override protected ReactPackageTurboModuleManagerDelegate build(
                ReactApplicationContext context, List<? extends ReactPackage> packages) {
            return new DefaultTurboModuleManagerDelegate.Builder()
                    .setPackages(restrictedPackages(packages, allowed))
                    .setReactApplicationContext(context)
                    .build();
        }
    }

    private final class ResultPackage extends BaseReactPackage {
        private final RuntimeResults results;
        ResultPackage(RuntimeResults results) { this.results = results; }

        @Override public NativeModule getModule(String name, ReactApplicationContext context) {
            return "HealthMdRegistryResult".equals(name) ? new ResultModule(context, results) : null;
        }

        @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
            return () -> Collections.singletonMap("HealthMdRegistryResult", new ReactModuleInfo(
                    "HealthMdRegistryResult", ResultModule.class.getName(), false, false, false, false));
        }
    }

    public final class ResultModule extends ReactContextBaseJavaModule {
        private final RuntimeResults results;
        ResultModule(ReactApplicationContext context, RuntimeResults results) {
            super(context);
            this.results = results;
        }
        @Override public String getName() { return "HealthMdRegistryResult"; }

        @ReactMethod public void complete(String token, String responseJSON) {
            results.complete(token, responseJSON);
        }
    }
}
