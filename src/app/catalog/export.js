/**
 * File menu, part B: Place… and the Export submenu (SVG, DXF, PDF, PNG). They sit after Document Setup, orders from 300; the entries of
 * file.js keep their places. Every one opens a dialog (the Save dialog of the host, at the least), so none of them needs a selection.
 * The work is in src/app/place.js and src/app/dialogs/export.js.
 */
import { placeFile } from '../place.js';
import { exportSvg, exportDxf, exportPdf, exportPng } from '../dialogs/export.js';

export default {
  menu: 'file',
  entries: [
    { id: 'file.place', label: 'Place…', shortcut: 'Ctrl+Shift+P', group: 'export', order: 300, run: (app) => placeFile(app) },
    { id: 'file.exportSvg', label: 'Export SVG…', group: 'export', sub: 'Export', order: 310, run: (app) => exportSvg(app) },
    { id: 'file.exportDxf', label: 'Export DXF…', group: 'export', sub: 'Export', order: 320, run: (app) => exportDxf(app) },
    { id: 'file.exportPdf', label: 'Export PDF…', group: 'export', sub: 'Export', order: 330, run: (app) => exportPdf(app) },
    { id: 'file.exportPng', label: 'Export PNG…', group: 'export', sub: 'Export', order: 340, run: (app) => exportPng(app) },
  ],
};
