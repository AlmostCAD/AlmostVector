#!/usr/bin/env python3
"""Independent reading of a PDF file's structure and content streams, for test/io-pdf.test.mjs.

Reads PDF bytes on stdin and prints what pikepdf (qpdf's library; not our code) finds, as JSON:

    { "pages": [ { "mediabox": [x0, y0, x1, y1],
                   "ops": [ [operator, [operand, ...]], ... ],                 # the page's content stream, parsed
                   "extgstate": { "G0": { "ca": 0.5, "CA": 1 }, ... },          # the graphics states the page names
                   "xobjects": { "T0": { "subtype": "Form", "bbox": [...], "group": { "S": "Transparency", "I": true, "K": false },
                                         "ops": [...], "extgstate": {...} } } } ],
      "info": { "Title": ..., "Producer": ..., "Creator": ..., "CreationDate": ... },
      "version": "1.7" }

Operands are numbers, names ("/G0" as "G0" with a leading slash), booleans, strings or lists of them. A content stream that cannot be
parsed (a stray token, an unterminated array) makes the script exit 3 with the message on stderr: that is what the test wants to
hear about. Run with:  python3 -I test/oracle/pdf_ops.py < file.pdf > ops.json
"""
import io
import json
import sys

import pikepdf


def plain(obj):
    """A pikepdf object as JSON-able data."""
    if isinstance(obj, pikepdf.Name):
        return str(obj)  # "/G0"
    if isinstance(obj, pikepdf.String):
        return {"string": str(obj)}
    if isinstance(obj, pikepdf.Array):
        return [plain(x) for x in obj]
    if isinstance(obj, pikepdf.Dictionary):
        return {str(k): plain(v) for k, v in obj.items()}
    if isinstance(obj, bool):
        return obj
    if isinstance(obj, (int, float)):
        return obj
    try:
        return float(obj)  # Integer, Real (and Decimal)
    except (TypeError, ValueError):
        pass
    try:
        return bool(obj)
    except Exception:
        return str(obj)


def number(obj):
    return float(obj)


def ops_of(stream_holder):
    out = []
    for instr in pikepdf.parse_content_stream(stream_holder):
        # an inline image or unparsed run would show up as pikepdf.ContentStreamInlineImage / UnparsedInstruction
        if not isinstance(instr, pikepdf.ContentStreamInstruction):
            raise ValueError("not an operator: %r" % (instr,))
        out.append([str(instr.operator), [plain(o) for o in instr.operands]])
    return out


def extgstate_of(resources):
    out = {}
    if resources is None or "/ExtGState" not in resources:
        return out
    for name, gs in resources.ExtGState.items():
        out[str(name)[1:]] = {k[1:]: plain(v) for k, v in gs.items() if k != "/Type"}
    return out


def xobjects_of(resources):
    out = {}
    if resources is None or "/XObject" not in resources:
        return out
    for name, xo in resources.XObject.items():
        entry = {"subtype": str(xo.get("/Subtype", ""))[1:]}
        if entry["subtype"] == "Form":
            entry["bbox"] = [number(v) for v in xo.BBox]
            if "/Group" in xo:
                entry["group"] = {k[1:]: plain(v) for k, v in xo.Group.items()}
            entry["ops"] = ops_of(xo)
            entry["extgstate"] = extgstate_of(xo.get("/Resources"))
        out[str(name)[1:]] = entry
    return out


def main():
    data = sys.stdin.buffer.read()
    try:
        pdf = pikepdf.open(io.BytesIO(data))
        pages = []
        for page in pdf.pages:
            res = page.get("/Resources")
            pages.append(
                {
                    "mediabox": [number(v) for v in page.MediaBox],
                    "ops": ops_of(page),
                    "extgstate": extgstate_of(res),
                    "xobjects": xobjects_of(res),
                }
            )
        info = {}
        if "/Info" in pdf.trailer:
            for k, v in pdf.trailer.Info.items():
                info[str(k)[1:]] = str(v)
        json.dump({"pages": pages, "info": info, "version": str(pdf.pdf_version)}, sys.stdout)
    except Exception as err:  # a file this reader cannot make sense of
        sys.stderr.write("%s: %s\n" % (type(err).__name__, err))
        sys.exit(3)


if __name__ == "__main__":
    main()
