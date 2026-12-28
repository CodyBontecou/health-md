// Draws demo/brand/share.png, the 1200x630 picture shown when someone shares the demo's link, from the demo itself.
// Start `npm run demo`, run this, then update the file's digest in synthetic-boundary-manifest.mjs.
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
await page.goto("http://127.0.0.1:8797/");
await page.evaluate(() => {
  const pick = selector => document.querySelector(selector).cloneNode(true);
  const words = document.createElement("div"); words.className = "share-words";
  const note = document.createElement("p"); note.textContent = "A demo with made-up patients";
  words.append(pick(".brand"), pick("h1"), note);
  const flow = pick(".flow");
  flow.querySelectorAll(".chips span, .report-card a, .report-card .sub, .report-card p").forEach(node => node.remove());
  document.body.replaceChildren(words, flow); document.body.className = "share";
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    .share{display:grid;grid-template-columns:560px 1fr;gap:32px;align-items:center;height:630px;padding:0 56px}
    .share-words{display:flex;flex-direction:column;gap:36px}.share h1{font-size:51px;line-height:1.14}.share p{font-size:24px;color:var(--muted)}
    .share .brand img{width:64px;height:64px}.share .brand b{font-size:34px}.share .brand span span{font-size:24px}
    .share .flow{grid-template-columns:108px 1fr 84px 24px 190px;max-width:none;margin:0}.share .chips b{font-size:22px}.share .chips li{padding:14px}
    .share .report-card{padding:22px 20px}.share .small-chart{height:170px;margin-bottom:0}`);
  document.adoptedStyleSheets = [sheet];
});
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: fileURLToPath(new URL("../demo/brand/share.png", import.meta.url)) });
await browser.close();
