#!/usr/bin/env python3
"""Writes the DXF files the importer is tested on, with ezdxf (MIT), plus what ezdxf itself says each one draws.

    python3 -I test/oracle/make_dxf_fixtures.py [output-directory]

Output (test/fixtures/dxf/):
  *.dxf          the fixtures, written by ezdxf (volatile header fields fixed, so a second run changes nothing)
  expected.json  per file: { insunits, scale (file units -> inches, from ezdxf.units), layers, entities } where entities is the
                 model space as ezdxf reads it after it has exploded every INSERT (MINSERT arrays included): the same
                 { type, layer, segments } records as dxf_check.py, with all lengths in INCHES. SPLINEs are evaluated by
                 ezdxf's construction_tool() (see dxf_check.py), INSERTs by ezdxf's virtual_entities().
The importer's tests compare what the JavaScript reader makes of each file with this list: the JavaScript never grades itself.
Everything here is deterministic: no random numbers, no clock.
"""
import json
import math
import os
import re
import sys

import ezdxf
from ezdxf import units as ezunits

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dxf_check  # noqa: E402  (the same oracle that reads the exporter's files)

OUT = os.path.abspath(sys.argv[1]) if len(sys.argv) > 1 else os.path.normpath(os.path.join(HERE, '..', 'fixtures', 'dxf'))
VOLATILE = {'$TDCREATE': '2460000.5', '$TDUCREATE': '2460000.5', '$TDUPDATE': '2460000.5', '$TDUUPDATE': '2460000.5',
            '$FINGERPRINTGUID': '{00000000-0000-0000-0000-000000000000}', '$VERSIONGUID': '{00000000-0000-0000-0000-000000000001}'}
STAMP = '1.4.4 @ 2026-01-01T00:00:00.000000+00:00'

EXPECTED = {}
TEXTS = {}
dxf_check.FLAT = 5e-5  # flattening tolerance of the expected curves (inches); the tests allow for it


# ───────────────────────────── writing ─────────────────────────────

def normalise(text):
    """Replaces the clock and GUID values ezdxf writes, so the files are identical from run to run."""
    lines = text.split('\n')
    out = []
    i = 0
    fix_next = None
    while i + 1 < len(lines):
        code, val = lines[i], lines[i + 1]
        if code.strip() == '9':
            fix_next = VOLATILE.get(val.strip())
        elif fix_next is not None:
            val = fix_next
            fix_next = None
        elif re.match(r'\d+\.\d+\.\d+ @ \d{4}-', val):  # the version and clock stamp ezdxf writes, whatever its version
            val = STAMP
        out.append(code)
        out.append(val)
        i += 2
    out.extend(lines[i:])
    return sort_classes('\n'.join(out))


def sort_classes(text):
    """ezdxf writes the CLASSES section in set order, which changes with Python's hash seed: put the records in name order."""
    lines = text.split('\n')
    pairs = [(lines[k], lines[k + 1]) for k in range(0, len(lines) - 1, 2)]
    start = next((k for k, (c, v) in enumerate(pairs) if c.strip() == '2' and v.strip() == 'CLASSES' and pairs[k - 1][1].strip() == 'SECTION'), None)
    if start is None:
        return text
    end = next(k for k in range(start, len(pairs)) if pairs[k][0].strip() == '0' and pairs[k][1].strip() == 'ENDSEC')
    records = []
    for pair in pairs[start + 1:end]:
        if pair[0].strip() == '0' and pair[1].strip() == 'CLASS':
            records.append([])
        records[-1].append(pair)
    records.sort(key=lambda rec: next(v for c, v in rec if c.strip() == '1'))
    pairs[start + 1:end] = [pair for rec in records for pair in rec]
    return '\n'.join(f'{c}\n{v}' for c, v in pairs) + '\n' + '\n'.join(lines[len(pairs) * 2:])


def dump(doc):
    import io
    buf = io.StringIO()
    doc.write(buf)
    return normalise(buf.getvalue())


def new(version='R2000', insunits=1, layers=()):
    doc = ezdxf.new(version, setup=False)
    if version != 'R12':
        doc.header['$INSUNITS'] = insunits
    for spec in layers:
        name, aci = spec[0], spec[1]
        lay = doc.layers.add(name, color=abs(aci))
        if aci < 0:
            lay.off()
        if len(spec) > 2 and spec[2] == 'frozen':
            lay.freeze()
    return doc


