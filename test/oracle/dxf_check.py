#!/usr/bin/env python3
"""DXF oracle for the AlmostVector tests: reads DXF files with ezdxf (MIT) and prints what is in them as JSON.

    python3 -I test/oracle/dxf_check.py file1.dxf [file2.dxf ...]

Prints one JSON object { "<file>": info } where info has
  ok            the file was read by the strict ezdxf reader
  error         why not (when ok is false)
  version       $ACADVER as ezdxf sees it ("AC1009" = R12, "AC1015" = R2000)
  insunits      $INSUNITS read straight from the file text (not through ezdxf), null when absent
  measurement   $MEASUREMENT, the same way
  extmin extmax $EXTMIN / $EXTMAX (x, y), the same way
  audit_errors  messages of ezdxf's auditor (an empty list = clean)
  audit_fixes   messages of repairs the auditor made (an empty list = nothing needed repairing)
  layers        names in the LAYER table
  entities      model space, in file order: { type, layer, closed?, vertices?, segments }
                segments = what the entity draws, as ezdxf itself reads it:
                  { t: "line", a: [x, y], b: [x, y] }
                  { t: "arc", c: [x, y], r, a0, a1 }       degrees, counter-clockwise from a0 to a1
                  { t: "circle", c: [x, y], r }
                  { t: "poly", pts: [[x, y], ...] }         spline / ellipse / anything else, flattened to `flat` inches
Polylines are broken into lines and arcs by ezdxf's own bulge formulas (virtual_entities). An entity whose extrusion is not
(0, 0, 1) is flattened in world coordinates (ezdxf applies the OCS), never read as raw arc numbers. A SPLINE is evaluated by
ezdxf's construction_tool() over its valid parameter range; a non-rational clamped spline of degree 1..3 also lists its Bezier
pieces ("bezier": [[[x, y], ...], ...]), which is what the importer must reproduce exactly.
This file is an oracle: the tests never change it to make a result come out right.
"""
import json
import math
import sys

import ezdxf
from ezdxf import path as ezpath

FLAT = 1e-5


def raw_header(path):
    """Header variables read from the file text itself: { "$INSUNITS": [(70, "1")], ... }."""
    with open(path, 'rb') as f:
        text = f.read().decode('latin-1')
    lines = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    pairs = []
    for i in range(0, len(lines) - 1, 2):
        pairs.append((lines[i].strip(), lines[i + 1].strip()))
    out = {}
    i = 0
    n = len(pairs)
    while i < n and not (pairs[i] == ('0', 'SECTION') and i + 1 < n and pairs[i + 1] == ('2', 'HEADER')):
        i += 1
    i += 2
    cur = None
    while i < n and pairs[i] != ('0', 'ENDSEC'):
        code, val = pairs[i]
        if code == '9':
            cur = val
            out[cur] = []
        elif cur is not None:
            out[cur].append((code, val))
        i += 1
    return out


def header_num(h, name, code='70'):
    for c, v in h.get(name, []):
        if c == code:
            try:
                return int(v)
            except ValueError:
                return None
    return None


def header_xy(h, name):
    x = y = None
    for c, v in h.get(name, []):
        if c == '10':
            x = float(v)
        if c == '20':
            y = float(v)
    return None if x is None or y is None else [x, y]


def xy(v):
    return [float(v[0]), float(v[1])]


def default_extrusion(e):
    """True when the entity lives in the world XY plane (extrusion (0, 0, 1) or not given)."""
    if not e.dxf.hasattr('extrusion'):
        return True
    x, y, z = e.dxf.extrusion
    return abs(x) < 1e-12 and abs(y) < 1e-12 and z > 0


def segs_of_simple(e):
    t = e.dxftype()
    if t in ('ARC', 'CIRCLE') and not default_extrusion(e):
        return None
    if t == 'LINE':
        return [{'t': 'line', 'a': xy(e.dxf.start), 'b': xy(e.dxf.end)}]
    if t == 'ARC':
        return [{'t': 'arc', 'c': xy(e.dxf.center), 'r': float(e.dxf.radius), 'a0': float(e.dxf.start_angle), 'a1': float(e.dxf.end_angle)}]
    if t == 'CIRCLE':
        return [{'t': 'circle', 'c': xy(e.dxf.center), 'r': float(e.dxf.radius)}]
    return None


