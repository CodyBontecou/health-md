const CANONICAL_HOST = "healthmd.app";

export function redirectTarget(requestUrl) {
  const url = new URL(requestUrl);
  url.protocol = "https:";
  url.hostname = CANONICAL_HOST;
  url.port = "";
  return url.toString();
}

export default {
  fetch(request) {
    return new Response(null, {
      status: 301,
      headers: {
        Location: redirectTarget(request.url),
        "Cache-Control": "public, max-age=86400",
      },
    });
  },
};
