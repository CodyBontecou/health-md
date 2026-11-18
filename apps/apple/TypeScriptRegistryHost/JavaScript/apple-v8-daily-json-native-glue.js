// Diagnostic asset only. Promise callbacks belong to this fixed operation.
globalThis.RN$registerCallableModule("AppleV8DailyJsonCallable", function () {
  return {
    execute: function (token, requestJSON) {
      globalThis.HealthMdAppleV8DailyJsonHost.execute(requestJSON).then(
        response => globalThis.__healthmdAppleV8DailyJsonComplete(token, response),
        () => globalThis.__healthmdAppleV8DailyJsonComplete(token, null)
      );
    },
  };
});
