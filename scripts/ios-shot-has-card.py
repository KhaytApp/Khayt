#!/usr/bin/env python3
"""Does a Lock Screen screenshot show Khayt's print card? (scripts/capture-ios-help-screenshots.sh)

Exit 0 when the lower two thirds of the frame hold enough of the card's own colours — the brand blue
or the "printing" green, light or dark (ios/KhaytWidget/PrintActivityViews.swift) — and 1 when not.
The wallpaper alone never has enough of them. Only decides whether to try again; a person still
looks at the picture before it is used.
"""
import sys
from PIL import Image

COLOURS = [(0x21, 0x6D, 0xCA), (0x6F, 0xB0, 0xFF), (0x13, 0x80, 0x3F), (0x34, 0xD2, 0x7A)]
TOLERANCE = 28
ENOUGH = 400

img = Image.open(sys.argv[1]).convert('RGB')
w, h = img.size
img = img.crop((0, h // 3, w, h)).resize((w // 3, (h - h // 3) // 3))
hits = 0
for r, g, b in img.getdata():
    for cr, cg, cb in COLOURS:
        if abs(r - cr) <= TOLERANCE and abs(g - cg) <= TOLERANCE and abs(b - cb) <= TOLERANCE:
            hits += 1
            break
print(f'{sys.argv[1]}: {hits} card-coloured pixels', file=sys.stderr)
sys.exit(0 if hits >= ENOUGH else 1)
