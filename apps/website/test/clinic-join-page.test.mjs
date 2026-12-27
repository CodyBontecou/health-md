import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../c/join.js", import.meta.url), "utf8");
const CODE = "e2eFictionalInvitationCode00000000000000000";

// Runs c/join.js against a minimal stand-in for the page's DOM.
function run(hash, userAgent) {
  const el = () => ({ hidden: true, href: "#", textContent: "", getAttribute: () => "" });
  const nodes = { title: el(), ready: el(), broken: el(), open: el() };
  const document = { documentElement: {}, title: "", querySelectorAll: () => [], getElementById: (id) => nodes[id] };
  vm.runInNewContext(source, { document, location: { hash }, navigator: { language: "en", userAgent } });
  return nodes;
}

test("join page opens the app through an intent pinned to the Health.md package on Android", () => {
  const nodes = run(`#${CODE}`, "Mozilla/5.0 (Linux; Android 15; Pixel 7) Chrome/131");
  assert.equal(nodes.ready.hidden, false);
  assert.equal(nodes.open.href, `intent://clinic/join?code=${CODE}#Intent;scheme=healthmd;package=com.healthmd.android;end`);
});

test("join page uses the custom scheme on iPhone", () => {
  const nodes = run(`#${CODE}`, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1");
  assert.equal(nodes.open.href, `healthmd://clinic/join?code=${CODE}`);
});

test("join page shows the broken-link message for a malformed or cut-off code", () => {
  for (const hash of ["#%E0%A4%A", "#cut-off", "#", `#${CODE}%22onmouseover`]) {
    const nodes = run(hash, "Mozilla/5.0 (Linux; Android 15)");
    assert.equal(nodes.broken.hidden, false, hash);
    assert.equal(nodes.ready.hidden, true, hash);
    assert.equal(nodes.open.href, "#", hash);
  }
});

test("the join page's Android package is the one assetlinks.json verifies", async () => {
  const links = JSON.parse(await readFile(new URL("../.well-known/assetlinks.json", import.meta.url), "utf8"));
  assert.match(source, new RegExp(`package=${links[0].target.package_name.replaceAll(".", "\\.")};`));
});
