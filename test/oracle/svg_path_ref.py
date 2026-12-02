#!/usr/bin/env python3
"""Independent reading of SVG path data, for test/io-svg.test.mjs.

Reads a JSON list of path-data strings on stdin and prints, for each one, what fontTools' SVG path parser
(fontTools.svgLib.path.parse_path, an adaptation of the svg.path library; not our code) makes of it:

    [{ "ok": true,  "subpaths": [{ "closed": bool, "start": [x, y], "segs": [seg, ...] }, ...] },
     { "ok": false, "error": "..." }, ...]

    seg = { "t": "line", "a": [x, y], "b": [x, y] }
        | { "t": "cubic", "p0": [x, y], "c1": [x, y], "c2": [x, y], "p": [x, y] }       (quadratics are raised to cubics)

Elliptical arcs come as cubics, one every 90 degrees (fontTools' own conversion, after Blink's); the arcs of that conversion
stray from the true curve by up to 2.7e-4 of the radius, which the test allows for. Coordinates are the file's own (user units).
fontTools raises on damaged data (it does not keep what came before the damage): those paths are { "ok": false }.

Run with:  python3 -I test/oracle/svg_path_ref.py < paths.json > refs.json
"""
import json
import sys

from fontTools.svgLib.path import parse_path


class RecordingPen:
    """A fontTools pen that writes down what it is told."""

    def __init__(self):
        self.subpaths = []
        self.cur = None
        self.pos = None

    def moveTo(self, p):
        self.cur = {"closed": False, "start": [p[0], p[1]], "segs": []}
        self.subpaths.append(self.cur)
        self.pos = (p[0], p[1])

    def lineTo(self, p):
        self.cur["segs"].append({"t": "line", "a": list(self.pos), "b": [p[0], p[1]]})
        self.pos = (p[0], p[1])

    def curveTo(self, c1, c2, p):
        self.cur["segs"].append({"t": "cubic", "p0": list(self.pos), "c1": list(c1), "c2": list(c2), "p": list(p)})
        self.pos = (p[0], p[1])

    def qCurveTo(self, q, p):
        # a quadratic raised to a cubic: the textbook identity c1 = p0 + 2/3 (q - p0), c2 = p + 2/3 (q - p)
        p0 = self.pos
        c1 = [p0[0] + 2.0 / 3.0 * (q[0] - p0[0]), p0[1] + 2.0 / 3.0 * (q[1] - p0[1])]
        c2 = [p[0] + 2.0 / 3.0 * (q[0] - p[0]), p[1] + 2.0 / 3.0 * (q[1] - p[1])]
        self.cur["segs"].append({"t": "cubic", "p0": list(p0), "c1": c1, "c2": c2, "p": list(p)})
        self.pos = (p[0], p[1])

    def closePath(self):
        self.cur["closed"] = True

    def endPath(self):
        pass


def read(d):
    pen = RecordingPen()
    try:
        parse_path(d, pen)
    except Exception as err:  # fontTools raises ValueError / IndexError on damaged data
        return {"ok": False, "error": "%s: %s" % (type(err).__name__, err)}
    return {"ok": True, "subpaths": pen.subpaths}


if __name__ == "__main__":
    paths = json.load(sys.stdin)
    json.dump([read(d) for d in paths], sys.stdout)
