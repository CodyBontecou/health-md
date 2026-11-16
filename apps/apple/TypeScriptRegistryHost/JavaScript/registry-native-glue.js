// Concatenate after the unchanged portable registry-host.js artifact at build time.
// Only this fixed result callback crosses into native code. No SDK or I/O capability exists.
globalThis.RN$registerCallableModule("RegistryCallable", function () {
  return {
    execute: function (token, requestJSON) {
      globalThis.__healthmdRegistryComplete(token, globalThis.HealthMdRegistryHost.execute(requestJSON));
    },
  };
});
