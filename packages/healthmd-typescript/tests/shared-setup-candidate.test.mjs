import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createContext, runInContext } from "node:vm";
import {
  normalizeSharedSetupSelection, planSharedSetupCandidate, planSharedSetupImport,
} from "@healthmd/typescript-preview/operations/shared-setup-profile-registry";

const fixture = new URL("../../contracts/shared-setup/v2/fixtures/transaction-scenarios-v1.json", import.meta.url);
const { scenario } = JSON.parse(await readFile(fixture, "utf8"));
const existing = scenario.existing_state;
const hostBundle = await readFile(new URL(
  "../build/shared-setup-host-conformance/shared-setup-candidate-host.js", import.meta.url,
), "utf8");

function isolatedHost() {
  const context = createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  return runInContext(hostBundle, context);
}

async function review(target = "android", document = scenario.source_document) {
  const result = await planSharedSetupImport(Buffer.from(JSON.stringify(document)), target, async () => {});
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.preview;
}

function request() {
  return {
    mode: "add",
    selectedBundleIds: [...scenario.caller_selection],
    expectedRevision: "synthetic-state-1",
    snapshot: {
      revision: "synthetic-state-1",
      profiles: existing.profiles.map(({ profile_id, name }) => ({ profileId: profile_id, name })),
      schedules: existing.schedules.map(({ schedule_id, profile_id }) => ({ scheduleId: schedule_id, profileId: profile_id })),
      sidecarProfileIds: existing.sidecar.profiles.map(({ profile_id }) => profile_id),
      blockedProfileIds: [...existing.blocked_profile_ids],
      activeProfileId: existing.active_profile_id,
    },
    identities: scenario.caller_selection.map((bundleId) => ({
      bundleId,
      profileId: scenario.generated_profile_ids[bundleId],
      scheduleId: scenario.generated_schedule_ids[bundleId] ?? null,
    })),
  };
}

function candidate(preview, input) {
  const result = planSharedSetupCandidate(preview, input);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.candidate;
}

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
}

function assertFrozen(value) {
  if (value === null || typeof value !== "object") return;
  assert.ok(Object.isFrozen(value));
  for (const child of Object.values(value)) assertFrozen(child);
}

for (const target of ["apple", "android"]) {
  for (const mode of ["add", "replace"]) {
    test(`${target} ${mode} matches the canonical transaction candidate`, async () => {
      const preview = await review(target);
      const input = { ...request(), mode };
      const before = structuredClone(input);
      assert.deepEqual(normalizeSharedSetupSelection(preview, input.selectedBundleIds),
        { ok: true, bundleIds: scenario.normalized_selection });
      const result = candidate(preview, input);
      assert.deepEqual(input, before);
      assert.equal(result.mode, mode);
      assert.equal(result.baseRevision, input.snapshot.revision);
      assert.deepEqual(result.selectedBundleIds, scenario.normalized_selection);
      const observed = await isolatedHost().execute(JSON.stringify(scenario.source_document), JSON.stringify(input), target);
      assert.equal(observed, JSON.stringify({ ok: true, candidate: result }));
      assertFrozen(result);
      for (const [index, profile] of result.importedProfiles.entries()) {
        assert.strictEqual(profile.review, preview.profiles.find(({ source }) => source.bundle_id === result.selectedBundleIds[index]));
        assert.strictEqual(result.importedSidecarRows[index].sourceProfile, profile.review.source);
      }
      for (const schedule of result.importedSchedules) {
        assert.strictEqual(schedule.intent, result.importedProfiles.find(({ profileId }) => profileId === schedule.profileId).review.source.schedule);
      }

      const { undo_snapshot: _undo, ...expected } = scenario[`expected_${mode}_state`];
      assert.deepEqual({
        active_profile_id: result.activeProfileId,
        blocked_profile_ids: result.blockedProfileIds,
        profiles: [
          ...result.retainedProfileIds.map((id) => existing.profiles.find((row) => row.profile_id === id)),
          ...result.importedProfiles.map((profile) => ({
            profile_id: profile.profileId,
            name: profile.name,
            settings_source_bundle_id: profile.review.source.bundle_id,
            source_profile_sha256: createHash("sha256").update(canonical(profile.review.source)).digest("hex"),
            destination_intent: profile.review.source.destination.kind,
            folder_binding_id: profile.folderBindingId,
            api_endpoint_binding_id: profile.apiEndpointBindingId,
          })),
        ],
        schedules: [
          ...result.retainedScheduleIds.map((id) => existing.schedules.find((row) => row.schedule_id === id)),
          ...result.importedSchedules.map((schedule) => ({
            schedule_id: schedule.scheduleId, profile_id: schedule.profileId, is_enabled: schedule.isEnabled,
            enabled_at: null, history: [], pending_work: null, progress: null, worker_id: null,
          })),
        ],
        sidecar: {
          version: 1,
          profiles: [
            ...result.retainedSidecarProfileIds.map((id) => existing.sidecar.profiles.find((row) => row.profile_id === id)),
            ...result.importedSidecarRows.map((row) => ({
              profile_id: row.profileId, source_bundle_id: row.sourceBundleId,
              source_profile: row.sourceProfile, unsupported_semantic_ids: row.unsupportedSemanticIds,
            })),
          ],
        },
      }, expected);
    });
  }
}

