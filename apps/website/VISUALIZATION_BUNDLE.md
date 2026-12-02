# Visualization Bundle

The website visualizer must use the same rendering code as the Health.md Obsidian plugin.

## Source of truth

Plugin source lives in the external [`CodyBontecou/health-md-visualizations`](https://github.com/CodyBontecou/health-md-visualizations) repository. CI pins the revision in `external-sources.json`.

The website bundle and the bundle the apps ship are generated from that plugin source:

```text
apps/website/assets/healthmd-plugin-visualizations.js
packages/obsidian-note-preview/healthmd-plugin-visualizations.js
packages/obsidian-note-preview/healthmd-plugin-styles.css
```

The **Obsidian** tab (iOS exported-file viewer, Android Archive day page) loads `packages/obsidian-note-preview/obsidian-note-preview.html`, which uses the bundle's `parseMarkdownNote` (the plugin's `src/parsers/markdown-parser.ts`), its renderers and the copied plugin `styles.css` to draw an exported Markdown or Bases note as the plugin would. The page itself only supplies the Obsidian host shims, so plugin changes reach both apps when the bundle is regenerated.

The three files live once, in `packages/obsidian-note-preview`. The iOS resources (`apps/apple/HealthMd/iOS/Resources/PluginVisualization`) hold symlinks to them, which Xcode resolves when it copies bundle resources; the Android `obsidianNotePreviewAssets` Gradle task packages them as assets. They are outside `apps/apple` and `apps/website` because the F-Droid recipe removes those directories before it builds.

Do **not** hand-edit either generated bundle. They are generated from the plugin's `src/canvas-utils.ts` and selected files under `src/visualizations/`. `visualizations:sync` also regenerates the website JSON samples and matching Apple JavaScript wrappers for daily-v8 and roll-up previews.

## Regenerate the website and Apple visualizers

From `apps/website` with an explicit plugin checkout:

```bash
HEALTHMD_OBSIDIAN_PLUGIN_REPO=/path/to/health-md-visualizations npm run visualizations:sync
```

This runs the bundle and sample generators:

```bash
node scripts/build-plugin-visualizations.mjs
node scripts/sync-visualization-samples.mjs
```

The scripts intentionally have no machine-specific default. Set `HEALTHMD_OBSIDIAN_PLUGIN_REPO` for every regeneration.

## Required workflow for visualization changes

1. Make renderer/theme changes in the Obsidian plugin source first.
2. Build/test the plugin:

   ```bash
   cd /path/to/health-md-visualizations
   npm run build
   ```

3. Regenerate the website and Apple preview assets:

   ```bash
   cd /path/to/health-md/apps/website
   HEALTHMD_OBSIDIAN_PLUGIN_REPO=/path/to/health-md-visualizations npm run visualizations:sync
   ```

4. Sanity-check the generated browser files:

   ```bash
   node --check assets/visualization-customizer.js
   node --check assets/healthmd-plugin-visualizations.js
   ```

## WHOOP preview data and docs

The plugin catalog supplies the four `whoop-*` types, the WHOOP category, parameters, supported export formats, and fidelity notes. Website code only adds route slugs, connection/scope help, and data requirements; it must not advertise Android Raw API Snapshot support or relabel WHOOP as HealthKit data.

The daily sample generator uses the plugin's v8 mock days, then `scripts/whoop-visualization-samples.mjs` adds clearly synthetic typed WHOOP v1 records from the reviewed shared provider fixture. This demo-only layer preserves canonical Apple fields, string IDs, exact millisecond durations, signed nap adjustments, separate sessions/workouts, missingness, and resource counts. It does not turn the current body profile into a historical series. Roll-up samples remain unchanged. Matching Apple onboarding wrappers receive the same synthetic days through the existing sync workflow.

The bundle generator also extracts the plugin's WHOOP coverage-note CSS. The website adapts the note to its stats grid; do not hand-edit generated CSS. User-facing explanations and four copyable blocks live in every published translation of `docs-src/src/content/docs/visualizations-roadmap.md`.

## Theme handling

`apps/website/assets/visualization-customizer.js` should call the bundled plugin `resolveTheme(...)` rather than maintaining separate website-only theme logic. The customizer supplies Obsidian-like body classes and CSS variables so the plugin renderer resolves colors the same way it does inside Obsidian.

If visualizations need new theme-aware colors, add them to the plugin source (`src/types.ts`, `src/canvas-utils.ts`, and the renderer) before regenerating the website bundle.

## Shareable SEO visualization URLs

The public Visualization Studio persists the selected data category, renderer, and palette in a crawlable URL:

```text
/visualizations/{data-filter}/{visualization-id}/{color-scheme}/
```

Example:

```text
/visualizations/activity-fitness/activity-rings/ocean-colors/
```

`assets/visualization-customizer.js` reads these path segments on load, applies them over any localStorage state, and updates the URL via `history.pushState` as users change controls. The base `/visualizations/` page still works as the generic studio entry point.

## Generate SEO pages

Static pages are generated for every supported visualization/color URL so link scrapers and search crawlers can read deterministic metadata without executing the app UI first:

```bash
cd apps/website
npm run visualizations:seo
```

This runs:

```bash
node scripts/generate-visualization-pages.mjs
```

The generator:

- mirrors `visualizations/index.html` into nested route directories,
- injects visualization-specific `<title>`, canonical, description, Open Graph, Twitter, and JSON-LD metadata,
- points `og:image` / `twitter:image` to a matching generated visualization image when it exists,
- updates `sitemap.xml` with canonical `theme-colors` visualization URLs.

## Generate visualization Open Graph images

OG images are generated from the real bundled plugin renderer in a headless Chrome screenshot. The image template follows `DESIGN.md` and `design.dark.md`: neutral Geist surfaces, restrained borders/shadows, Geist typography, and Health.md purple accent. Do not add decorative gradients or glassmorphism unless the design docs change.

Generate one sample image for review:

```bash
cd apps/website
npm run visualizations:og:sample
```

Generate a specific image:

```bash
node scripts/generate-visualization-og-image.mjs --viz sleep-schedule --colors aurora --theme dark
```

Generate the full current dark-theme set:

```bash
npm run visualizations:og
```

Current output shape:

```text
assets/visualization-og/{visualization-id}/{color-scheme}-dark-theme.png
```

Example:

```text
assets/visualization-og/activity-rings/ocean-colors-dark-theme.png
```

After changing the OG image design or generating new images, re-run `npm run visualizations:seo` so static pages pick up the correct meta image paths.
