package com.healthmd.typescripthost;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import androidx.annotation.UiThread;
import com.facebook.react.BaseReactPackage;
import com.facebook.react.ReactHost;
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
import com.facebook.react.interfaces.fabric.ReactSurface;
import com.facebook.react.module.model.ReactModuleInfo;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.react.runtime.ReactHostImpl;
import com.facebook.react.runtime.hermes.HermesInstance;
import com.facebook.react.shell.MainReactPackage;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import kotlin.Unit;

/** Lifetime of one synthetic mounted sentence. Native navigation and persistence own all actions. */
@UiThread
public final class HealthMdAutomationSentenceSurface implements AutoCloseable {
    private static final String MODULE = "HealthMdAutomationSentenceSurface";
    private static final String ASSET = "assets://healthmd-automation-sentence-surface.android.js";
    private final Activity activity;
    private final Consumer<Boolean> onRendered;
    private final Consumer<String> onChoice;
    private final ReactHost host;
    private final ReactSurface surface;
    private String frame;
    private long revision = 1;
    private boolean ready;
    private boolean closed;
    private boolean failed;

    public HealthMdAutomationSentenceSurface(Activity activity, String frame, Consumer<Boolean> onRendered,
                                            Consumer<String> onChoice) throws Exception {
        if (!"com.healthmd.android.e2e".equals(activity.getPackageName())) {
            throw new IllegalStateException("synthetic_surface_required");
        }
        this.activity = activity;
        this.frame = frame;
        this.onRendered = onRendered;
        this.onChoice = onChoice;
        HealthMdRegistryHost.initializeRuntime(activity.getApplicationContext());
        System.loadLibrary("healthmd_sentence_fixture");
        DefaultReactHostDelegate delegate = new DefaultReactHostDelegate(
                "healthmd-automation-sentence-surface",
                JSBundleLoader.createAssetLoader(activity.getApplicationContext(), ASSET, true),
                List.of(new MainReactPackage(), new SurfacePackage()), new HermesInstance(), null,
                error -> {
                    activity.runOnUiThread(this::fail);
                    return Unit.INSTANCE;
                }, new DefaultTurboModuleManagerDelegate.Builder());
        ComponentFactory components = new ComponentFactory();
        DefaultComponentsRegistry.register(components);
        host = new ReactHostImpl(activity.getApplicationContext(), delegate, components, false, false);
        Bundle props = new Bundle();
        props.putString("revision", revision());
        props.putString("frame", frame);
        try {
            surface = host.createSurface(activity, MODULE, props);
            host.addReactInstanceEventListener(context -> activity.runOnUiThread(this::sendLatest));
            surface.start();
        } catch (Exception | LinkageError error) {
            host.destroy("synthetic sentence startup failed", null);
            throw error;
        }
    }

    public View getView() { return surface.getView(); }

    public void resume() { if (!closed) host.onHostResume(activity); }

    public void pause() { if (!closed) host.onHostPause(activity); }

    public void update(String frame) {
        if (closed || failed || this.frame.equals(frame)) return;
        this.frame = frame;
        revision++;
        ready = false;
        onRendered.accept(false);
        sendLatest();
    }

    private String revision() { return Long.toString(revision); }

    private void sendLatest() {
        if (closed || failed || revision == 1 || host.getCurrentReactContext() == null) return;
        try {
            host.getCurrentReactContext().getJSModule(AutomationSentenceSurfaceCallable.class).update(revision(), frame);
        } catch (Exception | LinkageError error) {
            fail();
        }
    }

    private void fail() {
        if (closed) return;
        failed = true;
        ready = false;
        onRendered.accept(false);
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        surface.stop();
        host.onHostDestroy(activity);
        host.destroy("synthetic sentence closed", null);
    }

    public interface AutomationSentenceSurfaceCallable extends JavaScriptModule {
        void update(String revision, String frame);
    }

    private final class SurfacePackage extends BaseReactPackage {
        @Override public NativeModule getModule(String name, ReactApplicationContext context) {
            return MODULE.equals(name) ? new SurfaceModule(context) : null;
        }

        @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
            return () -> Map.of(MODULE, new ReactModuleInfo(
                    MODULE, SurfaceModule.class.getName(), false, false, false, false));
        }
    }

    public final class SurfaceModule extends ReactContextBaseJavaModule {
        SurfaceModule(ReactApplicationContext context) { super(context); }
        @Override public String getName() { return MODULE; }

        @ReactMethod public void rendered(String responseRevision, boolean accepted) {
            activity.runOnUiThread(() -> {
                if (closed || failed || !revision().equals(responseRevision)) return;
                ready = accepted;
                onRendered.accept(accepted);
            });
        }

        @ReactMethod public void choose(String responseRevision, String token) {
            activity.runOnUiThread(() -> {
                if (!closed && !failed && ready && revision().equals(responseRevision)) onChoice.accept(token);
            });
        }
    }
}
