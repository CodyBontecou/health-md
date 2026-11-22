import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  validateSharedSetupPortableFields,
  validateSharedSetupProfileRegistry,
} from "@healthmd/typescript-preview/operations/shared-setup-profile-registry";

const fixtures = new URL("../../contracts/shared-setup/v2/fixtures/", import.meta.url);
const apple = await readFile(new URL("apple-shared-setup-v2.json", fixtures));
const android = await readFile(new URL("android-shared-setup-v2.json", fixtures));
const yieldToHost = async () => {};
const inspect = (bytes) => validateSharedSetupPortableFields(bytes, yieldToHost);
const validate = (doc) => inspect(Buffer.from(JSON.stringify(doc)));
const error = (reason) => ({ ok: false, reason });

async function cases(reason, changes) {
  for (const change of changes) {
    const doc = JSON.parse(android);
    change(doc.profiles[0], doc);
    assert.deepEqual(await validate(doc), error(reason), change.toString());
  }
}

test("validates common portable fields in both native fixtures and returns only registry metadata", async () => {
  for (const bytes of [apple, android]) {
    const expected = await validateSharedSetupProfileRegistry(bytes, yieldToHost);
    assert.equal(expected.ok, true);
    assert.deepEqual(await inspect(bytes), expected);
  }

  const doc = JSON.parse(android);
  doc.profiles[0].destination.api_endpoint.path = "/tenant/90000000-1234-4234-8234-123456789abc";
  doc.profiles[0].presentation.markdown.custom_text = "{{#future}}keep this as text{{/wrong}}";
  assert.equal((await validate(doc)).ok, true);
});

test("screens unknown nested fields, duplicate members and private text without echoing input", async () => {
  await cases("prohibited_content", [
    (_profile, doc) => { doc.extra = { deep: [{ AuthoRizationToken: "synthetic" }] }; },
    (_profile, doc) => { doc.extra = { filePath: "synthetic" }; },
    (_profile, doc) => { doc.extra = { "folder-GRANT": true }; },
    (profile) => { profile.presentation.markdown.custom_text = "Link to content://synthetic/tree/root"; },
    (profile) => { profile.presentation.markdown.custom_text = "Bearer synthetic"; },
    (profile) => { profile.presentation.markdown.custom_text = "See /home/synthetic/path"; },
    (profile) => { profile.presentation.markdown.custom_text = "https://synthetic:placeholder@setup.invalid"; },
    (profile) => { profile.presentation.markdown.custom_text = "https://setup.invalid/?api_key=placeholder"; },
    (profile) => { profile.presentation.markdown.custom_text = "90000000-1234-4234-8234-123456789abc"; },
    (_profile, doc) => { doc.extra = { scheme: "https", host: "setup.invalid", path: "/", query_omitted: true, credentials_required: true }; },
    (_profile, doc) => { doc.extra = { header_level: 2, style: "standard", custom_text: "" }; },
  ]);
  const repeated = android.toString().replace('"schema_version":2', '"extra":"file://synthetic","extra":"safe","schema_version":2');
  assert.deepEqual(await inspect(Buffer.from(repeated)), error("prohibited_content"));
});

test("requires ordered formats, typed export options and safe relative paths", async () => {
  await cases("invalid_export", [
    (profile) => { profile.export.formats = ["markdown", "json"]; },
    (profile) => { profile.export.formats = ["csv", "csv"]; },
    (profile) => { profile.export.formats = ["yaml"]; },
    (profile) => { profile.export.include_metadata = 1; },
    (profile) => { profile.export.write_mode = "create"; },
    (profile) => { profile.export.filename_template = "date/name"; },
    (profile) => { profile.export.folder_template = "../synthetic"; },
    (profile) => { profile.export.folder_template = "health//raw"; },
    (profile) => { profile.export.folder_template = "health/%2e%2e"; },
    (profile) => { profile.export.filename_template = "C:relative"; },
  ]);

  const doc = JSON.parse(android);
  doc.profiles[0].export.folder_template = "";
  doc.profiles[0].export.formats = [];
  assert.equal((await validate(doc)).ok, true);
});

test("checks typed presentation, Unicode scalar bounds and unique placeholders", async () => {
  await cases("invalid_presentation", [
    (profile) => { profile.presentation.date_format = "dd MM yyyy"; },
    (profile) => { profile.presentation.time_format = "hh"; },
    (profile) => { profile.presentation.units = "unknown"; },
    (profile) => { profile.presentation.frontmatter.include_type = "false"; },
    (profile) => { profile.presentation.frontmatter.fields = [{ source_key: "", output_key: "field", enabled: true }]; },
    (profile) => { profile.presentation.frontmatter.custom_values = { value: "🌙".repeat(4_097) }; },
    (profile) => { profile.presentation.frontmatter.placeholders = ["repeat", "repeat"]; },
    (profile) => { profile.presentation.markdown.header_level = 7; },
    (profile) => { profile.presentation.markdown.header_level = true; },
    (profile) => { delete profile.presentation.markdown.use_emoji; },
  ]);

  const doc = JSON.parse(android);
  doc.profiles[0].presentation.date_format = "eu_dot";
  doc.profiles[0].presentation.frontmatter.custom_values = { value: "🌙".repeat(4_096) };
  doc.profiles[0].presentation.frontmatter.fields = [
    { source_key: "body", output_key: "weight", enabled: true },
    { source_key: "body", output_key: "weight", enabled: false },
  ];
  assert.equal((await validate(doc)).ok, true);
});

