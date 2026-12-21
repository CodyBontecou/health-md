# Proposed F-Droid metadata

This directory is the upstream review copy for `com.healthmd.android`. The canonical published recipe belongs in F-Droid's `fdroiddata` repository.

- [`com.healthmd.android.yml`](com.healthmd.android.yml) checks out the repository root, builds from `apps/android`, pins NDK r27b, Rust 1.88.0, all four Android Rust targets, and `cargo-ndk` 4.1.2, and outputs the unsigned F-Droid APK.
- [`../fastlane/metadata/android/`](../fastlane/metadata/android/) contains the channel-accurate F-Droid listing (title, summary, description, icon, screenshots) in the Fastlane layout. fdroidserver reads it from the `apps/android` build subdir of each built tag, so listing changes reach F-Droid with the next `android/v*` tag; fdroiddata carries only the recipe. Nothing else uses this folder: the Fastfile does not run Fastlane `supply`, and Play listings live in `play-console/`. The phone screenshots are copies of the Google Play "Field Guide" plates (`play-console/screenshots/<locale>/phone/`) for each locale that has F-Droid listing text; every plate shows only shared/F-Droid capabilities (Health Connect, CLI/API export, metric selection, daily notes, Archive, widgets). When the Play plates are regenerated, re-check that they stay free of Play-only features (paywall, Google Drive, vendor cloud providers) and copy them again.
- [`dependency-license-audit.md`](dependency-license-audit.md) records the production source/dependency and bundled-asset licensing boundary.
- [`reproducibility.md`](reproducibility.md) documents clean fdroidserver recipe validation and two-build comparison.

The initial submission recipe is pinned to `android/v3.5.8` (version code 54), the first release that carries the upstream Fastlane listing and reproducible native builds. Once the app is listed, `AutoUpdateMode`/`UpdateCheckMode` make F-Droid build each later `android/v*` tag itself, so this copy only needs editing when the build recipe changes. Every Android release tag must also pass the `F-Droid clean release build` job in `.github/workflows/android-release.yml`, and `make verify-native` compiles the F-Droid flavor alongside Play. Before opening the fdroiddata merge request:

1. verify that the tag's version name/code equal the recipe;
2. run the clean F-Droid CI gate and `scripts/verify-fdroid-artifact.sh`;
3. run `fdroid lint`, `fdroid scanner`, and two clean `fdroid build` executions in the pinned environment;
4. replace downstream reviewer fixes upstream rather than carrying permanent source patches;
5. attach the resulting fdroiddata merge-request URL and build logs to the Android release record.

No Play credentials, OAuth/API properties, Cloudflare tokens, signing files, or private Gradle properties are part of the recipe.

## Publication status

As of 2026-12-20 the app is **not yet listed** on F-Droid. The recipe is submitted as a pending fdroiddata merge request and was last revised for reviewer feedback in #662; the Fastlane listing requested by the reviewer is in `../fastlane/metadata/android/` (#663). The remaining blocker is the fdroiddata review/merge, which only F-Droid maintainers can complete. Next step: re-sync the merge request with this directory's recipe, answer any new reviewer comments, and once it merges, link the F-Droid listing from the READMEs and website. Until then, [build from source](../README.md#build-and-sideload-the-free-f-droid-variant).