# ───────────────────────────── what ezdxf says is drawn ─────────────────────────────

def scale_seg(s, k):
    t = s['t']
    if t == 'line':
        return {**s, 'a': [s['a'][0] * k, s['a'][1] * k], 'b': [s['b'][0] * k, s['b'][1] * k]}
    if t in ('arc', 'circle'):
        return {**s, 'c': [s['c'][0] * k, s['c'][1] * k], 'r': s['r'] * k}
    return {**s, 'pts': [[p[0] * k, p[1] * k] for p in s['pts']]}


def scale_info(info, k):
    out = dict(info)
    out['segments'] = [scale_seg(s, k) for s in info['segments']]
    if 'vertices' in info:
        out['vertices'] = [[v[0] * k, v[1] * k, v[2]] for v in info['vertices']]
    if 'bezier' in info:
        out['bezier'] = [[[p[0] * k, p[1] * k] for p in seg] for seg in info['bezier']]
    return out


def explode(e):
    """Every simple entity an entity stands for: an INSERT (with its MINSERT array) is exploded the way ezdxf does it."""
    if e.dxftype() == 'INSERT':
        for sub in e.multi_insert():
            for v in sub.virtual_entities():
                yield from explode(v)
    else:
        yield e


def expected_of(path):
    doc = ezdxf.readfile(path)
    code = doc.header.get('$INSUNITS', 0)
    k = 1.0
    if code:
        k = ezunits.conversion_factor(code, ezunits.IN)
    layers = {}
    for lay in doc.layers:
        layers[lay.dxf.name] = {'aci': int(lay.dxf.color), 'on': bool(lay.is_on()), 'frozen': bool(lay.is_frozen()),
                                'rgb': (list(lay.rgb) if lay.rgb else None)}
    ents = []
    for e in doc.modelspace():
        for v in explode(e):
            ents.append(scale_info(dxf_check.entity_info(v), k))
    return {'insunits': int(code) if code else None, 'scale': k, 'layers': layers, 'entities': ents}


def rounded(v):
    """The same data with every float rounded to 9 decimals (the file stays small)."""
    if isinstance(v, float):
        return round(v, 9)
    if isinstance(v, list):
        return [rounded(x) for x in v]
    if isinstance(v, dict):
        return {k: (round(x, 13) if k in ('a0', 'a1') and isinstance(x, float) else rounded(x)) for k, x in v.items()}
    return v


def put(name, doc_or_text):
    """Writes the fixture and records what ezdxf says it draws."""
    text = doc_or_text if isinstance(doc_or_text, str) else dump(doc_or_text)
    path = os.path.join(OUT, name)
    with open(path, 'w', newline='') as f:
        f.write(text)
    TEXTS[name] = text
    EXPECTED[name] = expected_of(path)
    return path


# ───────────────────────────── the fixtures ─────────────────────────────

def rounded_rect(x0, y0, x1, y1, r):
    """LWPOLYLINE points (x, y, 0, 0, bulge): a rectangle with quarter-circle corners, counter-clockwise."""
    b = math.tan(math.pi / 8)
    return [(x0 + r, y0, 0, 0, 0), (x1 - r, y0, 0, 0, b), (x1, y0 + r, 0, 0, 0), (x1, y1 - r, 0, 0, b),
            (x1 - r, y1, 0, 0, 0), (x0 + r, y1, 0, 0, b), (x0, y1 - r, 0, 0, 0), (x0, y0 + r, 0, 0, b)]


