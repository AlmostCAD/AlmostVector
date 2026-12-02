# Attribution

Code and ideas AlmostVector uses or adapts from others, with their licences.

**Licences.** What ships may only use MIT, Apache-2.0, BSD (including 0BSD), ISC, Zlib, Boost (BSL-1.0), Unlicense or CC0 code. The build enforces this list (`tools/notices.mjs`) and fails on anything else.

## Libraries shipped in the app
The build writes the complete list itself, with every license text, from the bundle's own file list: `dist/third-party-licenses.txt` (`build.mjs`, `tools/notices.mjs`; Help > About AlmostVector > Open-Source Licenses shows it, and it is inside `app.asar`). The build fails when a bundled package has no license file or a license that is not on the list above. This table says who they are and what they are for: the four chosen on purpose first, then what they bring along (15 packages in `dist/app.js` in all; `fast-xml-builder`, also brought by fast-xml-parser, is not used by us and is left out of the bundle, so it is not listed).

| Library | Licence | Used for |
|---|---|---|
| immer | MIT | immutable document and undo snapshots |
| path-bool (Adam Platkevič) | MIT | Pathfinder boolean operations |
| @cantoo/pdf-lib (fork of pdf-lib) | MIT | PDF export |
| fast-xml-parser | MIT | reading SVG files |
| culori | MIT | colour conversion inside @cantoo/pdf-lib |
| fflate | MIT | compression and PNG handling inside @cantoo/pdf-lib |
| node-html-better-parser, html-entities | MIT | the small HTML / SVG parser inside @cantoo/pdf-lib |
| tslib | 0BSD | TypeScript helper functions used by @cantoo/pdf-lib (0BSD is the "BSD Zero Clause" license: the ISC text without the notice condition, counted with BSD in the list above) |
| @nodable/entities, is-unsafe, path-expression-matcher, strnum, anynum, xml-naming | MIT | brought in by fast-xml-parser (entities, safe names and numbers, path matching) |
| resedit, pe-library (bundled into the installer's patch-exe.cjs) | MIT | setting the exe's name and icon at install; their texts travel in the kit as `THIRD-PARTY-NOTICES.txt` (`tools/pack-win.mjs`) |

`@nodable/entities` is the one package whose download carries no license file (its package.json says `"license": "MIT"` and its README says MIT). The build uses the LICENSE of its own repository, https://github.com/nodable/val-parsers, kept in `tools/license-texts/nodable-entities.LICENSE`, and says so in the notices file.

## Works used that are not npm packages (their notices are in the shipped file)
`tools/notices.mjs` (`EXTRAS`) writes these into `dist/third-party-licenses.txt` after the packages, from `tools/license-texts/`, so this file and the shipped file name the same works.

| Work | Licence | Used for |
|---|---|---|
| cavalier_contours (jbuckmccready, Rust) | MIT OR Apache-2.0 | the method of the Offset Path command, ported to JavaScript (`src/core/geom/offset.js`; details under "Algorithms and ports" below). Texts: `tools/license-texts/cavalier_contours.LICENSE-MIT`, `tools/license-texts/apache-2.0.LICENSE` |
| ezdxf (Manfred Moitzi, Python) | MIT | the standard DXF colour table in `src/data/dxf.json` (entries 1-249 were read from it by `test/oracle/make_dxf_json.py`). Text: `tools/license-texts/ezdxf.LICENSE` |

## Test-only tools (never shipped)
| Tool | Licence | Used for |
|---|---|---|
| paper.js | MIT | boolean-operation cross-check |
| canvaskit-wasm (Skia) | BSD-3-Clause | PathOps cross-check |
| clipper2-js | BSL-1.0 | polygon boolean / offset cross-check |
| @resvg/resvg-js | MPL-2.0 | SVG rendering cross-check |
| ezdxf (Python) | MIT | DXF read-back and audit |
| pdfjs-dist (pdf.js, Mozilla) | Apache-2.0 | reading the PDF files the writer makes: page boxes, graphics state, paint operations |
| pikepdf (Python, on qpdf) | MPL-2.0 | strict parse of the PDF content streams the writer makes |
| qpdf | Apache-2.0 | `qpdf --check` on PDF files (an external program the tests run) |
| poppler-utils (`pdftoppm`, `pdfinfo`) | GPL-2.0-or-later | an external program the PDF tests run when it is installed, to draw the page and read its size; never linked, never shipped, the tests skip without it |
| fontTools (Python) | MIT | `svgLib.path.parse_path`, the reference for SVG path data |
| matplotlib, Pillow (Python) | matplotlib licence (PSF-based), MIT-CMU | used once by `test/oracle/make_svg_json.py` to write the 148 CSS colour names into `src/data/svg.json`; not used at run time |

## Code adapted from the AlmostCAD suite's own projects
- AlmostPDF (same suite, same author): Electron shell, host bridge, theme, packaging and installer patterns.

## Algorithms and ports
(add one line per port or closely followed published algorithm: name, source, licence)
- Least-squares cubic fitting with Newton reparameterisation (Pencil `src/core/geom/fit.js`, refit in `path.deleteAnchors`): P. J. Schneider, "An Algorithm for Automatically Fitting Digitized Curves", Graphics Gems, Academic Press, 1990. Written from the published description, no code copied; a published method, no licence involved.
- Circular arc as cubic Beziers (`src/core/geom/arc.js` arcToCubics): handle length 4/3 tan(phi/4) r, as in T. Dokken, M. Daehlen, T. Lyche, K. Moerken, "Good approximation of circles by curvature-continuous Bezier curves", Computer Aided Geometric Design 7, 1990. A textbook formula, no code used.
- Cubic to lines and arcs (`src/core/geom/biarc.js`): the classic biarc (two arcs with a common tangent through two points with given end tangents), see K. M. Bolton, "Biarc curves", Computer-Aided Design 7, 1975. Own implementation, no code used.
- Circle recognition (`src/core/geom/arcfit.js`): algebraic least-squares circle fit of I. Kasa, "A circle fitting procedure and its error analysis", IEEE Trans. Instrumentation and Measurement 25, 1976, in the centred form of R. Bullock, "Least-Squares Circle Fit" (2006 note), refined by Gauss-Newton on the true distances. Own implementation, no code used.
- Bulge arcs (b = tan(sweep / 4), the arc representation of the whole document): the LWPOLYLINE bulge convention of the published DXF file-format reference. A file-format description only.
- Elliptical arc to cubics (`src/core/io/svg-import.js`, `ellipseArcCubics`): endpoint-to-centre conversion and the scaling of radii that are too small, from the W3C's "SVG 1.1 (Second Edition), Implementation Notes", sections F.6.5 and F.6.6. A published method; own implementation, no code used.
- CSS colour names (`src/data/svg.json`): the 148 names of the W3C's CSS Color Module list; values taken from matplotlib's CSS4 table and checked against Pillow's by `test/oracle/make_svg_json.py`. Facts, no licence involved.
- DXF colour table (`src/data/dxf.json`, `aci`): the standard DXF colour index (ACI); entries 1-249 read from ezdxf (MIT) by `test/oracle/make_dxf_json.py`, entries 250-255 the published greys.
- B-spline to Bezier pieces (`src/core/io/dxf-import.js`): knot insertion / blossoming, W. Boehm, "Inserting new knots into B-spline curves", Computer-Aided Design 12(4), 1980, and L. Piegl and W. Tiller, "The NURBS Book", 2nd ed., Springer 1997, chapter 5 (knot insertion and refinement); the interpolating spline for fit points, chapter 9. Written from the published descriptions, no code copied.
- DXF R2000 file skeleton (`src/core/io/dxf-export.js`, handles, tables, classes, objects of an LWPOLYLINE file): the structure that ezdxf (MIT) writes and reads, checked against ezdxf's strict reader and auditor in the tests; own implementation, no code copied. The DXF format itself: the published DXF reference.
- PDF content (`src/core/io/pdf-export.js`): ISO 32000-1 (PDF 1.7) path, colour and transparency-group operators, written as raw content streams; arcs as cubics by `arcToCubics` (above). The file container is written by @cantoo/pdf-lib (above).
- Offset Path (`src/core/geom/offset.js`): a JavaScript port of the method of cavalier_contours (jbuckmccready, Rust, MIT OR Apache-2.0, https://github.com/jbuckmccready/cavalier_contours) for polylines of lines and bulge arcs: offset every segment by itself, close the gaps to get the raw offset curve, cut that curve at its self-intersections, keep the slices that lie at the offset distance from the original outline, stitch the kept slices into closed loops. The Rust source (`pline_offset.rs`) was read as the reference and the method written again for our own subpath form (closed and open outlines, compound regions, round / miter / bevel joins as SVG names them); no code was copied. Ours alone: the miter and bevel joins and their two-sided validity test, the round caps of open paths, the final check against the definition of an offset, and the fallback that builds the offset from strips and wedges united by path-bool. Treated as a derived work for attribution; the licence texts are in that repository (LICENSE-MIT, LICENSE-APACHE).
- Offset area oracle (`test/offset.test.mjs`): the Steiner formula for the area of a parallel body (area + perimeter x d + the corner terms), a textbook result (J. Steiner, 1840); used only to check results, nothing shipped.
