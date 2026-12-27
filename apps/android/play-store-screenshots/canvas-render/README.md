# Rendering localized Play screenshots from the design canvas

The Play screenshots in `play-console/screenshots/<locale>/` are renders of the **Health.md — Google Play**
design canvas (English only). This kit turns the canvas into one locale's 18 PNGs (8 phone, five 7-inch,
five 10-inch) by replacing text snippets, then renders them with headless Chrome. It was used for the 16
locales added in December 2026; the 16 earlier locales were rendered the same way, but their catalogs were
not kept.

## Files

- `ship.py`: `en/` (canvas files as downloaded) → `base/` (the shipped English: plates renumbered I–VIII in
  Play order, footer `N/VIII`, smaller jar on the "Preserved" plate).
- `catalogs/catalog-en.json`: every visible English string, as an exact snippet of a `base/` file.
- `catalogs/catalog-<locale>.json`: the same list with each translation in `t`. Plate headlines and supporting
  lines come from `../locales/<locale>.json`; mockup text uses the app's own strings where they exist.
- `apply.py <locale> catalogs/catalog-<locale>.json` → `<locale>/` (sets `dir="rtl"` for ur and iw-IL).
- `render.sh <locale>` → `out/<locale>/{phone,sevenInch,tenInch}/*.png` (RGB, no alpha), in repo file names.

## Run

1. Copy this folder somewhere outside the repo and work there.
2. Download the canvas `project/*.dc.html` files into `en/`, its runtime as `en/support.js`, and the app-icon
   asset to `_blob/7d9019d1acb6d491c3dae5a8d26ca512`.
3. `python3 ship.py`, then `python3 -m http.server 8766 --bind 127.0.0.1 &`.
4. `./render.sh base` and compare with `play-console/screenshots/en-US/` (should match within anti-aliasing).
5. `python3 apply.py <locale> catalogs/catalog-<locale>.json && ./render.sh <locale>`, look at every image,
   copy `out/<locale>/*` into `play-console/screenshots/<locale>/`, then run `./scripts/validate-play-listing.sh`.

`render.sh` uses `/usr/bin/python3` for Pillow; change it if your Pillow lives elsewhere. If the canvas
changes, a catalog entry whose English snippet no longer matches makes `apply.py` fail by name.