test("the closed host rejects malformed transport and suppresses input in failures", async () => {
  const host = isolatedHost();
  const source = JSON.stringify(scenario.source_document);
  const input = JSON.stringify(request());
  for (const [document, nativeRequest] of [
    ["\ud800", input], [source, '{"marker":"synthetic transport input"'], [source, "null"],
    [source, "é".repeat(131_073)], [source, request()],
  ]) {
    assert.equal(await host.execute(document, nativeRequest, "android"), '{"ok":false,"reason":"invalid_request"}');
  }
  assert.equal(await host.execute(source, input, "invalid"), '{"ok":false,"reason":"invalid_target"}');
  assert.equal(await host.execute(source, JSON.stringify({ ...request(), expectedRevision: "stale" }), "android"),
    '{"ok":false,"reason":"stale_snapshot"}');
});

test("rejects forged previews and empty, duplicate, unknown or malformed selections", async () => {
  const preview = await review();
  const input = request();
  assert.deepEqual(planSharedSetupCandidate(structuredClone(preview), input), { ok: false, reason: "invalid_preview" });
  for (const ids of [[], ["profile-001", "profile-001"], ["missing"], [" profile-001"], [1], null]) {
    assert.deepEqual(normalizeSharedSetupSelection(preview, ids), { ok: false, reason: "invalid_selection" });
    assert.deepEqual(planSharedSetupCandidate(preview, { ...input, selectedBundleIds: ids }),
      { ok: false, reason: "invalid_selection" });
  }
});

test("refuses stale, inconsistent and over-capacity native snapshots", async () => {
  const preview = await review();
  const input = request();
  assert.deepEqual(planSharedSetupCandidate(preview, { ...input, expectedRevision: "stale" }),
    { ok: false, reason: "stale_snapshot" });
  for (const patch of [
    { blockedProfileIds: [existing.active_profile_id] },
    { sidecarProfileIds: [...existing.profiles].reverse().map((row) => row.profile_id) },
    { schedules: [{ scheduleId: "orphan", profileId: "missing" }] },
  ]) {
    assert.deepEqual(planSharedSetupCandidate(preview, { ...input, snapshot: { ...input.snapshot, ...patch } }),
      { ok: false, reason: "invalid_snapshot" });
  }
  input.snapshot.profiles.push(...Array.from({ length: 98 }, (_, index) => ({ profileId: `local-${index}`, name: `Local ${index}` })));
  assert.deepEqual(planSharedSetupCandidate(preview, input), { ok: false, reason: "profile_limit" });
  assert.equal(candidate(preview, { ...input, mode: "replace" }).importedProfiles.length, 2);
});

