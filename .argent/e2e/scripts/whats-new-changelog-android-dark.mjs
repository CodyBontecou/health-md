// Upgrade from 4.0.0 to 4.0.2 with the synthetic media changelog, sheet forced dark.
import { launchChangelog } from "./healthmd-android-changelog-launch.mjs";

launchChangelog({
  UITEST_PURCHASE_UNLOCKED: "true",
  UITEST_SHOW_RELEASE_NOTES: "true",
  UITEST_RELEASE_NOTES_LAST_SEEN: "4.0.0",
  UITEST_RELEASE_NOTES_CURRENT_VERSION: "4.0.2",
  UITEST_CHANGELOG_FIXTURE: "media",
  UITEST_COLOR_SCHEME: "dark",
});