def basic():
    doc = new('R2000', 1, [('CUT', 1), ('MARK', 3), ('OFF', -5), ('FROZEN', 2, 'frozen'), ('WHITE', 7)])
    msp = doc.modelspace()
    cut = {'layer': 'CUT'}
    mark = {'layer': 'MARK'}
    msp.add_circle((5, 5), 2, dxfattribs=cut)
    msp.add_circle((20, 5), 0.25, dxfattribs=cut)
    msp.add_arc((35, 5), 3, 30, 120, dxfattribs=cut)
    msp.add_arc((50, 5), 2, 300, 60, dxfattribs=cut)  # crosses 0 degrees
    msp.add_arc((65, 5), 2, 10, 350, dxfattribs=cut)  # more than a half circle
    msp.add_arc((80, 5), 1, 0, 90, dxfattribs=cut)  # exact quadrant
    msp.add_arc((95, 5), 1, 180, 270, dxfattribs=cut)
    msp.add_line((0, 15), (10, 15), dxfattribs=mark)
    msp.add_lwpolyline(rounded_rect(20, 12, 30, 18, 1), format='xyseb', close=True, dxfattribs=mark)
    msp.add_lwpolyline([(40, 12, 0, 0, 0.5), (44, 12, 0, 0, -0.7), (48, 14, 0, 0, 0)], format='xyseb', dxfattribs=mark)
    msp.add_ellipse((15, 25), major_axis=(3, 0), ratio=0.5, dxfattribs=cut)
    msp.add_ellipse((30, 25), major_axis=(2, 1), ratio=0.4, start_param=0.5, end_param=4.0, dxfattribs=cut)
    msp.add_ellipse((45, 25), major_axis=(2, 0), ratio=1.0, dxfattribs=cut)  # a circle written as an ellipse
    msp.add_ellipse((60, 25), major_axis=(0, 2), ratio=1.0, start_param=0.5, end_param=2.0, dxfattribs=cut)
    msp.add_line((0, 40), (5, 40), dxfattribs={'layer': 'OFF'})
    msp.add_circle((10, 40), 1, dxfattribs={'layer': 'FROZEN'})
    msp.add_line((20, 40), (25, 40), dxfattribs={'layer': 'WHITE'})
    msp.add_line((40, 40), (45, 40), dxfattribs={'layer': 'GHOST'})  # layer not in the table
    msp.add_line((50, 40), (55, 40), dxfattribs={'layer': 'cut'})  # same layer, other spelling
    put('basic-r2000.dxf', doc)
    return doc


def truecolor():
    doc = new('R2010', 1, [])
    doc.layers.add('TRUE', color=1).rgb = (10, 20, 30)  # a layer with a 24-bit colour (group 420, DXF 2004 and later)
    doc.modelspace().add_line((0, 0), (5, 0), dxfattribs={'layer': 'TRUE'})
    put('truecolor-r2010.dxf', doc)


def basic_r12():
    doc = new('R12', None, [('CUT', 1), ('MARK', 3)])
    msp = doc.modelspace()
    msp.add_line((0, 0), (4, 0), dxfattribs={'layer': 'MARK'})
    msp.add_circle((10, 5), 1.5, dxfattribs={'layer': 'CUT'})
    msp.add_arc((20, 5), 2, 45, 225, dxfattribs={'layer': 'CUT'})
    msp.add_polyline2d([(30, 0, 0.5), (34, 0, 0), (34, 3, -0.3), (30, 3, 0)], format='xyb', close=True, dxfattribs={'layer': 'MARK'})
    msp.add_polyline2d([(40, 0), (44, 2), (46, 6)], dxfattribs={'layer': 'MARK'})
    put('basic-r12.dxf', doc)


def polylines():
    doc = new('R2000', 1, [('P', 1)])
    msp = doc.modelspace()
    at = {'layer': 'P'}
    msp.add_polyline2d([(0, 0, 0), (4, 0, 0.4142135623730951), (6, 2, 0), (6, 6, -0.5), (0, 6, 0)], format='xyb', close=True, dxfattribs=at)
    msp.add_polyline2d([(10, 0, 0.6), (14, 0, -0.9), (16, 3, 0)], format='xyb', dxfattribs=at)
    msp.add_lwpolyline([(20, 0, 0, 0, 0), (24, 0, 0, 0, 0), (24, 0, 0, 0, 0.5), (26, 3, 0, 0, 0)], format='xyseb', dxfattribs=at)  # repeated vertex
    msp.add_lwpolyline([(30, 0, 0, 0, 0), (34, 0, 0, 0, 0), (34, 4, 0, 0, 0), (30, 0, 0, 0, 0)], format='xyseb', close=True, dxfattribs=at)  # closed, last = first
    msp.add_lwpolyline([(40, 0, 0, 0, 1.0), (42, 0, 0, 0, 1.0)], format='xyseb', close=True, dxfattribs=at)  # a circle of two vertices
    msp.add_lwpolyline([(50, 0, 0, 0, 1e-6), (54, 0, 0, 0, 0), (54, 3, 0, 0, 0)], format="xyseb", dxfattribs=at)  # a very shallow arc
    msp.add_lwpolyline([(60, 0, 0, 0, 3.0), (62, 0, 0, 0, 0)], format='xyseb', dxfattribs=at)  # a bulge above 1: three quarters of a circle
    put('polylines.dxf', doc)


