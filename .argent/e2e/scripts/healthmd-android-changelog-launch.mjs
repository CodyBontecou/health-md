// Starts the isolated QA app (com.healthmd.android.e2e, playE2e build) in UI test mode with the
// changelog extras. Argent's launch step cannot pass Android intent extras, so the
// whats-new-changelog-android test calls the two wrappers next to this file.
//
// Device: ANDROID_SERIAL when that device is connected, else the only connected device, else the
// owner's Pixel from `myphone id pixel`. It never picks "the first of several connected devices".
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

function connected() {
  const out = execFileSync(adbPath(), ["devices"], { encoding: "utf8", env: { ...process.env, ADB_MDNS: "0" } });
  return out.split("\n").slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === "device").map((p) => p[0]);
}

function serial() {
  const devices = connected();
  // ANDROID_SERIAL wins only while that device is actually connected: the tool-server's own
  // environment can name a different phone than the one the run attached to.
  if (process.env.ANDROID_SERIAL && devices.includes(process.env.ANDROID_SERIAL)) return process.env.ANDROID_SERIAL;
  if (devices.length === 1) return devices[0];
  try {
    return execFileSync("myphone", ["id", "pixel"], { encoding: "utf8" }).trim();
  } catch {
    throw new Error(`Set ANDROID_SERIAL to one of the connected devices (${devices.join(", ") || "none"})`);
  }
}

export function launchChangelog(extras, { clearData = false } = {}) {
  const env = { ...process.env, ADB_MDNS: "0" };
  const device = serial();
  const adb = (...args) => execFileSync(adbPath(), ["-s", device, ...args], { env, encoding: "utf8" });
  adb("shell", "am", "force-stop", PACKAGE);
  // A fresh-install state: no stored onboarding, profile or settings from an earlier run.
  if (clearData) adb("shell", "pm", "clear", PACKAGE);
  const args = ["shell", "am", "start", "-W", "-S", "-n", ACTIVITY, "--ez", "uitesting", "true"];
  for (const [key, value] of Object.entries(extras)) args.push("--es", key, String(value));
  const out = adb(...args);
  if (!/Status: ok|Complete/.test(out)) throw new Error(`am start failed: ${out}`);
}
