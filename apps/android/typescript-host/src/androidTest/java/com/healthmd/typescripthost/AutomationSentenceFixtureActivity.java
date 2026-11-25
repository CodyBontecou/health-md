package com.healthmd.typescripthost;

import android.app.Activity;
import android.os.Bundle;
import com.facebook.react.ReactHost;
import com.facebook.react.bridge.JSBundleLoader;
import com.facebook.react.defaults.DefaultComponentsRegistry;
import com.facebook.react.defaults.DefaultReactHostDelegate;
import com.facebook.react.defaults.DefaultTurboModuleManagerDelegate;
import com.facebook.react.fabric.ComponentFactory;
import com.facebook.react.interfaces.fabric.ReactSurface;
import com.facebook.react.runtime.ReactHostImpl;
import com.facebook.react.runtime.hermes.HermesInstance;
import com.facebook.react.shell.MainReactPackage;
import java.util.Collections;
import kotlin.Unit;

/** Mounts the offline test bundle only in its private, self-instrumented APK. */
public final class AutomationSentenceFixtureActivity extends Activity {
    static final String PACKAGE = "com.healthmd.typescripthost.sentenceuifixture.test";
    private ReactHost reactHost;
    private ReactSurface surface;
    private volatile Throwable failure;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (!PACKAGE.equals(getPackageName())) {
            finish();
            return;
        }
        try {
            HealthMdRegistryHost.initializeRuntime(getApplicationContext());
            System.loadLibrary("healthmd_sentence_fixture");
            String asset = "assets://healthmd-automation-sentence-ui.android.js";
            DefaultReactHostDelegate delegate = new DefaultReactHostDelegate("automation-sentence-fixture",
                    JSBundleLoader.createAssetLoader(getApplicationContext(), asset, true),
                    Collections.singletonList(new MainReactPackage()), new HermesInstance(), null,
                    error -> { failure = error; return Unit.INSTANCE; }, new DefaultTurboModuleManagerDelegate.Builder());
            ComponentFactory components = new ComponentFactory();
            DefaultComponentsRegistry.register(components);
            reactHost = new ReactHostImpl(getApplicationContext(), delegate, components, false, false);
            surface = reactHost.createSurface(this, "HealthMdAutomationSentenceFixture", null);
            setContentView(surface.getView());
            surface.start();
        } catch (Exception | LinkageError error) {
            failure = error;
        }
    }

    Throwable rendererFailure() { return failure; }

    @Override protected void onResume() {
        super.onResume();
        if (reactHost != null) reactHost.onHostResume(this);
    }

    @Override protected void onPause() {
        if (reactHost != null) reactHost.onHostPause(this);
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (surface != null) surface.stop();
        if (reactHost != null) {
            reactHost.onHostDestroy(this);
            reactHost.destroy("synthetic surface closed", null);
        }
        super.onDestroy();
    }
}