def splines():
    layers = [(f'S{i}', 1 + (i % 7)) for i in range(1, 16)]
    doc = new('R2000', 1, layers)
    msp = doc.modelspace()

    def at(i, dx=0.0):
        return {'layer': f'S{i}'}

    def shift(pts, dx):
        return [(x + dx, y) for x, y in pts]

    # 1 cubic, clamped uniform knots, two spans
    msp.add_open_spline(shift([(0, 0), (1, 2), (3, 3), (4, 0), (6, 1)], 0), degree=3, dxfattribs=at(1))
    # 2 cubic with a triple interior knot: a corner (C0) in the middle
    msp.add_open_spline(shift([(0, 0), (1, 2), (2, 3), (3, 0), (4, -2), (5, -1), (6, 1)], 10), degree=3,
                        knots=[0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], dxfattribs=at(2))
    # 3 quadratic
    msp.add_open_spline(shift([(0, 0), (1, 2), (2, 2), (3, 0), (4, 1), (5, 3)], 20), degree=2, dxfattribs=at(3))
    # 4 degree 1: a polyline
    msp.add_open_spline(shift([(0, 0), (2, 1), (3, 3), (5, 2)], 30), degree=1, dxfattribs=at(4))
    # 5 rational quadratic: a quarter circle of radius 2 (exact conic)
    w = math.sqrt(0.5)
    msp.add_rational_spline(shift([(2, 0), (2, 2), (0, 2)], 40), weights=[1, w, 1], degree=2, dxfattribs=at(5))
    # 6 rational cubic with unequal weights
    msp.add_rational_spline(shift([(0, 0), (1, 3), (3, 3), (4, 0)], 50), weights=[1, 2, 0.5, 1], degree=3, dxfattribs=at(6))
    # 7 degree 4, non-rational
    msp.add_open_spline(shift([(0, 0), (1, 2), (2, -1), (3, 2), (4, 0), (5, 2)], 60), degree=4, dxfattribs=at(7))
    # 8 fit points only (the spline CAD programs compute from them)
    msp.add_spline(fit_points=shift([(0, 0), (1, 2), (3, 3), (4, 0)], 70), dxfattribs=at(8))
    # 9 closed periodic cubic: unclamped uniform knots, the first three control points repeated at the end
    sq = [(0, 0), (2, 0), (2, 2), (0, 2)]
    ctrl = shift(sq + sq[:3], 80)
    s9 = msp.add_open_spline(ctrl, degree=3, knots=[float(i) for i in range(len(ctrl) + 4)], dxfattribs=at(9))
    s9.closed = True
    # 10 a full circle as a rational quadratic NURBS (9 control points, the textbook one), radius 1.5
    r = 1.5
    pts = [(r, 0), (r, r), (0, r), (-r, r), (-r, 0), (-r, -r), (0, -r), (r, -r), (r, 0)]
    ws = [1, w, 1, w, 1, w, 1, w, 1]
    msp.add_rational_spline(shift(pts, 92), weights=ws, degree=2, knots=[0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4], dxfattribs=at(10))
    # 11 a long smooth cubic: 40 control points on a wavy line
    wavy = [(i * 0.5, 2 * math.sin(i * 0.45)) for i in range(40)]
    msp.add_open_spline(shift(wavy, 100), degree=3, dxfattribs=at(11))
    # 12 fit points only, six of them in a loop
    msp.add_spline(fit_points=shift([(0, 0), (2, 1), (3, 3), (1, 4), (-1, 2), (0, 1)], 130), dxfattribs=at(12))
    # 13 closed cubic whose control polygon starts and ends on the same point (a closed clamped curve)
    msp.add_open_spline(shift([(0, 0), (3, 0), (3, 3), (0, 3), (0, 0)], 140), degree=3, dxfattribs=at(13))
    # 14 two fit points: a straight line
    msp.add_spline(fit_points=shift([(0, 0), (4, 1)], 150), dxfattribs=at(14))
    put('splines.dxf', doc)


