import assert from "node:assert/strict";
import test from "node:test";
import worker, { redirectTarget } from "../src/worker.js";

test("keeps path and query on the apex host", () => {
  assert.equal(redirectTarget("https://www.healthmd.app/docs/guides/?a=1"), "https://healthmd.app/docs/guides/?a=1");
  assert.equal(redirectTarget("http://www.healthmd.app/"), "https://healthmd.app/");
});

test("answers with a permanent redirect", async () => {
  const res = await worker.fetch(new Request("https://www.healthmd.app/blog/x/"));
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "https://healthmd.app/blog/x/");
});
