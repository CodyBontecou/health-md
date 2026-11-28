globalThis.RN$registerCallableModule("AppleV11SleepSemanticsCallable", function () {
  const session = globalThis.HealthMdAppleV11SleepRangeSessionCallableHost;
  const complete = globalThis.__healthmdAppleV11SleepSemanticsComplete;
  let busy = false;

  async function execute(token, request) {
    if (busy || typeof request !== "string" || request.length > 131072 + "batch\n".length) {
      complete(token, null);
      return;
    }
    busy = true;
    let response = null;
    try {
      if (request.startsWith("open\n")) {
        response = await session.open(request.slice(5));
      } else if (request.startsWith("batch\n")) {
        response = await session.accept(request.slice(6), () => false);
      }
    } catch {
      session.close();
    } finally {
      busy = false;
    }
    complete(token, response);
  }

  return Object.freeze({execute});
});
