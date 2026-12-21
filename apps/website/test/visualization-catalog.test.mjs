import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import path from "node:path";
import vm from "node:vm";
import { marked } from "marked";

const expectedV7Visualizations = [
  "metric-trend",
  "cardio-fitness-freshness",
  "rollup-explorer",
  "capture-coverage-calendar",
  "blood-pressure-bands",
  "glucose-range",
  "body-composition",
  "running-form",
  "cycling-performance",
  "hearing-exposure",
  "nutrition-grid",
  "symptom-heatmap",
  "cycle-timeline",
  "medication-schedule-timeline",
  "medication-skip-reasons",
];

async function readJson(path) {
  return JSON.parse(await readFile(new URL(path, import.meta.url), "utf8"));
}

test("generated website catalog includes every plugin visualization exactly once", async () => {
  const catalog = await readJson("../assets/visualizations-catalog.json");
  assert.equal(catalog.schema, "healthmd.visualization_catalog");
  assert.equal(catalog.schemaVersion, 1);
  const externalSources = await readJson("../external-sources.json");
  assert.equal(catalog.sourceRevision, externalSources.obsidian_plugin.revision);
  assert.ok(Array.isArray(catalog.visualizations));
  const ids = catalog.visualizations.map((item) => item.type);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length >= 62);
  for (const id of expectedV7Visualizations) assert.ok(ids.includes(id), id);
  for (const item of catalog.visualizations) {
    assert.ok(item.label, item.type);
    assert.ok(item.description, item.type);
    assert.ok(item.category, item.type);
    assert.ok(item.renderer === "canvas" || item.renderer === "html", item.type);
    assert.ok(Array.isArray(item.exportSources) && item.exportSources.length > 0, `${item.type} exportSources`);
    for (const source of item.exportSources) {
      assert.ok(
        ["daily-json", "daily-csv", "daily-markdown", "rollups", "workout-notes"].includes(source),
        `${item.type} export source ${source}`
      );
    }
  }
  const byId = Object.fromEntries(catalog.visualizations.map((item) => [item.type, item]));
  assert.deepEqual(byId["rollup-explorer"].exportSources, ["rollups"]);
  assert.deepEqual(byId["workout-map"].exportSources, ["daily-json"]);
  assert.ok(byId["heart-terrain"].exportSources.includes("daily-csv"));
  assert.ok(!byId["heart-terrain"].exportSources.includes("daily-markdown"));
});

