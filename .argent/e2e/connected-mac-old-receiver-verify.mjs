// Check for ios-connected-mac-old-receiver-export and ios-connected-mac-filename-prefix-export.
// Passes when the Mac wrote <PREFIX><YESTERDAY>.md into MAC_DEST and the iPhone's newest durable
// corpus job was not paused by the Mac. Also reports whether the manifest carried the
// filenamePrefix key (an empty prefix must be omitted for a Mac built before the field).
// PREFIX is optional and defaults to no prefix.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const udid = process.env.ARGENT_DEVICE_ID;
const macDest = process.env.MAC_DEST;
const yesterday = process.env.YESTERDAY;
const prefix = process.env.PREFIX ?? "";
if (!udid || !macDest || !yesterday) throw new Error("Needs ARGENT_DEVICE_ID, MAC_DEST and YESTERDAY.");

const dataDir = execFileSync(
  "xcrun",
  ["simctl", "get_app_container", udid, "com.codybontecou.obsidianhealth", "data"],
  { encoding: "utf8" },
).trim();
const outbound = join(dataDir, "Library", "Application Support", "Health.md", "ConnectedCorpusOutbound");

function newestJournal() {
  if (!existsSync(outbound)) return null;
  const dirs = readdirSync(outbound)
    .map((name) => join(outbound, name, "journal.json"))
    .filter((p) => existsSync(p))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return dirs.length ? JSON.parse(readFileSync(dirs[0], "utf8")) : null;
}

const expected = join(macDest, `${prefix}${yesterday}.md`);
const deadline = Date.now() + 45_000;
let journal = null;
while (Date.now() < deadline) {
  journal = newestJournal();
  if (existsSync(expected)) break;
  if (journal?.state === "paused") break;
  await new Promise((r) => setTimeout(r, 1000));
}

const snapshot = journal?.exportManifest?.settingsSnapshot ?? {};
output.journalState = journal?.state ?? "none";
output.journalMessage = journal?.statusMessage ?? "";
output.manifestHasFilenamePrefixKey = Object.hasOwn(snapshot, "filenamePrefix");
output.manifestFilenamePrefix = snapshot.filenamePrefix ?? "";

if (journal?.state === "paused") {
  throw new Error(`Mac paused the export: ${journal.statusMessage}`);
}
if (!existsSync(expected)) {
  throw new Error(`Mac did not write ${expected} (journal state ${output.journalState}).`);
}
output.macFile = expected;
