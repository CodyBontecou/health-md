#!/usr/bin/env python3
"""en/ (canvas as-is) -> base/: the shipped English set. Renumbers the 8 phone plates in Play order
(Plate I..VIII, footer 'N/VIII') and shrinks the Preserved jar so it clears the text, as committed."""
import os, re, shutil
here = os.path.dirname(os.path.abspath(__file__))
src, dst = os.path.join(here, "en"), os.path.join(here, "base")
shutil.rmtree(dst, ignore_errors=True); shutil.copytree(src, dst)
ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII"]
ORDER = ["Phone01TextFile", "Phone02Interrogate", "Phone03Periodic", "Phone09Itemized",
         "Phone08Sleep", "Phone04Quilt", "Phone11Preserved", "Phone07Glance"]
for i, name in enumerate(ORDER):
    p = os.path.join(dst, name + ".dc.html"); s = open(p, encoding="utf-8").read()
    n = ROMAN[i]
    s, a = re.subn(r'>Plate [IVX]+</span>', f'>Plate {n}</span>', s)
    s, b = re.subn(r'FIELD GUIDE TO YOU · [IVX]+(/VII)?<', f'FIELD GUIDE TO YOU · {n}/VIII<', s)
    assert a == 1 and b == 1, (name, a, b)
    if name == "Phone11Preserved":
        old = 'left: 70px; top: 190px; z-index: 4"><svg width="220" height="326"'
        assert s.count(old) == 1
        s = s.replace(old, 'left: 80px; top: 208px; z-index: 4"><svg width="200" height="296"')
    open(p, "w", encoding="utf-8").write(s)
print("base/ written")
