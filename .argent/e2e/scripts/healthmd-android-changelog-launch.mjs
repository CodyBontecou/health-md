// Starts the isolated QA app (com.healthmd.android.e2e, playE2e build) in UI test mode with the
// changelog extras. Argent's launch step cannot pass Android intent extras, so the
// whats-new-changelog-android test calls the two wrappers next to this file.
//
// Device: ANDROID_SERIAL when set, otherwise the owner's Pixel from `myphone id pixel`.
// It never picks "the first connected device".
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PACKAGE = "com.healthmd.android.e2e";
const ACTIVITY = `${PACKAGE}/com.healthmd.presentation.MainActivity`;

function adbPath() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || join(homedir(), "Library/Android/sdk");
  const candidate = join(sdk, "platform-tools", "adb");
  return existsSync(candidate) ? candidate : "adb";
}

function serial() {
  if (process.env.ANDROID_SERIAL) return process.env.ANDROID_SERIAL;
  try {
    return execFileSync("myphone", ["id", "pixel"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error("Set ANDROID_SERIAL (or install myphone) to choose the Android device");
  }
}

export function launchChangelog(extras) {
  const env = { ...process.env, ADB_MDNS: "0" };
  const device = serial();
  const adb = (...args) => execFileSync(adbPath(), ["-s", device, ...args], { env, encoding: "utf8" });
  adb("shell", "am", "force-stop", PACKAGE);
  const args = ["shell", "am", "start", "-W", "-S", "-n", ACTIVITY, "--ez", "uitesting", "true"];
  for (const [key, value] of Object.entries(extras)) args.push("--es", key, String(value));
  const out = adb(...args);
  if (!/Status: ok|Complete/.test(out)) throw new Error(`am start failed: ${out}`);
}
