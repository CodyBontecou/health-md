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
import com.facebook.react.defaults.DefaultReactHostDelegate;
import com.facebook.react.defaults.DefaultTurboModuleManagerDelegate;
import com.facebook.react.fabric.ComponentFactory;
import com.facebook.react.interfaces.TaskInterface;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.react.runtime.ReactHostImpl;
import com.facebook.react.runtime.hermes.HermesInstance;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.UUID;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.locks.ReentrantLock;
import com.facebook.react.bridge.Promise;
import java.util.concurrent.atomic.AtomicReference;
import kotlin.Unit;

/** Private packaged daily-shadow session. No production export selection or destination authority. */
public final class HealthMdDailyShadowHost implements AutoCloseable {
    static final String AUTOMATION_SENTENCE_FIXTURE_PACKAGE = "com.healthmd.typescripthost.sentencefixture.test";
    private static final long WAIT_SECONDS = 30;
    private final Context context;
    private final String asset;
    private final Object mutationLock = new Object();
    private final ReentrantLock exchangeLock = new ReentrantLock();
    private final AtomicBoolean disposed = new AtomicBoolean();
    private final AtomicReference<ReactHost> host = new AtomicReference<>();
    private final DailyShadowMemoryStore memory = new DailyShadowMemoryStore();
    private final ThreadPoolExecutor nativeQueue = new ThreadPoolExecutor(1, 1, 0,
            TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(128), runnable -> {
                Thread thread = new Thread(runnable, "healthmd-shadow-capabilities");
                thread.setDaemon(true); return thread;
            }, new ThreadPoolExecutor.AbortPolicy());
    private Pending pending;

    public HealthMdDailyShadowHost(Context context) {
        this(context, "assets://healthmd-daily-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV5FourFormatComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v5-four-format-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV5RichPairComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v5-rich-pair-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV5RichJsonComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v5-rich-json-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV5RichCsvComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v5-rich-csv-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV5CapturedComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v5-captured-shadow.android.js");
    }

