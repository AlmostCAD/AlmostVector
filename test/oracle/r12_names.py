#!/usr/bin/env python3
"""Oracle for the layer names of a R12 (AC1009) DXF: the rules other DXF programs hold R12 files to, as ezdxf writes them
down in its R12 name translator (31 characters at most; the letters A-Z, the digits, $ _ - ; capitals do not matter).

Reads a JSON list of names on stdin and prints the JSON list of the names that ezdxf would have to change (compared with
capitals ignored). An empty list means every name is a legal R12 name. Run with:  python3 -I test/oracle/r12_names.py
"""
import json
import sys

from ezdxf.r12strict import R12NameTranslator

names = json.load(sys.stdin)
bad = []
for name in names:
    # a fresh translator for each name: uniqueness among the names is checked by the caller
    if R12NameTranslator().translate(name) != name.upper():
        bad.append(name)
json.dump(bad, sys.stdout)
