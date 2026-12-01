// Upgrade from 3.5.6 to the build's own version (3.5.8) with the shipped CHANGELOG.android.md,
// sheet forced light.
import { launchChangelog } from "./healthmd-android-changelog-launch.mjs";

launchChangelog({
  UITEST_PURCHASE_UNLOCKED: "true",
  UITEST_SHOW_RELEASE_NOTES: "true",
  UITEST_RELEASE_NOTES_LAST_SEEN: "3.5.6",
  UITEST_COLOR_SCHEME: "light",
});
