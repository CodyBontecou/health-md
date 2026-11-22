import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { validateSharedSetupProfileRegistry } from "@healthmd/typescript-preview/operations/shared-setup-profile-registry";

const fixtures = new URL("../../contracts/shared-setup/v2/fixtures/", import.meta.url);
const apple = await readFile(new URL("apple-shared-setup-v2.json", fixtures));
const android = await readFile(new URL("android-shared-setup-v2.json", fixtures));
const registryBytes = await readFile(new URL(
  "../../healthmd-core-rust/crates/healthmd-core/registry/metric-registry-v1.json", import.meta.url,
));
const registryDigest = createHash("sha256").update(registryBytes).digest("hex");
const inspect = (bytes) => validateSharedSetupProfileRegistry(bytes, async () => {});
const validate = (document) => inspect(Buffer.from(JSON.stringify(document)));
const error = (reason) => ({ ok: false, reason });

function pinnedFixture(bytes = android) {
  const doc = JSON.parse(bytes);
  doc.metric_registry.registry_sha256 = registryDigest;
  return doc;
}

test("preserves the reviewed native alias distinctions in both historical fixtures", async () => {
  const cases = [
    [apple, { profileCount: 4, unavailableOnApple: [], unavailableOnAndroid: ["hrv"] }],
    [android, { profileCount: 2, unavailableOnApple: ["android.hrv_rmssd"], unavailableOnAndroid: [] }],
  ];
  for (const [bytes, expected] of cases) {
    const foreign = await inspect(bytes);
    assert.deepEqual(foreign, { ok: true, registryMatch: "foreign", unknownSemanticIds: [], ...expected });
    assert.deepEqual(await validate(pinnedFixture(bytes)), { ...foreign, registryMatch: "exact" });
  }
});

test("checks every known metric alias against the exact v1 native registry projections", async () => {
  const registry = JSON.parse(registryBytes);
  const profile = id => new Set(registry.profiles.find(row => row.id === id).ordered_selection_ids);
  const appleIds = profile("apple_health_data_v8");
  const androidIds = profile("android_analytical_v5");
  const aliases = registry.metrics.map(row => ({
    semantic_id: row.semantic_id,
    apple_selection_id: appleIds.has(row.apple.selection_id) ? row.apple.selection_id : null,
    android_selection_id: androidIds.has(row.android.selection_id) ? row.android.selection_id : null,
    equivalence: row.equivalence,
  })).filter(row => row.apple_selection_id !== null || row.android_selection_id !== null)
    .sort((left, right) => left.semantic_id < right.semantic_id ? -1 : 1);

  const doc = pinnedFixture();
  doc.profiles = [doc.profiles[0]];
  doc.active_profile = "profile-001";
  doc.profiles[0].metrics.enabled_ids = aliases.map(row => row.semantic_id);
  doc.profiles[0].individual_entries.metrics = {};
  doc.metric_aliases = aliases;
  assert.equal(aliases.length, 248);
  assert.deepEqual(await validate(doc), {
    ok: true, profileCount: 1, registryMatch: "exact", unknownSemanticIds: [],
    unavailableOnApple: aliases.filter(row => row.apple_selection_id === null).map(row => row.semantic_id),
    unavailableOnAndroid: aliases.filter(row => row.android_selection_id === null).map(row => row.semantic_id),
  });
});

