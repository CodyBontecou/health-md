// Every page's address. An address says which page, which made-up patient or report, and how it's filtered, so it can be
// shared and refreshed. It never holds anything typed, like a note. No DOM here.
const PATHS = {
  "": "/", contact: "/contact", privacy: "/privacy", reports: "/reports", report: "/reports/:id", table: "/reports/:id/table",
  patients: "/patients", invite: "/patients/invite", patient: "/patients/:id", phone: "/requests/:id", ask: "/ask", activity: "/activity",
};
const parts = path => path.split("/").filter(Boolean);

export const pathOf = (page, id = null) => PATHS[page].replace(":id", encodeURIComponent(id ?? ""));
/** The page and id for an address, or null when there's no such page. */
export function pageAt(path) {
  const here = parts(path);
  for (const [page, pattern] of Object.entries(PATHS)) {
    const wanted = parts(pattern);
    if (wanted.length !== here.length || !wanted.every((part, index) => part === ":id" || part === here[index])) continue;
    try { const place = wanted.indexOf(":id"); return { page, id: place < 0 ? null : decodeURIComponent(here[place]) }; } catch { return null; }
  }
  return null;
}
/** "?show=weight&day=3", leaving out empty choices. Commas stay readable. */
export function query(choices) {
  const pairs = Object.entries(choices).filter(([, value]) => value !== null && value !== undefined && value !== "").map(([name, value]) => `${name}=${encodeURIComponent(value).replaceAll("%2C", ",")}`);
  return pairs.length ? `?${pairs.join("&")}` : "";
}
/** Addresses from before the pages had their own: "#/reports". Those never said which report. */
export function fromOldHash(hash) {
  const page = /^#\/([a-z]*)$/.exec(hash)?.[1];
  if (page === undefined || !(page in PATHS)) return null;
  return PATHS[page].includes(":id") ? pathOf(page === "patient" || page === "phone" ? "patients" : "reports") : pathOf(page);
}
