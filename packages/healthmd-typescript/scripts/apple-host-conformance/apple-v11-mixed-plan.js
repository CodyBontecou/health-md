(() => {
  const {planAppleV11Mixed} = modules["operations/internal/apple-v11-mixed-plan.js"];
  const {encodeUtf8} = modules["encoding/utf8.js"];
  const {encodeBase64UrlNoPad} = modules["encoding/base64-url.js"];

  async function execute(daily, range, nativeHash, isCancelled) {
    if (typeof daily !== "string" || daily.length > 2 * 1024 * 1024 ||
        typeof range !== "string" || range.length > 256 * 1024) {
      throw Error("invalid_mixed_plan");
    }
    const dailyBytes = encodeUtf8(daily);
    const rangeBytes = encodeUtf8(range);
    if (!dailyBytes || !rangeBytes) throw Error("invalid_mixed_plan");
    const {plan, artifactBytes} = await planAppleV11Mixed(dailyBytes, rangeBytes, async chunks => {
      let hex = "";
      for (const bytes of chunks) {
        for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
      }
      return nativeHash(hex);
    }, {isCancelled});
    return JSON.stringify({
      ...plan,
      items: plan.items.map((item, index) => {
        const bytes = artifactBytes[index];
        const content_base64 = encodeBase64UrlNoPad(bytes).replaceAll("-", "+").replaceAll("_", "/")
          + "=".repeat((3 - bytes.length % 3) % 3);
        return {...item, content_base64};
      }),
    });
  }

  return Object.freeze({execute});
})();
