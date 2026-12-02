# AlmostVector

The vector drawing program of the AlmostCAD suite, made for the shop: pen, shapes, layers, path operations and offsets,
and arcs that stay true arcs from the drawing to the DXF. A hole goes out as one circle and a rounded corner as one arc.

AlmostVector is not installed on its own: it is the AlmostVector tab of AlmostCAD, and AlmostCAD's installer carries it.
To install, use the installer on the AlmostCAD repository's **Releases** page.

## Working on it

You need Git and Node.js 22. AlmostCAD's build compiles this repository from a folder beside it, so clone the
repositories side by side (see AlmostCAD's README):

```
git clone https://github.com/AlmostCAD/AlmostCAD.git
git clone https://github.com/AlmostCAD/AlmostPDF.git
git clone https://github.com/AlmostCAD/AlmostVector.git
```

To run AlmostVector in a window of its own while working on it:

```
cd AlmostVector
npm ci
npm start
```

## Tests

- `node --test test/*.test.mjs` runs the unit tests.
- `node build.mjs`, then the `e2e/editor-*.mjs` flows drive the page in a browser (they need Playwright's Chromium).
- The DXF checks use Python 3 with ezdxf 1.4.4: `python3 test/oracle/dxf_check.py <file>`.

## License

The source code is licensed under MIT OR Apache-2.0: either of

- the MIT license ([LICENSE-MIT](LICENSE-MIT)), or
- the Apache License, Version 2.0 ([LICENSE-APACHE](LICENSE-APACHE))

at your option. Copyright (c) 2026 AlmostWorks.

The names AlmostCAD, AlmostPDF and AlmostVector, their logos and the application icons are not covered by these licenses:
all rights in them are reserved. A fork has to use its own name, logo and icon; see [TRADEMARKS.md](TRADEMARKS.md).

The open-source packages and other works inside the program keep their own licenses. The build writes their notices to
`dist/third-party-licenses.txt`, and Help > About AlmostVector > Open-Source Licenses shows them; [NOTICE](NOTICE) and
[ATTRIBUTION.md](ATTRIBUTION.md) say who they are.
