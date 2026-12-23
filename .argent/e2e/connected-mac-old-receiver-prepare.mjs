// Setup for ios-connected-mac-manual-ip-old-mac-receiver.
// Simulator only: refuses any other device, because it resets the keychain.
// - Checks that a Health.md for Mac receiver process is running on this host.
// - Empties MAC_DEST (the folder the Mac app writes to) so the export's file is fresh evidence.
// - Uninstalls Health.md, resets the simulator keychain and installs APP_PATH: a clean
//   install every run, so the one free export is available and no saved pairing,
//   destination binding or HealthKit grant carries over between runs.
import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const udid = process.env.ARGENT_DEVICE_ID;
const kind = process.env.ARGENT_DEVICE_KIND ?? "";
const macDest = process.env.MAC_DEST && resolve(process.env.MAC_DEST);
const appPath = process.env.APP_PATH && resolve(process.env.APP_PATH);
if (!appPath || !appPath.endsWith(".app")) throw new Error(`APP_PATH must point at the HealthMd.app to test (got ${appPath}).`);
if (!udid) throw new Error("No device bound to the script step.");
if (!/simulator/i.test(kind)) throw new Error(`Refusing keychain reset on a non-simulator device (kind=${kind}).`);
if (!macDest || !macDest.startsWith("/") || macDest.startsWith("/private/") || macDest.startsWith("/tmp/")) {
  // Mac 4.0.1 rejects /private/tmp destinations ("Export paths must remain inside...").
  throw new Error(`MAC_DEST must be an absolute path outside /private and /tmp (got ${macDest}).`);
}

try {
  execFileSync("pgrep", ["-f", "Health.md.app/Contents/MacOS/Health.md"], { stdio: "ignore" });
} catch {
  throw new Error("Health.md for Mac is not running on this host.");
}

mkdirSync(macDest, { recursive: true });
for (const name of readdirSync(macDest)) rmSync(join(macDest, name), { recursive: true, force: true });

try {
  execFileSync("xcrun", ["simctl", "uninstall", udid, "com.codybontecou.obsidianhealth"], { stdio: "ignore" });
} catch {
  // Not installed.
}
execFileSync("xcrun", ["simctl", "keychain", udid, "reset"], { stdio: "ignore" });
// Health access is cleared by healthd a few seconds after the uninstall. Installing before that
// lands lets the new install see access as already decided (no permission sheet), after which
// reads come back empty and onboarding shows its sample note. Give healthd time to catch up.
await new Promise((resolve) => setTimeout(resolve, 10_000));
execFileSync("xcrun", ["simctl", "install", udid, appPath], { stdio: "ignore" });

const y = new Date(Date.now() - 24 * 60 * 60 * 1000);
const pad = (n) => String(n).padStart(2, "0");
output.macDest = macDest;
output.yesterday = `${y.getFullYear()}-${pad(y.getMonth() + 1)}-${pad(y.getDate())}`;
