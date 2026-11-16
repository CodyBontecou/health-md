// Deny RN's automatically installed Android log sink before registering any callable operation.
// If the expected mutable binding cannot be sealed, initialization fails closed.
Object.defineProperty(globalThis, "nativeLoggingHook", {
  value: function () { throw new Error("host_capability_unavailable"); },
  writable: false, configurable: false, enumerable: false,
});
// Validate before JNI makes a native String copy. null is the result callback's
// existing fixed failure signal; it cannot be mistaken for a successful result.
function boundedRegistryResponse(value) {
  if (typeof value !== "string" || value.length > 2 * 1024 * 1024) return false;
  var bytes = 0;
  for (var i = 0; i < value.length; i++) {
    var unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      var next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      bytes += 4;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
    else bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3;
    if (bytes > 2 * 1024 * 1024) return false;
  }
  return true;
}
// The pure bundle is shared with desktop/Apple. Only this adapter knows React Native.
// No generic filesystem, networking, health SDK or credential bridge is exposed.
globalThis.RN$registerCallableModule("RegistryCallable", function () {
  return {
    execute: function (token, requestJSON) {
      var result = globalThis.HealthMdRegistryHost.execute(requestJSON);
      globalThis.nativeModuleProxy.HealthMdRegistryResult.complete(token, boundedRegistryResponse(result) ? result : null);
    },
  };
});
