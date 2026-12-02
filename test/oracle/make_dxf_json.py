#!/usr/bin/env python3
"""Writes src/data/dxf.json: the shop numbers for DXF export and import (rule 9: numbers live in data, not in code).

Run with:  python3 -I test/oracle/make_dxf_json.py
The colour table is the standard DXF colour index (ACI): entries 1-249 are taken from ezdxf (MIT), entries 250-255 are the
regular grey ramp. Names of other companies' products stay out of this file (test/no-names.test.mjs scans src/data).
"""
import json
import os
import sys

import ezdxf.colors as colors

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', '..', 'src', 'data', 'dxf.json')

aci = []
for i in range(256):
    v = colors.DXF_DEFAULT_COLORS[i]
    aci.append('#%06x' % v)
# 0 = by block, 256 = by layer are not colours; keep slot 0 so that aci[index] is the colour of that index
aci[0] = '#000000'
for i, g in zip(range(250, 256), (51, 91, 132, 173, 214, 255)):
    aci[i] = '#%02x%02x%02x' % (g, g, g)

INCH = 0.0254  # metres per inch, exactly
units = {
    # DXF $INSUNITS code: name and how many inches one drawing unit is
    '1': ('inches', 1.0),
    '2': ('feet', 12.0),
    '3': ('miles', 63360.0),
    '4': ('millimeters', 0.001 / INCH),
    '5': ('centimeters', 0.01 / INCH),
    '6': ('meters', 1.0 / INCH),
    '7': ('kilometers', 1000.0 / INCH),
    '8': ('microinches', 1e-6),
    '9': ('mils', 0.001),
    '10': ('yards', 36.0),
    '11': ('angstroms', 1e-10 / INCH),
    '12': ('nanometers', 1e-9 / INCH),
    '13': ('microns', 1e-6 / INCH),
    '14': ('decimeters', 0.1 / INCH),
    '15': ('decameters', 10.0 / INCH),
    '16': ('hectometers', 100.0 / INCH),
    '17': ('gigameters', 1e9 / INCH),
    '18': ('astronomical units', 149597870700.0 / INCH),
    '19': ('light years', 9460730472580800.0 / INCH),
    '20': ('parsecs', 30856775814913673.0 / INCH),
    '21': ('US survey feet', 12.0 * 1.000002),
    '22': ('US survey inches', 1.000002),
    '23': ('US survey yards', 36.0 * 1.000002),
    '24': ('US survey miles', 63360.0 * 1.000002),
}

data = {
    'about': 'Shop numbers for DXF export and import (AlmostVector). Edit here, not in the code.',
    'export': {
        'profile': 'lines-arcs',
        'profiles': [
            {'id': 'lines-arcs', 'label': 'Lines and arcs (CNC, R12)', 'version': 'AC1009', 'note': 'LINE, ARC and CIRCLE entities: what a plasma table post turns into G02/G03 arcs. The default.'},
            {'id': 'polyline', 'label': 'Polylines with bulges (R12)', 'version': 'AC1009', 'note': 'One POLYLINE per contour with arc bulges. Holes stay CIRCLE.'},
            {'id': 'lwpolyline', 'label': 'Light polylines with bulges (R2000)', 'version': 'AC1015', 'note': 'One LWPOLYLINE per contour with arc bulges. Holes stay CIRCLE.'},
        ],
        'tol': 0.001,
        'gapTol': 0.01,
        'insunits': 1,
        'measurement': 0,
        'coordDecimals': 8,
        'angleDecimals': 12,
        'bulgeDecimals': 12,
        'flatArcSagitta': 1e-6,
        'circleTolFactor': 0.25,
        'maxLayerNameLength': 255,
        'maxLayerNameLengthR12': 31,
        'defaultLayerName': 'Layer',
    },
    'import': {
        'chainTol': 0.0005,
        'splineFitTol': 0.0005,
        'splineSampleFactor': 0.2,
        'maxBlockDepth': 8,
        'maxPieces': 1000000,
        'maxArrayCells': 250000,
        'maxWork': 4000000,
        'strokeColor': '#000000',
        'strokeWidthPt': 1,
    },
    'units': {k: {'name': n, 'toInches': f} for k, (n, f) in units.items()},
    'aci': aci,
}

with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    json.dump(data, f, indent=1, ensure_ascii=True)
    f.write('\n')
print('wrote', os.path.normpath(OUT), len(aci), 'colours,', len(units), 'unit codes')