def spline_info(e, info):
    """A SPLINE the way ezdxf evaluates it (construction_tool), on the valid parameter range only."""
    try:
        tool = e.construction_tool()
        lo = tool.knots()[tool.order - 1]
        hi = tool.knots()[len(tool.control_points)]
        if tool.is_clamped:
            pts = [xy(v) for v in tool.flattening(FLAT)]
        else:  # unclamped (periodic) knots: ezdxf's flattening walks outside the valid range, so sample the range itself
            n = 800
            pts = [xy(tool.point(lo + (hi - lo) * i / n)) for i in range(n + 1)]
        info['segments'] = [{'t': 'poly', 'pts': pts}]
        info['closed'] = bool(abs(pts[0][0] - pts[-1][0]) < 1e-9 and abs(pts[0][1] - pts[-1][1]) < 1e-9)
        info['degree'] = int(tool.degree)
        info['rational'] = bool(tool.is_rational)
        info['clamped'] = bool(tool.is_clamped)
        info['control_points'] = len(tool.control_points)
        if not tool.is_rational and tool.degree <= 3 and tool.is_clamped:
            info['bezier'] = [[xy(p) for p in seg] for seg in tool.bezier_decomposition()]
    except Exception as exc:
        info['segments'] = []
        info['error'] = str(exc)
    return info


def entity_info(e):
    t = e.dxftype()
    info = {'type': t, 'layer': e.dxf.layer}
    simple = segs_of_simple(e)
    if simple is not None:
        info['segments'] = simple
        return info
    if t == 'SPLINE':
        return spline_info(e, info)
    if t in ('ARC', 'CIRCLE'):  # only reached for an extrusion other than (0, 0, 1): ezdxf flattens it in world coordinates
        info['segments'] = [{'t': 'poly', 'pts': [xy(v) for v in e.flattening(FLAT)]}]
        return info
    if t == 'ELLIPSE':  # the exact ellipse (ezdxf's path conversion approximates it with four cubics, 3e-4 of the radius off)
        info['segments'] = [{'t': 'poly', 'pts': [xy(v) for v in e.construction_tool().flattening(FLAT)]}]
        return info
    if t in ('LWPOLYLINE', 'POLYLINE') and not default_extrusion(e):
        segs = []
        for v in e.virtual_entities():  # lines come out in world coordinates, arcs keep their extrusion
            if v.dxftype() == 'LINE':
                segs.append({'t': 'line', 'a': xy(v.dxf.start), 'b': xy(v.dxf.end)})
            else:
                segs.append({'t': 'poly', 'pts': [xy(q) for q in v.flattening(FLAT)]})
        info['segments'] = segs
        info['closed'] = bool(e.closed if t == 'LWPOLYLINE' else e.is_closed)
        return info
    if t in ('LWPOLYLINE', 'POLYLINE'):
        if t == 'LWPOLYLINE':
            info['closed'] = bool(e.closed)
            info['vertices'] = [[float(p[0]), float(p[1]), float(p[4])] for p in e.get_points('xyseb')]
        else:
            info['closed'] = bool(e.is_closed)
            info['vertices'] = [[float(v.dxf.location[0]), float(v.dxf.location[1]), float(v.dxf.bulge)] for v in e.vertices]
        segs = []
        for v in e.virtual_entities():
            s = segs_of_simple(v)
            if s is None:
                return {**info, 'segments': [], 'error': 'virtual entity ' + v.dxftype()}
            segs.extend(s)
        info['segments'] = segs
        return info
    try:
        p = ezpath.make_path(e)
        pts = [xy(v) for v in p.flattening(FLAT)]
        info['segments'] = [{'t': 'poly', 'pts': pts}]
        info['closed'] = bool(p.is_closed)
    except Exception as exc:  # unsupported entity type: just report the type
        info['segments'] = []
        info['error'] = str(exc)
    return info


def check(path):
    info = {'ok': False, 'error': None, 'version': None, 'insunits': None, 'measurement': None, 'extmin': None, 'extmax': None,
            'audit_errors': [], 'audit_fixes': [], 'layers': [], 'entities': []}
    try:
        h = raw_header(path)
        info['insunits'] = header_num(h, '$INSUNITS')
        info['measurement'] = header_num(h, '$MEASUREMENT')
        info['extmin'] = header_xy(h, '$EXTMIN')
        info['extmax'] = header_xy(h, '$EXTMAX')
    except Exception as exc:
        info['error'] = 'header: %s' % exc
    try:
        doc = ezdxf.readfile(path)
    except Exception as exc:
        info['error'] = '%s: %s' % (type(exc).__name__, exc)
        return info
    info['ok'] = True
    info['version'] = doc.dxfversion
    try:
        aud = doc.audit()
        info['audit_errors'] = [str(m.message) for m in aud.errors]
        info['audit_fixes'] = [str(m.message) for m in aud.fixes]
    except Exception as exc:
        info['audit_errors'] = ['audit crashed: %s' % exc]
    info['layers'] = [l.dxf.name for l in doc.layers]
    for e in doc.modelspace():
        info['entities'].append(entity_info(e))
    return info


def main(argv):
    out = {}
    for f in argv:
        out[f] = check(f)
    json.dump(out, sys.stdout)
    sys.stdout.write('\n')


if __name__ == '__main__':
    main(sys.argv[1:])