test("rejects stale, reused or misplaced identities even when replacing all profiles", async () => {
  const preview = await review();
  const input = { ...request(), mode: "replace" };
  const [unscheduled, scheduled] = input.identities;
  for (const identities of [
    [unscheduled], [scheduled, scheduled],
    [unscheduled, { ...scheduled, profileId: unscheduled.profileId }],
    [unscheduled, { ...scheduled, profileId: existing.active_profile_id }],
    [unscheduled, { ...scheduled, profileId: unscheduled.bundleId }],
    [unscheduled, { ...scheduled, scheduleId: existing.schedules[0].schedule_id }],
    [unscheduled, { ...scheduled, scheduleId: null }],
    [{ ...unscheduled, scheduleId: "unexpected" }, scheduled],
  ]) {
    assert.deepEqual(planSharedSetupCandidate(preview, { ...input, identities }),
      { ok: false, reason: "invalid_native_identity" });
  }
});

test("falls back to the first selected profile and preserves existing sidecar and blocks on Add", async () => {
  const input = request();
  const existingIds = input.snapshot.profiles.map((row) => row.profileId);
  input.snapshot.activeProfileId = "missing";
  input.snapshot.sidecarProfileIds = existingIds;
  input.snapshot.blockedProfileIds = [existingIds[1]];
  input.identities = input.identities.filter(({ bundleId }) => bundleId === "profile-001");
  input.selectedBundleIds = ["profile-001"];
  const result = candidate(await review(), input);
  assert.equal(result.activeProfileId, scenario.generated_profile_ids["profile-001"]);
  assert.deepEqual(result.retainedSidecarProfileIds, existingIds);
  assert.deepEqual(result.blockedProfileIds, [existingIds[1], result.activeProfileId]);
});

test("keeps nonrepresentable schedule intent in the sidecar and rejects overlong collision suffixes", async () => {
  const document = structuredClone(scenario.source_document);
  const source = document.profiles.find(({ bundle_id }) => bundle_id === "profile-001");
  source.schedule.lookback_days = 31;
  source.name = "x".repeat(256);
  const preview = await review("android", document);
  const input = request();
  input.identities = input.identities.map((identity) => ({ ...identity, scheduleId: null }));
  const result = candidate(preview, input);
  assert.deepEqual(result.importedSchedules, []);
  assert.equal(result.importedSidecarRows[0].sourceProfile.schedule.lookback_days, 31);
  input.snapshot.profiles[0].name = source.name;
  assert.deepEqual(planSharedSetupCandidate(preview, input), { ok: false, reason: "profile_name_limit" });
});

test("preserves scheduled cloud and Connected Mac intent without creating Android schedule rows", async () => {
  const document = structuredClone(scenario.source_document);
  for (const profile of document.profiles.slice(1)) {
    profile.schedule = document.profiles[0].schedule;
    profile.platform_extensions.apple.schedule = document.profiles[0].platform_extensions.apple.schedule;
  }
  const android = await review("android", document);
  const apple = await review("apple", document);
  const input = request();
  input.mode = "replace";
  input.selectedBundleIds = ["profile-003", "profile-002"];
  input.identities = input.selectedBundleIds.map((bundleId) => ({
    bundleId, profileId: `local-${bundleId}`, scheduleId: null,
  }));
  const androidCandidate = candidate(android, input);
  assert.deepEqual(androidCandidate.importedSchedules, []);
  assert.equal(androidCandidate.importedSidecarRows.length, 2);
  for (const row of androidCandidate.importedSidecarRows) assert.deepEqual(row.sourceProfile.schedule, document.profiles[0].schedule);

  input.identities = input.identities.map((identity) => ({ ...identity, scheduleId: `schedule-${identity.bundleId}` }));
  assert.deepEqual(candidate(apple, input).importedSchedules.map((row) => row.isEnabled), [false, false]);
});