test("a foreign alias cannot grant availability or supply a binding for an unknown meaning", async () => {
  const doc = JSON.parse(android);
  const native = doc.metric_aliases.find(row => row.semantic_id === "android.hrv_rmssd");
  native.apple_selection_id = "forged";
  doc.profiles[0].metrics.enabled_ids.push("future.measure");
  doc.profiles[0].metrics.enabled_ids.sort();
  doc.metric_aliases.push({
    semantic_id: "future.measure", apple_selection_id: "steps", android_selection_id: "steps",
    equivalence: "mapped_alias",
  });
  doc.metric_aliases.sort((left, right) => left.semantic_id < right.semantic_id ? -1 : 1);
  assert.deepEqual(await validate(doc), {
    ok: true, profileCount: 2, registryMatch: "foreign", unknownSemanticIds: ["future.measure"],
    unavailableOnApple: ["android.hrv_rmssd"], unavailableOnAndroid: [],
  });
  doc.metric_registry.registry_sha256 = registryDigest;
  assert.deepEqual(await validate(doc), error("registry_mismatch"));
  native.apple_selection_id = null;
  assert.deepEqual(await validate(doc), error("registry_mismatch"));
});

test("requires a sorted exact union, including explicitly disabled individual-entry rows", async () => {
  const original = JSON.parse(android);
  const id = "heart_rate_avg";
  assert.equal(original.profiles[0].individual_entries.metrics[id].enabled, false);
  assert.ok(original.profiles.every(profile => !profile.metrics.enabled_ids.includes(id)));
  for (const mutate of [
    doc => { doc.metric_aliases = doc.metric_aliases.filter(alias => alias.semantic_id !== id); },
    doc => { doc.metric_aliases.reverse(); },
    doc => { doc.metric_aliases[1] = doc.metric_aliases[0]; },
    doc => { delete doc.metric_aliases[0].apple_selection_id; },
    doc => { doc.metric_aliases[0].android_selection_id = "malformed\n"; },
  ]) {
    const doc = structuredClone(original);
    mutate(doc);
    assert.deepEqual(await validate(doc), error("invalid_aliases"));
  }
  const mismatched = pinnedFixture();
  mismatched.metric_aliases[0].equivalence = "platform_distinct";
  assert.deepEqual(await validate(mismatched), error("registry_mismatch"));
});

test("refuses malformed profile identity and metric projections", async () => {
  for (const mutate of [
    doc => { doc.profiles = []; },
    doc => { doc.profiles.reverse(); },
    doc => { doc.active_profile = "profile-999"; },
    doc => { doc.profiles[0].name = "  padded"; },
    doc => { doc.profiles[0].name = "invalid\nname"; },
    doc => { doc.profiles[0].name = "🌙".repeat(257); },
    doc => { doc.profiles[0].name = "Straße"; doc.profiles[1].name = "STRASSE"; },
    doc => { doc.profiles[0].name = "Café"; doc.profiles[1].name = "CAFE\u0301"; },
    doc => { doc.profiles[0].metrics.enabled_ids = ["steps", "steps"]; },
    doc => { doc.profiles[0].metrics.enabled_ids = ["steps", "active_energy"]; },
    doc => { doc.profiles[0].individual_entries.metrics.heart_rate_avg.enabled = "false"; },
    doc => { delete doc.profiles[0].individual_entries.metrics.heart_rate_avg.custom_folder; },
  ]) {
    const doc = JSON.parse(android);
    mutate(doc);
    assert.deepEqual(await validate(doc), error("invalid_profiles"));
  }
});

test("requires unambiguous typed provenance and preserves envelope rejection", async () => {
  const doc = JSON.parse(android);
  doc.created_by.platform = "other";
  assert.deepEqual(await validate(doc), error("invalid_creator"));
  doc.created_by.platform = "android";
  doc.created_by.app_version = " ";
  assert.deepEqual(await validate(doc), error("invalid_creator"));
  assert.deepEqual(await inspect(Buffer.from(android.toString().replace('"registry_version":1', '"registry_version":1.0'))),
    error("invalid_registry"));
  assert.deepEqual(await inspect(Buffer.from(android.toString().replace('"active_profile":', '"active_profile":"profile-001","active_profile":'))),
    error("invalid_profiles"));
  assert.deepEqual(await inspect(Buffer.from(android.toString().replace('"schema_version":2', '"schema_version":1'))),
    error("unsupported_version"));
});
