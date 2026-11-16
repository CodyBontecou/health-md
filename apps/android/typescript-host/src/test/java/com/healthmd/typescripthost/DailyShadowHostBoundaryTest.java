package com.healthmd.typescripthost;

import static org.junit.Assert.*;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactMethod;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

/** ABI inventory only; actual callback ownership and RN execution require runtime tests. */
public final class DailyShadowHostBoundaryTest {
    @Test public void incumbentOwnsOneSynchronizedBootstrapForBothHosts() throws Exception {
        Method initializer = HealthMdRegistryHost.class.getDeclaredMethod("initializeRuntime", android.content.Context.class);
        assertTrue(Modifier.isStatic(initializer.getModifiers()));
        assertTrue(Modifier.isSynchronized(initializer.getModifiers()));
        assertFalse(Modifier.isPrivate(initializer.getModifiers()));
        for (Method method : HealthMdDailyShadowHost.class.getDeclaredMethods())
            assertNotEquals("initializeRuntime", method.getName());
        for (java.lang.reflect.Field field : HealthMdDailyShadowHost.class.getDeclaredFields())
            assertNotEquals("initialized", field.getName());
    }
    @Test public void exactNarrowNativeMethodInventory() throws Exception {
        Class<?> module = HealthMdDailyShadowHost.DailyModule.class;
        Set<String> exported = new HashSet<>();
        for (Method method : module.getDeclaredMethods()) {
            if (method.isAnnotationPresent(ReactMethod.class)) exported.add(method.getName());
        }
        assertEquals(Set.of("invoke", "complete"), exported);
        assertEquals(void.class, module.getDeclaredMethod("invoke", String.class, String.class,
                String.class, String.class, Promise.class).getReturnType());
        assertEquals(void.class, module.getDeclaredMethod("complete", String.class, String.class).getReturnType());
        Set<String> callable = new HashSet<>();
        for (Method method : HealthMdDailyShadowHost.DailyShadowCallable.class.getDeclaredMethods()) callable.add(method.getName());
        assertEquals(Set.of("execute", "cancel"), callable);
        assertEquals(void.class, HealthMdDailyShadowHost.DailyShadowCallable.class
                .getDeclaredMethod("execute", String.class, String.class, String.class).getReturnType());
    }
}
