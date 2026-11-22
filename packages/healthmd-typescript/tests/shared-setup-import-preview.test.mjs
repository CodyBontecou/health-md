import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { planSharedSetupImport } from "@healthmd/typescript-preview/operations/shared-setup-profile-registry";

const directory = new URL("../../contracts/shared-setup/v2/fixtures/", import.meta.url);
const apple = await readFile(new URL("apple-shared-setup-v2.json", directory));
const android = await readFile(new URL("android-shared-setup-v2.json", directory));
const yieldToHost = async () => {};
const plan = (document, target) => planSharedSetupImport(Buffer.from(JSON.stringify(document)), target, yieldToHost);

async function preview(document, target) {
  const result = await plan(document, target);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.preview;
}
const status = (profile, kind) => profile.findings.find(item => item.kind === kind)?.status;

function assertFrozen(value) {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  for (const child of Object.values(value)) assertFrozen(child);
}

test("projects both canonical native documents exactly and binds each review to its immutable source row", async () => {
  for (const [bytes, target] of [[apple, "apple"], [android, "android"]]) {
    const mutableInput = Buffer.from(bytes);
    const result = await planSharedSetupImport(mutableInput, target, yieldToHost);
    assert.equal(result.ok, true);
    mutableInput.fill(0);
    const document = JSON.parse(bytes);
    const { preview: review } = result;
    assert.deepEqual(review.document, document);
    assert.equal(review.activeBundleId, document.active_profile);
    assert.deepEqual(review.defaultSelectedBundleIds, document.profiles.map(profile => profile.bundle_id));
    assert.deepEqual(review.findings, [{ kind: "registry", status: "requires_action" }]);
    for (const [index, profile] of review.profiles.entries()) {
      assert.strictEqual(profile.source, review.document.profiles[index]);
    }
    assertFrozen(result);
  }
});

test("drops unknown data at every projected object and preserves reviewed dynamic keys", async () => {
  const expected = JSON.parse(android);
  expected.profiles[0].presentation.frontmatter.custom_values = JSON.parse('{"__proto__":"literal","annotation":"synthetic"}');
  const document = structuredClone(expected);
  document.extra_hint = "synthetic";
  document.created_by.extra_hint = "synthetic";
  document.metric_aliases[0].extra_hint = "synthetic";
  const source = document.profiles[0];
  source.extra_hint = { nested: "synthetic" };
  source.export.extra_hint = "synthetic";
  source.schedule.cadence.extra_hint = "synthetic";
  source.destination.api_endpoint.extra_hint = "synthetic";
  source.presentation.frontmatter.fields[0].extra_hint = "synthetic";
  source.individual_entries.metrics.heart_rate_avg.extra_hint = "synthetic";
  source.platform_extensions.android.export.raw_snapshot.extra_hint = "synthetic";
  const review = await preview(document, "apple");
  assert.deepEqual(review.document, expected);
  const custom = review.profiles[0].source.presentation.frontmatter.custom_values;
  assert.equal(Object.getPrototypeOf(custom), Object.prototype);
  assert.ok(Object.hasOwn(custom, "__proto__"));
  assert.equal(custom.__proto__, "literal");
});

test("screening precedes projection even when unknown fields would be dropped", async () => {
  const document = JSON.parse(android);
  document.extra_hint = { authorization: "synthetic" };
  assert.deepEqual(await plan(document, "apple"), { ok: false, reason: "prohibited_content" });
  assert.deepEqual(await plan(JSON.parse(android), "other"), { ok: false, reason: "invalid_target" });
});

test("reviews local metric availability without looking up sender aliases or substituting HRV meanings", async () => {
  const document = JSON.parse(android);
  const activeAlias = document.metric_aliases.find(row => row.semantic_id === "active_energy");
  activeAlias.apple_selection_id = "steps";
  activeAlias.android_selection_id = "steps";
  const applePreview = await preview(document, "apple");
  const androidPreview = await preview(document, "android");
  assert.deepEqual(applePreview.profiles[0].enabledMetrics, [
    { semanticId: "active_energy", selectionId: "active_energy" },
    { semanticId: "steps", selectionId: "steps" },
  ]);
  assert.deepEqual(androidPreview.profiles[0].enabledMetrics, [
    { semanticId: "active_energy", selectionId: "active_calories" },
    { semanticId: "steps", selectionId: "steps" },
  ]);
  assert.deepEqual(androidPreview.profiles[0].individualMetrics, [
    { semanticId: "heart_rate_avg", selectionId: "avg_hr" },
  ]);
  assert.equal(androidPreview.profiles[0].source.individual_entries.metrics.heart_rate_avg.enabled, false);
  assert.deepEqual(applePreview.profiles[1].enabledMetrics, []);
  assert.deepEqual(applePreview.profiles[1].unavailableSemanticIds, ["android.hrv_rmssd"]);
  assert.equal(status(applePreview.profiles[1], "metrics"), "requires_action");
  assert.equal(status(applePreview.profiles[0], "android_extension"), "unsupported");
  assert.equal(status(androidPreview.profiles[0], "android_extension"), "applied");
});

test("keeps unsupported destination, schedule and custom template meaning attached to source", async () => {
  const document = JSON.parse(apple);
  const source = document.profiles[1];
  source.schedule.lookback_days = 31;
  source.presentation.markdown.custom_text = "{{#planned_workouts}}\r\n{{planned_workout_list}}\r\n{{/planned_workouts}}";
  source.presentation.markdown.origin_dialect = "android";
  const androidReview = await preview(document, "android");
  const appleReview = await preview(document, "apple");
  assert.equal(androidReview.profiles[1].destinationKindIsSupported, false);
  assert.equal(status(androidReview.profiles[1], "destination"), "unsupported");
  assert.equal(status(appleReview.profiles[1], "destination"), "requires_action");
  assert.equal(appleReview.profiles[1].scheduleCanApplyExactly, false);
  assert.equal(status(appleReview.profiles[1], "schedule"), "requires_action");
  assert.equal(androidReview.profiles[1].customTemplateCanApplyExactly, true);
  assert.equal(appleReview.profiles[1].customTemplateCanApplyExactly, false);
  assert.equal(status(appleReview.profiles[1], "custom_template"), "requires_action");
  assert.deepEqual(appleReview.profiles[1].source, source);

  source.presentation.markdown.custom_text = "{{#activity}}{{#sleep}}{{/sleep}}{{/activity}}";
  source.presentation.markdown.origin_dialect = "apple";
  assert.equal((await preview(document, "apple")).profiles[1].customTemplateCanApplyExactly, false);
});

test("keeps canonically different names and rejects full case-fold collisions", async () => {
  const document = JSON.parse(android);
  document.profiles[0].name = "Café";
  document.profiles[1].name = "CAFE\u0301";
  const review = await preview(document, "android");
  assert.deepEqual(review.profiles.map(row => row.source.name), ["Café", "CAFE\u0301"]);
  document.profiles[0].name = "Straße";
  document.profiles[1].name = "STRASSE";
  assert.deepEqual(await plan(document, "android"), { ok: false, reason: "invalid_profiles" });
});