test("Visualization Studio derives availability from the generated plugin catalog", async () => {
  const [customizer, pageGenerator, bundleGenerator] = await Promise.all([
    readFile(new URL("../assets/visualization-customizer.js", import.meta.url), "utf8"),
    readFile(new URL("../scripts/generate-visualization-pages.mjs", import.meta.url), "utf8"),
    readFile(new URL("../scripts/build-plugin-visualizations.mjs", import.meta.url), "utf8"),
  ]);
  assert.match(customizer, /buildVisualizationsFromPluginCatalog/);
  assert.match(customizer, /Array\.isArray\(api\.catalog\)/);
  assert.match(customizer, /Object\.assign\(\{\}, curated\?\.config \|\| \{\}, generatedConfig\)/);
  assert.match(customizer, /option\("units", "auto, metric, imperial"/);
  assert.match(pageGenerator, /visualizations-catalog\.json/);
  assert.doesNotMatch(pageGenerator, /extractVisualizations\(source\)/);
  assert.match(bundleGenerator, /VISUALIZATION_CATALOG/);
  assert.match(bundleGenerator, /visualizations-catalog\.json/);
});

test("plugin-generated preview fixtures pair daily v8 with range v9 sourced from v8 without Health Records payloads", async () => {
  const [days, rollups] = await Promise.all([
    readJson("../assets/visualizations-data/health-sample.json"),
    readJson("../assets/visualizations-data/health-rollups.json"),
  ]);
  assert.equal(days.length, 30);
  assert.deepEqual(new Set(days.map((day) => `${day.schema}@${day.schema_version}`)), new Set(["healthmd.health_data@8"]));
  assert.ok(days.every((day) => day.units.steps === "steps"));
  assert.ok(days.some((day) => day.body && day.nutrition && day.symptoms && day.reproductiveHealth));
  assert.deepEqual(new Set(days.map((day) => day.raw_capture_status)), new Set(["not_requested"]));
  assert.ok(days.every((day) => !("healthkit_record_archive" in day)));
  assert.deepEqual(rollups.map((rollup) => ({
    schema: rollup.schema,
    schemaVersion: rollup.schema_version,
    period: rollup.rollup_period,
  })), [
    { schema: "healthmd.rollup_summary", schemaVersion: 8, period: "weekly" },
    { schema: "healthmd.rollup_summary", schemaVersion: 9, period: "range" },
  ]);
  for (const rollup of rollups) {
    assert.ok(rollup.start_date >= days[0].date);
    assert.ok(rollup.end_date <= days.at(-1).date);
  }
  const rangeRollup = rollups.find((rollup) => rollup.rollup_period === "range");
  assert.deepEqual({
    schema: rangeRollup?.schema,
    schemaVersion: rangeRollup?.schema_version,
    sourceSchema: rangeRollup?.source_schema,
    sourceSchemaVersion: rangeRollup?.source_schema_version,
  }, {
    schema: "healthmd.rollup_summary",
    schemaVersion: 9,
    sourceSchema: "healthmd.health_data",
    sourceSchemaVersion: 8,
  });
  const dailyDates = new Set(days.map((day) => day.date));
  assert.ok(rangeRollup.source_dates.every((date) => dailyDates.has(date)));
  assert.equal(rangeRollup.calendar_timezone, "UTC");
  assert.equal(rangeRollup.units.steps, "steps");
  assert.equal(rangeRollup.metrics.find((metric) => metric.key === "steps")?.primary_value, "17,500");
  for (const [category, metrics] of Object.entries(rangeRollup.categories)) {
    assert.deepEqual(metrics, rangeRollup.metrics.filter((metric) => metric.category === category));
  }

  const serialized = JSON.stringify({ days, rollups }).toLowerCase();
  for (const forbidden of ["fhir_resource", "clinical_record", "verifiable_clinical", "cda_document", "original_uuid"]) {
    assert.ok(!serialized.includes(forbidden), forbidden);
  }
});

test("Apple onboarding resources stay byte-identical to pinned website plugin assets and samples", async () => {
  const externalSources = await readJson("../external-sources.json");
  const appleResourceRoot = new URL("../../apple/HealthMd/iOS/Resources/PluginVisualization/", import.meta.url);
  const [websiteBundle, appleBundle, websiteDays, websiteRollups, appleDays, appleRollups, previewHTML] = await Promise.all([
    readFile(new URL("../assets/healthmd-plugin-visualizations.js", import.meta.url)),
    readFile(new URL("healthmd-plugin-visualizations.js", appleResourceRoot)),
    readFile(new URL("../assets/visualizations-data/health-sample.json", import.meta.url), "utf8"),
    readFile(new URL("../assets/visualizations-data/health-rollups.json", import.meta.url), "utf8"),
    readFile(new URL("health-sample.js", appleResourceRoot), "utf8"),
    readFile(new URL("health-rollups.js", appleResourceRoot), "utf8"),
    readFile(new URL("plugin-activity-rings-preview.html", appleResourceRoot), "utf8"),
  ]);

  assert.equal(externalSources.obsidian_plugin.revision, "e22c22ab29ea0ba3d6c01504187f5d80f757a362");
  assert.deepEqual(appleBundle, websiteBundle);
  assert.equal(appleDays, `window.HealthMdSampleData = ${websiteDays.trim()};\n`);
  assert.equal(appleRollups, `window.HealthMdRollupSampleData = ${websiteRollups.trim()};\n`);
  assert.match(previewHTML, /<script src="health-sample\.js"><\/script>/);
  assert.match(previewHTML, /<script src="health-rollups\.js"><\/script>/);
});

// Local runs without the pinned consumer checkout skip, like the other plugin-backed tests.
// CI (scripts/ci/web.sh, consumer-smoke.sh) always provides it, and must not silently skip.
test("canonical plugin v9 fixtures are byte-identical to package contract fixtures", {
  skip: !process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO && !process.env.CI
    && "Set HEALTHMD_OBSIDIAN_PLUGIN_REPO to the pinned consumer checkout",
}, async () => {
  assert.ok(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO, "Set HEALTHMD_OBSIDIAN_PLUGIN_REPO to the pinned consumer checkout");
  const pluginFixtureRoot = path.join(
    path.resolve(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO),
    "tests",
    "fixtures",
    "rollup-summary-v9",
  );
  const contractFixtureRoot = new URL("../../../packages/contracts/rollup-summary/v9/fixtures/", import.meta.url);
  const canonicalFixtureNames = (await readdir(contractFixtureRoot)).sort();
  assert.deepEqual(canonicalFixtureNames, ["range-v9-bases.md", "range-v9.csv", "range-v9.json", "range-v9.md"]);
  for (const filename of canonicalFixtureNames) {
    const [pluginFixture, contractFixture] = await Promise.all([
      readFile(path.join(pluginFixtureRoot, filename)),
      readFile(new URL(filename, contractFixtureRoot)),
    ]);
    assert.deepEqual(pluginFixture, contractFixture, filename);
  }
});

test("generated plugin source map is reproducible and contains no local checkout paths", async () => {
  const sourceMap = await readJson("../assets/healthmd-plugin-visualizations.js.map");
  const serialized = JSON.stringify({ sources: sourceMap.sources, sourcesContent: sourceMap.sourcesContent });
  assert.ok(!serialized.includes("/Users/"));
  assert.ok(!serialized.includes("/private/var/"));
  assert.ok(!serialized.includes("github.workspace"));
});


test("pinned browser bundle parses actual Apple and Android successor files", {
  skip: !process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO && !process.env.CI
    && "Set HEALTHMD_OBSIDIAN_PLUGIN_REPO to the pinned consumer checkout",
}, async () => {
  assert.ok(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO, "Set HEALTHMD_OBSIDIAN_PLUGIN_REPO to the pinned consumer checkout");
  const element = () => ({ style: {}, getContext: () => ({}), appendChild() {}, setAttribute() {} });
  const document = { documentElement: element(), createElement: element, addEventListener() {} };
  const window = { document, screen: {}, devicePixelRatio: 1, addEventListener() {} };
  const context = vm.createContext({ window, document, navigator: { userAgent: "", platform: "" },
    console, setTimeout, clearTimeout, Intl });
  vm.runInContext(await readFile(new URL("../assets/healthmd-plugin-visualizations.js", import.meta.url), "utf8"), context);
  const api = window.HealthMdPluginVisualizations;
  const pin = await readJson("../external-sources.json");
  assert.equal(api.sourceRevision, pin.obsidian_plugin.revision);
  for (const [profile, nativeStage, unsupportedStage] of [["apple-v11", "coreSleep", "lightSleep"], ["android-sleep-v6", "lightSleep", "coreSleep"]]) {
    const input = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
      "tests/fixtures/sleep-successor", `${profile}-dst`, "2026-11-01.json"), "utf8");
    const day = api.parseHealthDay(input);
    assert.equal(day.schema_profile, profile);
    assert.equal(day.timeContext.sleep_day_attribution, "morning_ends");
    assert.equal(day.timeContext.calendar_timezone, "America/New_York");
    assert.ok(day.sleep[nativeStage] > 0);
    assert.equal(day.sleep[unsupportedStage], undefined);
    assert.equal(day.sleep.sleepStages.length, 0);
  }
  for (const [variant, date, identity] of [["apple-v11-quantities", "2026-03-15", "hrv_sdnn"], ["android-v6-quantities", "2026-11-01", "hrv_rmssd"]]) {
    const quantities = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
      "tests/fixtures/native-quantity-details", variant, `${date}.json`), "utf8");
    const day = api.parseHealthDay(quantities);
    assert.equal(day.nativeQuantityDetails.length, 5);
    assert.equal(day.heart.averageHeartRate, undefined);
    assert.equal(day.heart.heartRateSamples[0].value, 72.125);
    assert.ok(day.nativeQuantityDetails.some(record => record.metric === identity && record.unit === "ms"));
    const oxygen = day.nativeQuantityDetails.find(record => record.metric === "blood_oxygen");
    assert.equal(oxygen.unit, "ratio_0_1");
    assert.equal(oxygen.sample.value, 0.97125);
    assert.equal(day.vitals.bloodOxygenSamples[0].value, 97.125);
    assert.ok(oxygen.sample.metadata.synthetic.includes("quantity"));
    if (variant.startsWith("android")) {
      assert.equal(day.heart.heartRateSamples[0].exactTime.nano, 123456789);
      assert.equal(day.heart.heartRateSamples[0].identity.nativeId, "synthetic-quantity");
    }
  }
  for (const [variant, date] of [["apple-v11-blood-pressure", "2026-03-15"], ["android-v6-blood-pressure", "2026-11-01"]]) {
    const input = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
      "tests/fixtures/native-blood-pressure", variant, `${date}.json`), "utf8");
    const day = api.parseHealthDay(input);
    assert.equal(day.nativeCorrelationDetails.length, 1);
    assert.equal(day.nativeCorrelationDetails[0].unit, "mmHg");
    assert.deepEqual(JSON.parse(JSON.stringify(day.vitals.bloodPressureSamples)), JSON.parse(input).vitals.bloodPressureSamples);
    assert.equal(day.canonicalMetrics?.blood_pressure_systolic, undefined);
    assert.equal(day.canonicalMetrics?.blood_pressure_diastolic, undefined);
    if (variant.startsWith("android")) {
      const invalid = JSON.parse(input);
      invalid.vitals.bloodPressureSamples[0].exactTime.iso8601 = "2026-11-01T01:30:00.123456788Z";
      assert.equal(api.parseHealthDay(JSON.stringify(invalid)), null);
    }
  }
  for (const available of [true, false]) {
    const input = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
      "tests/fixtures/native-activity", `android-v6-activity-captured-${available}`, "2026-11-01.json"), "utf8");
    const source = JSON.parse(input);
    const day = api.parseHealthDay(input);
    assert.equal(day.nativeActivityDetails.length, available ? 2 : 1);
    assert.deepEqual(JSON.parse(JSON.stringify(day.activity.stepSamples)), source.activity.stepSamples);
    assert.equal(day.activity.steps, undefined);
    assert.equal(day.activity.activityIntensityMinutes, undefined);
    if (available) {
      assert.deepEqual(JSON.parse(JSON.stringify(day.activity.activityIntensity)), source.activity.activityIntensity);
      assert.equal(day.activity.activityIntensity[0].duration, 3600.864197532);
      const rounded = JSON.parse(input);
      rounded.activity.activityIntensity[0].duration = 3600;
      assert.equal(api.parseHealthDay(JSON.stringify(rounded)), null);
    } else {
      assert.equal(day.activity.activityIntensity, undefined);
    }
  }
  const workoutRoot = path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
    "tests/fixtures/native-workouts");
  const workoutVariants = (await readdir(workoutRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory());
  assert.equal(workoutVariants.length, 11);
  for (const variant of workoutVariants) {
    const folder = path.join(workoutRoot, variant.name,
      variant.name.startsWith("apple") ? "Health" : "health");
    const filename = (await readdir(folder)).find(name => name.endsWith(".json"));
    const source = JSON.parse(await readFile(path.join(folder, filename), "utf8"));
    const day = api.parseHealthDay(source);
    assert.ok(day, variant.name);
    assert.deepEqual(JSON.parse(JSON.stringify(day.nativeWorkoutDetails.map(record => record.sample))),
      source.workouts, variant.name);
    assert.deepEqual(JSON.parse(JSON.stringify(day.workouts)), source.workouts.map(sample => ({
      ...sample, ...(typeof sample.distance === "number" ? { distanceMeters: sample.distance } : {}),
    })), variant.name);
    const inconsistent = structuredClone(source);
    inconsistent.workouts[0].elapsedDuration += 1;
    assert.equal(api.parseHealthDay(inconsistent), null, variant.name);
    if (source.schema_profile === "android-sleep-v6") {
      const imprecise = structuredClone(source);
      imprecise.workouts[0].exactStartTime.nano += 1;
      assert.equal(api.parseHealthDay(imprecise), null, variant.name);
    }
  }
  const mindfulnessRoot = path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO, "tests/fixtures/native-mindfulness");
  const mindfulnessVariants = (await readdir(mindfulnessRoot, { withFileTypes: true })).filter(item => item.isDirectory());
  assert.equal(mindfulnessVariants.length, 4);
  for (const variant of mindfulnessVariants) {
    const apple = variant.name.startsWith("apple");
    const folder = path.join(mindfulnessRoot, variant.name, apple ? "Health" : "health");
    const name = (await readdir(folder)).find(file => file.endsWith(".json"));
    const source = JSON.parse(await readFile(path.join(folder, name), "utf8"));
    const day = api.parseHealthDay(source);
    assert.ok(day, variant.name);
    const samples = source.mindfulness[apple ? "stateOfMindEntries" : "sessions"];
    const markdown = await readFile(path.join(folder, name.replace(/\.json$/, ".md")), "utf8");
    const table = marked.lexer(markdown).find(token => token.type === "table"
      && token.header[0]?.text === "Native Record (JSON)");
    assert.ok(table, variant.name);
    const cell = table.rows[0][0].tokens;
    assert.equal(cell.length, 1, variant.name);
    assert.equal(cell[0].type, "codespan", variant.name);
    assert.deepEqual(JSON.parse(cell[0].text).sample, samples[0], variant.name);
    assert.deepEqual(JSON.parse(JSON.stringify(day.nativeMindfulnessDetails.map(record => record.sample))), samples);
    assert.equal(day.nativeMindfulnessDetails[0].metric, apple ? "state_of_mind" : "mindfulness_session");
    const changed = structuredClone(source);
    const record = changed.mindfulness[apple ? "stateOfMindEntries" : "sessions"][0];
    if (apple) record.valence = 2;
    else record.exactStartTime.nano++;
    assert.equal(api.parseHealthDay(changed), null, variant.name);
  }
  const completeSleepRoot = path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
    "tests/fixtures/native-sleep-complete");
  const completeSleepVariants = (await readdir(completeSleepRoot, { withFileTypes: true }))
    .filter(item => item.isDirectory());
  assert.equal(completeSleepVariants.length, 6);
  for (const variant of completeSleepVariants) {
    const apple = variant.name.startsWith("apple");
    const folder = path.join(completeSleepRoot, variant.name, apple ? "Health" : "health");
    const source = JSON.parse(await readFile(path.join(folder, "2026-11-01.json"), "utf8"));
    const day = api.parseHealthDay(source);
    assert.ok(day, variant.name);
    for (const field of ["sleepStages", "sleepSessions"]) {
      if (!source.sleep[field]) continue;
      assert.deepEqual(JSON.parse(JSON.stringify(day.sleep[field])), source.sleep[field], variant.name);
    }
    const markdown = await readFile(path.join(folder, "2026-11-01.md"), "utf8");
    const tables = marked.lexer(markdown).filter(token => token.type === "table");
    for (const [field, columns] of [["sleepStages", 4], ["sleepSessions", 3]]) {
      if (!source.sleep[field]?.length) continue;
      const table = tables.find(token => token.header.length === columns
        && token.header.at(-1)?.text === "Native Record (JSON)");
      assert.ok(table, `${variant.name}/${field}`);
      const records = table.rows.map(row => {
        const tokens = row.at(-1).tokens;
        assert.equal(tokens.length, 1);
        assert.equal(tokens[0].type, "codespan");
        return JSON.parse(tokens[0].text);
      });
      assert.deepEqual(records, source.sleep[field], `${variant.name}/${field}`);
    }
    const foreign = structuredClone(source);
    foreign.sleep.sleepStages[0].stage = apple ? "light" : "core";
    assert.equal(api.parseHealthDay(foreign), null, variant.name);
  }
  const parentInput = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
    "tests/fixtures/sleep-native-parents/2026-11-01.json"), "utf8");
  const parentDay = api.parseHealthDay(parentInput);
  assert.equal(parentDay.sleep.sleepStages.length, 1);
  assert.equal(parentDay.sleep.sleepSessions.length, 2);
  assert.equal(parentDay.sleep.sleepStages[0].startDate, "2026-11-01T02:00:00.123456789Z");
  assert.equal(parentDay.sleep.sleepSessions[0].exactEndTime.offset, "-05:00");
  assert.equal(parentDay.sleep.sleepSessions[0].identity.clientRecordId, "synthetic-parent-overnight");
  const workoutRangeRoot = path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
    "tests/fixtures/workout-range-rules-v12");
  const workoutRangeVariants = (await readdir(workoutRangeRoot, { withFileTypes: true })).filter(item => item.isDirectory());
  assert.equal(workoutRangeVariants.length, 8);
  for (const variant of workoutRangeVariants) {
    const directory = path.join(workoutRangeRoot, variant.name, "Health/Rollups/Range");
    const filename = (await readdir(directory)).find(name => name.endsWith(".json"));
    const source = JSON.parse(await readFile(path.join(directory, filename), "utf8"));
    const parsed = api.parseRollup(source);
    assert.ok(parsed, variant.name);
    assert.equal(parsed.rollupRulesVersion, 12);
    assert.equal(parsed.schemaVersion, 11);
    assert.equal(parsed.metrics.workout_avg_heart_rate.primaryValue, 175);
    assert.equal(parsed.metrics.workout_avg_power.primaryValue, 150);
    assert.equal(parsed.metrics.workout_cycling_cadence.primaryValue, 260 / 3);
    assert.equal(parsed.metrics.workout_max_heart_rate.primaryValue, 260);
    assert.equal(parsed.metrics.workout_min_heart_rate.primaryValue, 50);
    assert.equal(parsed.metrics.workout_max_power.primaryValue, 900);
    assert.equal(api.parseRollup({ ...source, rollup_rules_version: 13 }), null);
  }
  const input = await readFile(path.join(process.env.HEALTHMD_OBSIDIAN_PLUGIN_REPO,
    "tests/fixtures/rollup-summary-v11/native-apple-v11.json"), "utf8");
  const range = api.parseRollup(input);
  assert.equal(range.schema_profile, "apple-rollup-v11");
  assert.equal(range.source_schema_profile, "apple-v11");
  assert.equal(range.timeContext.sleep_day_attribution, "morning_ends");
  assert.equal(range.timeContext.calendar_timezone, "America/New_York");
  assert.equal(range.daysExpected, 4);
  assert.equal(range.daysCounted, 2);
  assert.equal(range.coveragePercent, 50);
  assert.equal(range.metrics.sleep_total_hours.primaryValue, 8.25);
  assert.equal(range.metrics.sleep_core_hours.primaryValue, 4.25);
  assert.equal(range.metrics.sleep_light_hours, undefined);
});
