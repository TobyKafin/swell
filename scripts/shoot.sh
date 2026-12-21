#!/bin/bash
# Screenshot the game in headless Chrome, against the dev server (npm run dev, port 5173).
#   scripts/shoot.sh <name> "<query>" [outdir]
#   scripts/shoot.sh cove "preset=hare&clock=47"
# Writes shot-<name>.png (the whole window) and crop-<name>.png (the map without the sidebar)
# to outdir, which defaults to a folder in the system temp directory. Prints any console errors.
# Headless Chrome draws in software and barely advances time: use clock= and t= to pick a moment.
# A fresh profile each run, so it sees the game as a first-time visitor does. With no query at
# all that means the how-to-play card is up.
name="$1"; query="$2"; out="${3:-${TMPDIR:-/tmp}/swell-shots}"
mkdir -p "$out"
prof="$(mktemp -d)"
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --enable-unsafe-swiftshader --hide-scrollbars \
  --window-size=1400,820 --user-data-dir="$prof" --virtual-time-budget=20000 --enable-logging=stderr --v=0 \
  --screenshot="$out/shot-$name.png" "http://localhost:5173/?$query" 2>&1 \
  | grep -i "console\|uncaught\|error:.*shader\|THREE" | grep -v "cv_display\|allocator\|\[vite\]" | head -8
rm -rf "$prof"
sips -c 820 1090 --cropOffset 0 310 "$out/shot-$name.png" --out "$out/crop-$name.png" >/dev/null
echo "$out/crop-$name.png"
