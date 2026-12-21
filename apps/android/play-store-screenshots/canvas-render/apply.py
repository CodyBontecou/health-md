#!/usr/bin/env python3
"""Build <work>/<lang>/ from the shipped English designs (base/) and a translated catalog.

usage: apply.py <play-locale> <catalog.json>
The catalog is catalogs/catalog-en.json's list with each entry's translation in "t" (fall back to nothing: every
entry needs "t"). Each "en" snippet must occur in its base/ file (exactly "count" times when given).
RTL locales (ar, ur, iw-IL, fa) get dir="rtl" on <html>.
"""
import json, os, shutil, sys

HERE = os.path.dirname(os.path.abspath(__file__))
EN = os.path.join(HERE, "base")
RTL = {"ar", "ur", "iw-IL", "fa"}


def main() -> int:
    lang, catalog_path = sys.argv[1], sys.argv[2]
    cat = json.load(open(catalog_path, encoding="utf-8"))
    out = os.path.join(HERE, lang)
    os.makedirs(out, exist_ok=True)
    shutil.copy(os.path.join(EN, "support.js"), os.path.join(out, "support.js"))
    html_lang = lang.split("-")[0] if lang not in ("zh-CN", "zh-TW", "pt-BR", "iw-IL", "no-NO") else {"zh-CN": "zh-Hans", "zh-TW": "zh-Hant", "pt-BR": "pt-BR", "iw-IL": "he", "no-NO": "nb"}[lang]
    attr = f'<html lang="{html_lang}"' + (' dir="rtl"' if lang in RTL else "") + ">"
    errors = []
    for fn in sorted(set(c["file"] for c in cat)):
        s = open(os.path.join(EN, fn), encoding="utf-8").read().replace('<html lang="en">', attr, 1)
        for c in (c for c in cat if c["file"] == fn):
            if "t" not in c or not c["t"]:
                errors.append(f"{fn}: no translation for {c['en'][:60]!r}")
                continue
            n = s.count(c["en"])
            if n == 0 or ("count" in c and n != c["count"]):
                errors.append(f"{fn}: {c['en'][:60]!r} found {n} times")
                continue
            s = s.replace(c["en"], c["t"])
        open(os.path.join(out, fn), "w", encoding="utf-8").write(s)
    for e in errors:
        print("ERROR", e)
    print(f"{lang}: {len(cat)} entries, {len(errors)} errors -> {out}")
    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
