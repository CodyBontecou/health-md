// The pure bundle is shared with desktop/Apple. Only this adapter knows React Native.
// No generic filesystem, networking, health SDK or credential bridge is exposed.
globalThis.RN$registerCallableModule("RegistryCallable", function () {
  return {
    execute: function (token, requestJSON) {
      var result = globalThis.HealthMdRegistryHost.execute(requestJSON);
      globalThis.nativeModuleProxy.HealthMdRegistryResult.complete(token, result);
    },
  };
});