def inserts():
    layers = [('CUT', 1), ('HOLES', 3), ('MARK', 5)]
    doc = new('R2000', 1, layers)
    msp = doc.modelspace()
    plate = doc.blocks.new('PLATE', base_point=(0, 0))
    plate.add_lwpolyline(rounded_rect(0, 0, 4, 4, 0.5), format='xyseb', close=True, dxfattribs={'layer': '0'})
    plate.add_circle((2, 2), 0.5, dxfattribs={'layer': 'HOLES'})
    plate.add_line((0, -1), (4, -1), dxfattribs={'layer': '0'})
    hole = doc.blocks.new('HOLE', base_point=(1, 1))
    hole.add_circle((1, 1), 0.25, dxfattribs={'layer': 'HOLES'})
    hole.add_arc((1, 1), 0.5, 0, 90, dxfattribs={'layer': '0'})
    hole.add_line((1, 1), (2, 1.5), dxfattribs={'layer': 'MARK'})
    nest = doc.blocks.new('NEST', base_point=(0, 0))
    nest.add_blockref('HOLE', (3, 0), dxfattribs={'rotation': 45, 'xscale': 2, 'yscale': 2, 'layer': '0'})
    nest.add_blockref('PLATE', (0, 5), dxfattribs={'xscale': 0.5, 'yscale': 0.5, 'layer': 'MARK'})
    nest.add_line((0, 0), (6, 0), dxfattribs={'layer': '0'})
    cut = {'layer': 'CUT'}
    msp.add_blockref('PLATE', (10, 10), dxfattribs=cut)
    msp.add_blockref('PLATE', (30, 10), dxfattribs={**cut, 'rotation': 30, 'xscale': 2, 'yscale': 2})
    msp.add_blockref('HOLE', (60, 10), dxfattribs={**cut, 'rotation': 90, 'xscale': -1, 'yscale': 1})  # a mirror
    msp.add_blockref('HOLE', (10, 40), dxfattribs={**cut, 'rotation': 20, 'xscale': 1.5, 'yscale': 1.5, 'row_count': 2, 'column_count': 3,
                                                  'row_spacing': 3, 'column_spacing': 4})
    msp.add_blockref('NEST', (50, 40), dxfattribs={**cut, 'rotation': 15})
    msp.add_blockref('PLATE', (90, 10), dxfattribs={**cut, 'xscale': 2, 'yscale': 1})  # unequal scale: arcs turn into ellipse pieces
    put('inserts.dxf', doc)


def units():
    for name, code, k in (('mm', 4, 1), ('cm', 5, 1), ('ft', 2, 1), ('m', 6, 1)):
        doc = new('R2000', code, [('U', 1)])
        msp = doc.modelspace()
        s = {'mm': 1, 'cm': 0.1, 'ft': 1 / 25.4 / 12, 'm': 0.001}[name]
        at = {'layer': 'U'}
        msp.add_lwpolyline([(0, 0), (100 * s, 0), (100 * s, 50 * s), (0, 50 * s)], close=True, dxfattribs=at)
        msp.add_circle((50 * s, 25 * s), 10 * s, dxfattribs=at)
        msp.add_arc((120 * s, 25 * s), 20 * s, 0, 180, dxfattribs=at)
        put(f'units-{name}.dxf', doc)