    public static HealthMdDailyShadowHost forV7BodyPreviewComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-v7-body-preview.android.js");
    }

    public static HealthMdDailyShadowHost forSharedSetupPreviewComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-shared-setup-preview.android.js");
    }

    public static HealthMdDailyShadowHost forComposerDraftComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-automation-composer-draft.android.js");
    }

    public static HealthMdDailyShadowHost forArchiveEndpointAttentionComparison(Context context) {
        if (!"com.healthmd.android.e2e".equals(context.getPackageName()) &&
                !"com.healthmd.migration.archiveendpointattention.test".equals(context.getPackageName())) {
            throw new IllegalArgumentException("fixture_host_required");
        }
        return new HealthMdDailyShadowHost(context, "assets://healthmd-archive-endpoint-attention.android.js");
    }

    public static HealthMdDailyShadowHost forRawSnapshotIntegrityComparison(Context context) {
        if (!"com.healthmd.android.e2e".equals(context.getPackageName())) {
            throw new IllegalArgumentException("fixture_host_required");
        }
        return new HealthMdDailyShadowHost(context, "assets://healthmd-android-raw-integrity.android.js");
    }

    static HealthMdDailyShadowHost forAutomationSentenceFixture(Context context) {
        if (!AUTOMATION_SENTENCE_FIXTURE_PACKAGE.equals(context.getPackageName())) {
            throw new IllegalArgumentException("fixture_host_required");
        }
        return new HealthMdDailyShadowHost(context, "assets://healthmd-automation-sentence.android.js");
    }

    public static HealthMdDailyShadowHost forProfileOverlapComparison(Context context) {
        return new HealthMdDailyShadowHost(context, "assets://healthmd-profile-overlap.android.js");
    }

    private HealthMdDailyShadowHost(Context context, String asset) {
        this.context = context.getApplicationContext();
        this.asset = asset;
    }

    public String execute(String controlJSON, String chunkBase64) throws HostException {
        if (Looper.myLooper() == Looper.getMainLooper()) throw new HostException("host_worker_required");
        try {
            DailyShadowBridgeCodec.validateControl(controlJSON);
            DailyShadowBridgeCodec.decodeChunk(chunkBase64);
        }
        catch (DailyShadowBridgeCodec.Failure error) { throw new HostException(error.code); }
        if (!exchangeLock.tryLock()) throw new HostException("host_busy");
        Pending operation = new Pending(UUID.randomUUID().toString());
        try {
            synchronized (mutationLock) { ensureOpen(); pending = operation; }
            ReactHost instance = getOrCreateHost();
            TaskInterface<Void> startup = RuntimeStartGate.submit(mutationLock, disposed::get, instance::start);
            StartupTaskAwaiter.Result started = StartupTaskAwaiter.await(startup, disposed::get,
                    WAIT_SECONDS, TimeUnit.SECONDS);
            if (started == StartupTaskAwaiter.Result.DISPOSED) throw new HostException("host_disposed");
            if (started != StartupTaskAwaiter.Result.READY || instance.getCurrentReactContext() == null) {
                throw new HostException("host_unavailable");
            }
            synchronized (mutationLock) {
                ensureOpen();
                DailyShadowCallable callable = instance.getCurrentReactContext().getJSModule(DailyShadowCallable.class);
                if (callable == null) throw new HostException("host_unavailable");
                callable.execute(operation.token, controlJSON, chunkBase64);
                if (operation.cancelRequested) callable.cancel(operation.token);
            }
            return operation.result.get(WAIT_SECONDS, TimeUnit.SECONDS);
        } catch (InterruptedException error) {
            close(); Thread.currentThread().interrupt(); throw new HostException("host_cancelled");
        } catch (ExecutionException error) {
            close();
            if (error.getCause() instanceof HostException) throw (HostException) error.getCause();
            throw new HostException("host_unavailable");
        } catch (RuntimeStartGate.Closed error) { close(); throw new HostException("host_disposed");
        } catch (HostException error) { close(); throw error;
        } catch (Exception | LinkageError error) { close(); throw new HostException("host_unavailable");
        } finally {
            synchronized (mutationLock) { if (pending == operation) pending = null; }
            exchangeLock.unlock();
        }
    }

    /** Local interruption only, and only while an exchange is active. No durable cancellation ack. */
    public void cancel() {
        synchronized (mutationLock) {
            ReactHost instance = host.get();
            if (disposed.get() || pending == null) return;
            pending.cancelRequested = true;
            if (instance == null || instance.getCurrentReactContext() == null) return;
            try { instance.getCurrentReactContext().getJSModule(DailyShadowCallable.class).cancel(pending.token); }
            catch (Exception | LinkageError ignored) { close(); }
        }
    }

    private ReactHost getOrCreateHost() throws Exception {
        ReactHost existing = host.get(); if (existing != null) return existing;
        HealthMdRegistryHost.initializeRuntime(context);
        DailyPackage allowed = new DailyPackage();
        DefaultReactHostDelegate delegate = new DefaultReactHostDelegate("healthmd-daily-shadow",
                JSBundleLoader.createAssetLoader(context, asset, true),
                Collections.singletonList(allowed), new HermesInstance(), null,
                error -> { retire("host_unavailable"); return Unit.INSTANCE; }, new DailyDelegateBuilder(allowed));
        ComponentFactory components = new ComponentFactory();
        DefaultComponentsRegistry.register(components);
        ReactHost created = new ReactHostImpl(context, delegate, components, false, false);
        synchronized (mutationLock) {
            if (disposed.get()) {
                created.destroy("daily shadow disposed", null); throw new HostException("host_disposed");
            }
            host.set(created);
        }
        return created;
    }

    private void ensureOpen() throws HostException { if (disposed.get()) throw new HostException("host_disposed"); }

    @Override public void close() { retire("host_disposed"); }

    private void retire(String code) {
        ReactHost existing;
        synchronized (mutationLock) {
            if (!disposed.compareAndSet(false, true)) return;
            Pending operation = pending; pending = null;
            memory.close();
            if (operation != null) operation.result.completeExceptionally(new HostException(code));
            existing = host.getAndSet(null);
            // Drain queued callbacks: each rechecks disposed/token and rejects without touching memory.
            nativeQueue.shutdown();
        }
        if (existing != null) {
            try { existing.destroy("daily shadow disposed", null); }
            catch (Exception | LinkageError ignored) { /* Retired permanently; no payload logging. */ }
        }
    }

    public interface DailyShadowCallable extends JavaScriptModule {
        void execute(String token, String controlJSON, String chunkBase64);
        void cancel(String token);
    }
    public static final class HostException extends Exception {
        private static final long serialVersionUID = 1L;
        public final String code;
        private HostException(String code) { super(code); this.code = code; }
    }
    private static final class Pending {
        final String token;
        final CompletableFuture<String> result = new CompletableFuture<>();
        boolean cancelRequested;
        Pending(String token) { this.token = token; }
    }
    private static final class DailyDelegateBuilder extends ReactPackageTurboModuleManagerDelegate.Builder {
        private final ReactPackage allowed;
        DailyDelegateBuilder(ReactPackage allowed) { this.allowed = allowed; }
        @Override protected ReactPackageTurboModuleManagerDelegate build(
                ReactApplicationContext context, List<? extends ReactPackage> packages) {
            return new DefaultTurboModuleManagerDelegate.Builder()
                    .setPackages(HealthMdRegistryHost.restrictedPackages(packages, allowed))
                    .setReactApplicationContext(context).build();
        }
    }
    private final class DailyPackage extends BaseReactPackage {
        @Override public NativeModule getModule(String name, ReactApplicationContext context) {
            return "HealthMdDailyShadow".equals(name) ? new DailyModule(context) : null;
        }
        @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
            return () -> Collections.singletonMap("HealthMdDailyShadow", new ReactModuleInfo(
                    "HealthMdDailyShadow", DailyModule.class.getName(), false, false, false, false));
        }
    }
    public final class DailyModule extends ReactContextBaseJavaModule {
        DailyModule(ReactApplicationContext context) { super(context); }
        @Override public String getName() { return "HealthMdDailyShadow"; }
        @ReactMethod public void invoke(String token, String operation, String argumentsJSON,
                String chunkBase64, Promise promise) {
            // Bound queue captures before enqueue; strict grammar is checked under the mutation lock.
            if (!DailyShadowBridgeCodec.boundedText(token, 36)
                    || !DailyShadowBridgeCodec.boundedText(operation, 32)
                    || !DailyShadowBridgeCodec.boundedText(argumentsJSON, 1024)
                    || chunkBase64 == null || chunkBase64.length() > 87384) {
                promise.reject("host_sequence_invalid", "host_sequence_invalid"); return;
            }
            try {
                nativeQueue.execute(() -> {
                    synchronized (mutationLock) {
                        if (disposed.get() || pending == null || !pending.token.equals(token)) {
                            promise.reject("host_sequence_invalid", "host_sequence_invalid"); return;
                        }
                        try { promise.resolve(DailyShadowBridgeCodec.dispatch(memory, operation, argumentsJSON, chunkBase64)); }
                        catch (DailyShadowBridgeCodec.Failure error) { promise.reject(error.code, error.code); }
                        catch (DailyShadowMemoryStore.StoreException error) { promise.reject(error.code, error.code); }
                        catch (Exception | LinkageError error) {
                            promise.reject("host_unavailable", "host_unavailable"); retire("host_unavailable");
                        }
                    }
                });
            } catch (RejectedExecutionException error) { promise.reject("host_busy", "host_busy"); }
        }
        @ReactMethod public void complete(String token, String responseJSON) {
            boolean retire = false;
            synchronized (mutationLock) {
                if (disposed.get() || pending == null || !pending.token.equals(token)) return;
                Pending operation = pending;
                if (!DailyShadowBridgeCodec.boundedText(responseJSON, 98304)) {
                    pending = null; operation.result.completeExceptionally(new HostException("host_output_invalid")); retire = true;
                } else {
                    try {
                        String fatalCode = DailyShadowResponseValidator.validate(responseJSON);
                        retire = fatalCode != null;
                        pending = null;
                        if (retire) operation.result.completeExceptionally(new HostException(fatalCode));
                        else operation.result.complete(responseJSON);
                    } catch (Exception error) {
                        pending = null; operation.result.completeExceptionally(new HostException("host_output_invalid")); retire = true;
                    }
                }
            }
            if (retire) close();
        }
    }
}
