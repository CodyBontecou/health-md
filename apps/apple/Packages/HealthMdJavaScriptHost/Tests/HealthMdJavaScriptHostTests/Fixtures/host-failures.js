// Synthetic host failures; no product output is characterized by this fixture.
var HealthMdRegistryHost = {
  execute: function (request) {
    switch (request) {
      case "throw": throw new Error("must never cross the native boundary");
      case "nonstring": return { privateValue: "must never cross the native boundary" };
      case "oversize": return "x".repeat(2097153);
      case "unicode-oversize": return "\u20ac".repeat(1048576);
      case "native-authority": return JSON.stringify([typeof require, typeof fetch, typeof process]);
      default: return request;
    }
  }
};