def unsupported():
    doc = new('R2000', 1, [('T', 2)])
    msp = doc.modelspace()
    at = {'layer': 'T'}
    msp.add_text('HELLO', dxfattribs={**at, 'insert': (0, 0), 'height': 1})
    msp.add_text('WORLD', dxfattribs={**at, 'insert': (0, 3), 'height': 1})
    msp.add_mtext('A paragraph', dxfattribs={**at, 'insert': (0, 6)})
    hatch = msp.add_hatch(color=2, dxfattribs=at)
    hatch.paths.add_polyline_path([(0, 0), (4, 0), (4, 4), (0, 4)], is_closed=True)
    msp.add_point((1, 1), dxfattribs=at)
    msp.add_solid([(0, 0), (1, 0), (1, 1), (0, 1)], dxfattribs=at)
    msp.add_3dface([(0, 0, 0), (1, 0, 0), (1, 1, 1), (0, 1, 1)], dxfattribs=at)
    msp.add_linear_dim(base=(0, -3), p1=(0, 0), p2=(5, 0), dxfattribs=at).render()
    put('unsupported-only.dxf', doc)


def extrusion():
    doc = new('R2000', 1, [('X', 1), ('Y', 3)])
    msp = doc.modelspace()
    m = {'layer': 'X', 'extrusion': (0, 0, -1)}
    msp.add_arc((5, 2), 2, 20, 100, dxfattribs=m)
    msp.add_circle((10, 3), 1, dxfattribs=m)
    msp.add_lwpolyline([(14, 0, 0, 0, 0.5), (18, 0, 0, 0, 0), (18, 4, 0, 0, -0.3)], format='xyseb', dxfattribs=m)
    msp.add_polyline2d([(24, 0, 0.5), (28, 0, 0), (28, 4, 0)], format='xyb', dxfattribs=m)
    msp.add_circle((40, 3), 1, dxfattribs={'layer': 'Y', 'extrusion': (0, 1, 0)})  # drawn on a tilted plane
    msp.add_line((0, 10), (4, 10), dxfattribs={'layer': 'Y'})
    put('extrusion.dxf', doc)


def chaining():
    layers = [(n, 1 + i) for i, n in enumerate(['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I1', 'I2', 'J', 'K'])]
    doc = new('R2000', 1, layers)
    msp = doc.modelspace()

    def ln(layer, a, b):
        msp.add_line(a, b, dxfattribs={'layer': layer})

    # A: a rectangle from four lines, corners off by up to 0.0002, one line drawn backwards
    ln('A', (0, 0), (10, 0))
    ln('A', (10.0001, 0.0001), (10, 6))
    ln('A', (0, 6), (10, 6.0002))
    ln('A', (0.0001, 6), (0, 0.0001))
    # B: line, arc, line that follow each other smoothly (open)
    ln('B', (20, 0), (24, 0))
    msp.add_arc((24, 2), 2, 270, 90, dxfattribs={'layer': 'B'})
    ln('B', (24, 4), (20, 4))
    # C: a rounded rectangle from four lines and four arcs (the arcs counter-clockwise, shuffled order)
    r = 1.0
    x0, y0, x1, y1 = 40, 0, 50, 6
    msp.add_arc((x1 - r, y0 + r), r, 270, 360, dxfattribs={'layer': 'C'})
    ln('C', (x0 + r, y0), (x1 - r, y0))
    msp.add_arc((x0 + r, y1 - r), r, 90, 180, dxfattribs={'layer': 'C'})
    ln('C', (x1, y0 + r), (x1, y1 - r))
    msp.add_arc((x1 - r, y1 - r), r, 0, 90, dxfattribs={'layer': 'C'})
    ln('C', (x1 - r, y1), (x0 + r, y1))
    msp.add_arc((x0 + r, y0 + r), r, 180, 270, dxfattribs={'layer': 'C'})
    ln('C', (x0, y1 - r), (x0, y0 + r))
    # D: two lines with a gap of 0.002 (more than the 0.0005 chaining tolerance): stay two paths
    ln('D', (60, 0), (64, 0))
    ln('D', (64.002, 0), (68, 0))
    # E: a circle drawn as four quarter arcs
    for a in (0, 90, 180, 270):
        msp.add_arc((80, 3), 2, a, a + 90, dxfattribs={'layer': 'E'})
    # F: a T junction: the straight way on wins, the branch stays alone
    ln('F', (100, 0), (105, 0))
    ln('F', (105, 0), (110, 0))
    ln('F', (105, 0), (105, 5))
    # G: an open polyline that ends where it starts
    msp.add_lwpolyline([(120, 0), (124, 0), (124, 4), (120, 0)], format='xy', dxfattribs={'layer': 'G'})
    # H: two closed squares touching at a corner: never chained together
    msp.add_lwpolyline([(140, 0), (144, 0), (144, 4), (140, 4)], format='xy', close=True, dxfattribs={'layer': 'H'})
    msp.add_lwpolyline([(144, 4), (148, 4), (148, 8), (144, 8)], format='xy', close=True, dxfattribs={'layer': 'H'})
    # I1 / I2: pieces that touch but sit on different layers: not chained
    ln('I1', (160, 0), (164, 0))
    ln('I2', (164, 0), (168, 0))
    # J: two squares touching at a corner, drawn as eight loose lines in mixed order and directions: a way that closes the
    # contour wins over the straight way on, so they stay two squares
    ln('J', (180, 0), (184, 0))
    ln('J', (184, 4), (188, 4))
    ln('J', (184, 0), (184, 4))
    ln('J', (188, 4), (188, 8))
    ln('J', (184, 4), (180, 4))
    ln('J', (188, 8), (184, 8))
    ln('J', (180, 4), (180, 0))
    ln('J', (184, 8), (184, 4))
    # K: a rectangle with a line that carries straight on through one of its corners: the rectangle closes, the extra line is alone
    ln('K', (210, 0), (200, 0))
    ln('K', (200, 0), (195, 0))
    ln('K', (200, 0), (200, 6))
    ln('K', (200, 6), (210, 6))
    ln('K', (210, 6), (210, 0))
    put('chaining.dxf', doc)


