#!/bin/zsh
# usage: render.sh <lang>  — renders $here/<lang>/ plates to $here/out/<lang>/ in the repo's file layout
here=${0:A:h}; lang=$1; out=$here/out/$lang
chrome="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
shot() { # board w h dest
  mkdir -p ${4:h}; rm -f $4
  "$chrome" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --user-data-dir="$here/.chrome-$lang" --window-size="$2,$3" --virtual-time-budget=15000 \
    --screenshot="$4" "http://127.0.0.1:8766/$lang/$1.dc.html" >/dev/null 2>&1 || true
  [[ -f $4 ]] || { echo "FAILED $1"; return 1; }
  sips -s format png $4 --out $4 >/dev/null
  /usr/bin/python3 -c "from PIL import Image;i=Image.open('$4');i.convert('RGB').save('$4') if i.mode!='RGB' else None"
  echo "$lang ${4#$out/}: $(/usr/bin/python3 -c "from PIL import Image;i=Image.open('$4');print(i.size,i.mode)")"
}
typeset -A P=(1-text-file Phone01TextFile 2-interrogate Phone02Interrogate 3-periodic-table Phone03Periodic 4-day-itemized Phone09Itemized 5-pin-your-sleep Phone08Sleep 6-quilt Phone04Quilt 7-preserved Phone11Preserved 8-at-a-glance Phone07Glance)
typeset -A T=(1-archive Archive 2-automations Automations 3-text-file Dark 4-day-itemized Itemized 5-preserved Preserved)
for k in ${(ok)P}; do shot $P[$k] 1080 1920 $out/phone/$k.png; done
for k in ${(ok)T}; do shot Tab7$T[$k] 1920 1200 $out/sevenInch/$k.png; shot Tab10$T[$k] 2560 1600 $out/tenInch/$k.png; done
shot FeatureGraphic 1024 500 $out/feature-graphic.png
