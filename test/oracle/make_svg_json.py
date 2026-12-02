#!/usr/bin/env python3
"""Writes src/data/svg.json: the numbers and names the SVG reader and writer work with (rule 9: data, not code).

Run with:  python3 -I test/oracle/make_svg_json.py
The CSS colour names are the W3C list (CSS Color Module). They are taken from matplotlib's CSS4_COLORS and checked against
Pillow's colour table: the script stops if the two lists disagree on any name they share, or if the list is not 148 names.
"""
import json
import os

import matplotlib.colors as mc
from PIL import ImageColor

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'src', 'data', 'svg.json')

names = {k.lower(): v.lower() for k, v in mc.CSS4_COLORS.items()}
assert len(names) == 148, len(names)
for k, v in ImageColor.colormap.items():
    if k in names:
        assert names[k] == v.lower(), (k, names[k], v)
assert names['rebeccapurple'] == '#663399' and names['red'] == '#ff0000' and names['grey'] == names['gray']

data = {
    'about': 'Numbers and names for SVG import and export (AlmostVector). Edit here, not in the code.',
    'export': {
        # decimals kept in coordinates (points): near-semicircular arcs need them, see src/core/io/svg-export.js
        'decimals': 9,
        # decimals kept in the page width and height (inches): more than the view box's points so the two agree to 1e-12
        'pageDecimals': 12,
        'ptPerIn': 72,
        'margin': 0,
    },
    # the PDF writer (src/core/io/pdf-export.js) follows the SVG writer's model, so its numbers live here too
    'pdf': {
        'ptPerIn': 72,
        # decimals kept in page coordinates (points): 1e-4 pt is 1.4e-6 in
        'decimals': 4,
        # an arc is cut into cubic pieces of at most this many radians (30 degrees: the radial error is under 4e-7 of the radius)
        'maxSweep': 0.5235987755982988,
        'producer': 'AlmostVector',
        # a page side in points that every PDF reader takes (the usual limit is 200 inches); larger pages are still written, to size
        'readerLimitPt': 14400,
        # a number in a content stream is cut at this size (points): PDF has no exponent notation and JavaScript writes one from 1e21 up
        'maxCoordinate': 1e15,
    },
    'import': {
        # CSS pixel = 1/96 inch; the other absolute units follow from it (inches per unit)
        'inchesPer': {'px': 1 / 96, 'pt': 1 / 72, 'pc': 1 / 6, 'in': 1.0, 'mm': 1 / 25.4, 'cm': 1 / 2.54, 'q': 1 / 101.6},
        'fontSizePx': 16,
        'exPerEm': 0.5,
        # circles that other programs draw as cubics are found within this tolerance (inches); four-cubic circles stray from the
        # true circle by 2.7e-4 of their radius, so the tolerance grows with the size by recognizeRadiusFactor * radius
        'recognizeTol': 0.0005,
        'recognizeRadiusFactor': 0.0004,
        # curves are looked at for circle pieces only when the file's transform keeps circles round: its matrix is a similarity
        # to within this fraction (a stretched circle is an ellipse and stays cubics)
        'roundTol': 0.0001,
        # a SVG arc whose radius is within this fraction of half its chord is a half circle (rounding noise, not a different arc)
        'halfCircleSnap': 1e-9,
        'maxElements': 400000,
        'maxDepth': 200,
        'maxUseDepth': 12,
        'maxInstances': 200000,
        'maxInputChars': 100000000,
        'defaultSizeIn': {'w': 11, 'h': 8.5},
        # a page bigger than this (inches, about 1.5 miles) is not a page: it is taken to be damaged and the drawing sets the size
        'maxPageIn': 100000,
        'miterLimit': 4,
        'fillFallback': '#808080',
    },
    'colors': dict(sorted(names.items())),
}

with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    json.dump(data, f, indent=1, ensure_ascii=True)
    f.write('\n')
print('wrote', os.path.normpath(OUT), len(names), 'colour names')