def pairs_of(text):
    lines = text.split('\n')
    return [(lines[k], lines[k + 1]) for k in range(0, len(lines) - 1, 2)]


def sections_of(pairs):
    """[(NAME, [(code, value), ...])] with each section's SECTION ... ENDSEC pairs."""
    out = []
    i = 0
    while i < len(pairs):
        if pairs[i][0].strip() == '0' and pairs[i][1].strip() == 'SECTION':
            j = i
            while j < len(pairs) and not (pairs[j][0].strip() == '0' and pairs[j][1].strip() == 'ENDSEC'):
                j += 1
            out.append((pairs[i + 1][1].strip(), pairs[i:j + 1]))
            i = j + 1
        else:
            i += 1
    return out


def put_copy(name, text, like, **override):
    """Writes damaged text that must read exactly like fixture `like` (so it shares that file's expected list)."""
    with open(os.path.join(OUT, name), 'w', newline='') as f:
        f.write(text)
    TEXTS[name] = text
    EXPECTED[name] = {'like': like, **override}


def messy(base_text):
    """Hand-damaged copies of basic-r2000.dxf: the reader must still get the same drawing from them."""
    like = 'basic-r2000.dxf'
    put_copy('messy-crlf.dxf', base_text.replace('\n', '\r\n'), like)
    put_copy('messy-no-final-newline.dxf', base_text.rstrip('\n'), like)
    pairs = pairs_of(base_text)
    keep = [sec for name, sec in sections_of(pairs) if name in ('TABLES', 'ENTITIES')]
    text = ''.join(f'{c}\n{v}\n' for sec in keep for c, v in sec) + '  0\nEOF\n'
    put_copy('messy-no-header.dxf', text, like, insunits=None, scale=1.0)
    # a comment, blank lines between pairs, codes padded and not, trailing spaces on names
    out = ['999\nwritten by a test\n']
    for n, (c, v) in enumerate(pairs):
        cc = c.strip()
        out.append(f'{cc if n % 3 else c}\n{v}{"  " if cc in ("8", "2") else ""}\n')
        if n % 50 == 7:
            out.append('\n')
    put_copy('messy-padded.dxf', ''.join(out), like)


def main():
    os.makedirs(OUT, exist_ok=True)
    basic()
    truecolor()
    basic_r12()
    polylines()
    splines()
    inserts()
    units()
    unsupported()
    extrusion()
    chaining()
    messy(TEXTS['basic-r2000.dxf'])
    with open(os.path.join(OUT, 'expected.json'), 'w') as f:
        json.dump(rounded(EXPECTED), f, sort_keys=True, separators=(',', ':'))
        f.write('\n')
    print('wrote %d fixtures to %s' % (len(TEXTS), OUT))


if __name__ == '__main__':
    main()
