// This callable is built only into the isolated daily simulator XCTest asset.
(() => {
  const {planAppleV11DailyJson, maximumAppleV11DailyJsonBytes} = modules["operations/internal/apple-v11-daily-json-plan.js"];
  const {encodeUtf8} = modules["encoding/utf8.js"];
  const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];
  const maximumOffers = 248;
  const rejection = "apple_v11_daily_comparison_rejected";

  globalThis.RN$registerCallableModule("AppleV11DailyCallable", () => {
    const hash = globalThis.__healthmdAppleV11DailyHash;
    const complete = globalThis.__healthmdAppleV11DailyComplete;

    async function execute(token, request) {
      let offers = 0;
      let driverFailed = false;
      let result = null;
      async function sha256(chunks) {
        try {
          if (++offers > maximumOffers) throw Error(rejection);
          let count = 0;
          let hex = "";
          for (const chunk of chunks) {
            count += chunk.length;
            if (count > maximumAppleV11DailyJsonBytes) throw Error(rejection);
            for (const byte of chunk) hex += byte.toString(16).padStart(2, "0");
          }
          if (count === 0) throw Error(rejection);
          const digest = hash(token, hex);
          if (typeof digest !== "string" || !/^[0-9a-f]{64}$/u.test(digest)) throw Error(rejection);
          return digest;
        } catch {
          driverFailed = true;
          throw Error(rejection);
        }
      }
      try {
        if (typeof request !== "string" || request.length > maximumAppleV11DailyJsonBytes) throw Error(rejection);
        const input = encodeUtf8(request);
        if (!input || input.length > maximumAppleV11DailyJsonBytes) throw Error(rejection);
        const {plan, artifactBytes} = await planAppleV11DailyJson(input, sha256, {isCancelled: () => driverFailed});
        if (offers !== plan.items.length * 2 || artifactBytes.length !== plan.items.length) {
          driverFailed = true;
          throw Error(rejection);
        }
        result = JSON.stringify({
          ...plan,
          items: plan.items.map((item, index) => {
            const bytes = artifactBytes[index];
            const content_base64 = encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/")
              + "=".repeat((3 - bytes.length % 3) % 3);
            return {...item, content_base64};
          }),
        });
      } catch {
        // Null rejects a request. Undefined retires a failed native driver.
      }
      complete(token, driverFailed ? undefined : result);
    }

    return Object.freeze({execute});
  });
})();
