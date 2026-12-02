#!/usr/bin/env python3
"""An independent reading of a PNG for the export flows (Pillow, not our code): prints JSON about the picture.

    python3 -I e2e/helpers/png_check.py picture.png [x,y ...]

Prints { "ok": true, "format", "size": [w, h], "mode", "dpi": [x, y] | null, "phys": pixels per metre from the pHYs chunk | null,
         "opaque": pixels with alpha above zero, "pixels": [[r, g, b, a], ...] for each x,y given (x to the right, y down) }
or { "ok": false, "error": "..." } when Pillow cannot read the file (a truncated or damaged picture). Needs Pillow (pip install pillow).
Lives in e2e/helpers so that e2e/run_all.sh (which runs e2e/*.mjs) does not take it for a flow.
"""
import json
import struct
import sys

from PIL import Image


def phys_chunk(data):
    """The pixels per metre of the pHYs chunk, read from the bytes themselves ((x, y, unit) or None)."""
    at = 8
    while at + 12 <= len(data):
        (n,) = struct.unpack('>I', data[at:at + 4])
        kind = data[at + 4:at + 8]
        if kind == b'pHYs' and n == 9:
            x, y, unit = struct.unpack('>IIB', data[at + 8:at + 17])
            return [x, y, unit]
        at += 12 + n
    return None


def main():
    path = sys.argv[1]
    try:
        with open(path, 'rb') as f:
            raw = f.read()
        im = Image.open(path)
        im.load()
        rgba = im.convert('RGBA')
        dpi = im.info.get('dpi')
        out = {
            'ok': True,
            'format': im.format,
            'size': list(im.size),
            'mode': im.mode,
            'dpi': [float(dpi[0]), float(dpi[1])] if dpi else None,
            'phys': phys_chunk(raw),
            'opaque': sum(1 for a in rgba.getchannel('A').getdata() if a > 0),
            'pixels': [list(rgba.getpixel(tuple(int(v) for v in a.split(',')))) for a in sys.argv[2:]],
        }
    except Exception as err:  # a damaged picture is an answer, not a crash
        out = {'ok': False, 'error': str(err)}
    print(json.dumps(out))


main()