test("Add uses full default case folding and preserves distinct scalar spellings", async () => {
  const document = structuredClone(scenario.source_document);
  document.profiles[0].name = "STRASSE";
  document.profiles[2].name = "Cafe\u0301";
  for (const target of ["apple", "android"]) {
    const input = request();
    input.snapshot.profiles[0].name = "Straße";
    input.snapshot.profiles[1].name = "Café";
    assert.deepEqual(candidate(await review(target, document), input).importedProfiles.map(({ name }) => name),
      ["STRASSE 2", "Cafe\u0301"]);
  }
});

test("the closed host preserves Unicode in a bounded request chunk", async () => {
  const host = isolatedHost();
  const source = JSON.stringify(scenario.source_document);
  const input = request();
  input.snapshot.profiles[0].name = "Café Straße";
  const json = JSON.stringify(input);
  const result = await host.execute(source, json, "android");
  assert.equal(JSON.parse(result).ok, true);
  assert.equal(await host.executeChunk(source, Buffer.from(json).toString("base64"), "android"), result);
  for (const bad of ["Zh==", "Zg=", "_____w==", "/w==", Buffer.alloc(65_537).toString("base64")]) {
    assert.equal(await host.executeChunk(source, bad, "android"), '{"ok":false,"reason":"invalid_request"}');
  }
});

test("preview upload accepts contiguous exact bytes at 4 MiB and refuses invalid sequencing", async () => {
  const observer = isolatedHost().createPreviewObservation(async () => {});
  const source = Buffer.from(JSON.stringify(scenario.source_document));
  assert.equal((await observer.exchange({ phase: "open", length: source.length }, "")).ok, true);
  assert.equal((await observer.exchange({ phase: "append", offset: 1 }, source.toString("base64"))).reason, "invalid_request");
  assert.equal((await observer.exchange({ phase: "finish" }, "")).reason, "invalid_request");

  const boundary = Buffer.alloc(4 * 1024 * 1024, 32);
  source.copy(boundary);
  assert.equal((await observer.exchange({ phase: "open", length: boundary.length }, "")).ok, true);
  for (let offset = 0; offset < boundary.length; offset += 65_536) {
    const chunk = boundary.subarray(offset, offset + 65_536);
    assert.equal((await observer.exchange({ phase: "append", offset }, chunk.toString("base64"))).ok, true);
  }
  const reply = await observer.exchange({ phase: "finish" }, "");
  assert.equal(reply.activeBundleId, scenario.source_document.active_profile);
  assert.equal(reply.profileCount, scenario.source_document.profiles.length);
  const first = await observer.exchange({ phase: "profile", index: 0 }, "");
  assert.equal(first.name, scenario.source_document.profiles[0].name);
  assert.equal((await observer.exchange({ phase: "open", length: boundary.length + 1 }, "")).reason, "too_large");
  assert.equal((await observer.exchange({ phase: "profile", index: 0 }, "")).ok, false);
});

test("a canceled preview does not publish a result row", async () => {
  const observer = isolatedHost().createPreviewObservation(async () => { observer.cancel(); });
  const source = Buffer.alloc(256 * 1024, 32);
  Buffer.from(JSON.stringify(scenario.source_document)).copy(source);
  await observer.exchange({ phase: "open", length: source.length }, "");
  for (let offset = 0; offset < source.length; offset += 65_536) {
    await observer.exchange({ phase: "append", offset }, source.subarray(offset, offset + 65_536).toString("base64"));
  }
  assert.equal((await observer.exchange({ phase: "finish" }, "")).reason, "invalid_request");
  assert.equal((await observer.exchange({ phase: "profile", index: 0 }, "")).ok, false);
});
