package com.healthmd.typescripthost;

import com.facebook.react.BaseReactPackage;
import com.facebook.react.ReactPackage;
import com.facebook.react.bridge.NativeModule;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.devsupport.interfaces.DevSupportManager;
import com.facebook.react.module.model.ReactModuleInfoProvider;
import com.facebook.react.runtime.CoreReactPackage;
import java.lang.reflect.Proxy;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** Standalone JVM boundary check; no engine, Android context, device or native store is created. */
public final class HealthMdRegistryHostBoundaryCheck {
    public static void main(String[] args) throws Exception {
        for (String valid : new String[] {"", "ascii", "é", "😀", "a😀b"}) {
            check(HealthMdRegistryHost.hasWellFormedUTF16(valid), "valid Unicode rejected");
        }
        for (String invalid : new String[] {"\ud800", "\udc00", "a\ud800b", "\ud800\ud800", "\udc00\ud800"}) {
            check(!HealthMdRegistryHost.hasWellFormedUTF16(invalid), "invalid Unicode admitted");
        }
        DevSupportManager noDevSupport = (DevSupportManager) Proxy.newProxyInstance(
                DevSupportManager.class.getClassLoader(), new Class<?>[] {DevSupportManager.class},
                (proxy, method, arguments) -> { throw new AssertionError("unexpected dev capability call"); });
        ReactPackage core = new CoreReactPackage(noDevSupport, () -> {
            throw new AssertionError("unexpected hardware capability call");
        });
        ReactPackage allowed = new NoCapabilitiesPackage();
        List<ReactPackage> filtered = HealthMdRegistryHost.restrictedPackages(Arrays.asList(core, allowed), allowed);
        check(filtered.equals(Collections.singletonList(allowed)), "Core package remained admitted");
        try { filtered.add(core); throw new AssertionError("admitted package list is mutable"); }
        catch (UnsupportedOperationException expected) { }
        reject(Collections.emptyList(), allowed);
        reject(Collections.singletonList(allowed), allowed);
        reject(Arrays.asList(core, allowed, new NoCapabilitiesPackage()), allowed);
        reject(Arrays.asList(core, core), allowed);
        reject(Arrays.asList(allowed, allowed), allowed);
        reject(Arrays.asList(core, new NoCapabilitiesPackage()), allowed);
        reject(Arrays.asList(core, allowed), null);
        reject(Arrays.asList(null, allowed), allowed);
        int methods = 0;
        for (var method : HealthMdRegistryHost.ResultModule.class.getDeclaredMethods()) {
            if (method.getAnnotation(ReactMethod.class) != null) {
                check(method.getName().equals("complete"), "unexpected exposed native method");
                methods++;
            }
        }
        check(methods == 1, "result callback method inventory changed");
        System.out.println("Host boundary checks passed: strict Unicode, exact package filter, fixed native callback");
    }

    private static void reject(List<ReactPackage> packages, ReactPackage allowed) {
        try {
            HealthMdRegistryHost.restrictedPackages(packages, allowed);
            throw new AssertionError("unexpected native package admitted");
        } catch (IllegalStateException expected) {
            check(expected.getMessage().equals("host_unavailable"), "nonstatic package failure");
        }
    }
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
    private static final class NoCapabilitiesPackage extends BaseReactPackage {
        @Override public NativeModule getModule(String name, ReactApplicationContext context) {
            throw new AssertionError("unexpected native module construction");
        }
        @Override public ReactModuleInfoProvider getReactModuleInfoProvider() {
            throw new AssertionError("unexpected native module inventory access");
        }
    }
}
