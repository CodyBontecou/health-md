# Manual Argent tests

Tests here read state that must be prepared by hand (for example a real folder, or an alarm that
fires at wall-clock time), so they fail on a fresh emulator. The runner replays only
`.argent/e2e/`; run these yourself with `argent e2e run`, passing the path, after following the
prerequisites in the test's header.