test("checks individual-entry and Daily Notes paths without inspecting destinations", async () => {
  await cases("invalid_individual_entries", [
    (profile) => { profile.individual_entries.organize_by_category = 0; },
    (profile) => { profile.individual_entries.metrics.heart_rate_avg.custom_folder = "series/.."; },
    (profile) => { profile.individual_entries.entries_folder = "series/"; },
    (profile) => { profile.individual_entries.filename_template = ""; },
  ]);
  await cases("invalid_daily_notes", [
    (profile) => { profile.daily_notes.create_if_missing = null; },
    (profile) => { profile.daily_notes.folder = "/synthetic"; },
    (profile) => { profile.daily_notes.filename_template = "nested/date"; },
  ]);
});

test("checks inert HTTPS hints and rejects malformed or crossed destination fields", async () => {
  await cases("invalid_destination", [
    (profile) => { profile.destination.kind = "device_folder"; },
    (profile) => { delete profile.destination.api_endpoint.port; },
    (profile) => { profile.destination.api_endpoint.port = 65_536; },
    (profile) => { profile.destination.api_endpoint.host = "setup.K"; },
    (profile) => { profile.destination.api_endpoint.host = "setup.invalid."; },
    (profile) => { profile.destination.api_endpoint.path = "//setup.invalid"; },
    (profile) => { profile.destination.api_endpoint.path = "/a?b=c"; },
    (profile) => { profile.destination.api_endpoint.path = "/a%20b"; },
    (profile) => { profile.destination.api_endpoint.path = "/a b"; },
  ]);
  const doc = JSON.parse(android);
  doc.profiles[0].destination.api_endpoint = null;
  assert.equal((await validate(doc)).ok, true);
});

test("checks schedule integer ranges and Gregorian phase dates without evaluating a clock", async () => {
  const schedule = {
    activation_requested: true,
    cadence: { value: 1, unit: "days", anchor_date: "2028-02-29" },
    local_time: { hour: 0, minute: 59 },
    weekday: 7, lookback_days: 365, date_window: "past_complete_days",
  };
  const doc = JSON.parse(android);
  doc.profiles[0].schedule = schedule;
  assert.equal((await validate(doc)).ok, true);

  await cases("invalid_schedule", [
    (profile) => { delete profile.schedule; },
    (profile) => { profile.schedule = { ...schedule, weekday: 8 }; },
    (profile) => { profile.schedule = { ...schedule, lookback_days: 0 }; },
    (profile) => { profile.schedule = { ...schedule, activation_requested: 1 }; },
    (profile) => { profile.schedule = { ...schedule, local_time: { hour: 24, minute: 0 } }; },
    (profile) => { profile.schedule = { ...schedule, cadence: { ...schedule.cadence, anchor_date: "2100-02-29" } }; },
    (profile) => { profile.schedule = { ...schedule, cadence: { ...schedule.cadence, value: 366 } }; },
  ]);
});

test("keeps typed platform extensions distinct and checks Apple-authored cadence contradictions", async () => {
  await cases("invalid_platform_extensions", [
    (profile) => { delete profile.platform_extensions.apple; },
    (profile) => { profile.platform_extensions.android = null; },
    (profile) => { profile.platform_extensions.android.extension_version = 3; },
    (profile) => { delete profile.platform_extensions.android.export.legacy_data_types.sleep; },
    (profile) => { profile.platform_extensions.android.export.raw_snapshot.page_size = 5_001; },
    (profile) => { profile.platform_extensions.android.export.raw_snapshot.format = "csv"; },
    (profile) => { profile.platform_extensions.android.export.subfolder = "../source"; },
  ]);

  for (const mutate of [
    profile => { profile.platform_extensions.apple = null; },
    profile => { profile.platform_extensions.apple.export.healthkit_source_archive = "raw_snapshot"; },
    profile => { profile.platform_extensions.apple.schedule.today_refresh_interval_hours = 4; },
    profile => { profile.platform_extensions.apple.schedule.frequency = "weekly"; },
    profile => { profile.schedule = null; },
  ]) {
    const doc = JSON.parse(apple);
    const scheduled = doc.profiles.find(profile => profile.platform_extensions.apple.schedule !== null);
    mutate(scheduled);
    assert.deepEqual(await validate(doc), error("invalid_platform_extensions"));
  }

  const source = JSON.parse(apple).profiles.find(profile => profile.platform_extensions.apple.schedule !== null);
  const foreign = JSON.parse(android);
  // Native readers preserve a retained foreign Apple schedule without giving it sender authority.
  foreign.profiles[0].platform_extensions.apple = source.platform_extensions.apple;
  foreign.profiles[0].schedule = null;
  assert.equal((await validate(foreign)).ok, true);
});
