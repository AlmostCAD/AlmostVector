// File > Export (part B): SVG, DXF, PDF and PNG through the real File menu, the real dialogs, the keys and the mouse. Every file the page
// writes (to the fake desktop bridge's "disk", e2e/helpers/fakehost.mjs) is then read by something that is not our code: the DXF by
// ezdxf (test/oracle/dxf_check.py), the PDF by qpdf, pikepdf and poppler, the PNG by Pillow, the SVG by the program's own reader. The
// flow also shows what an export is NOT: a Save (the drawing stays unsaved, the title and the undo history do not move).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor, check, noErrors, shotBoth, poly } from './helpers/editor.mjs';
import { ROOT } from './lib.mjs';
import { serializeDoc } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath, itemBounds } from '../src/core/doc/model.js';
import { openSVGAsDoc } from '../src/core/io/svg-import.js';

/** The objects of an exported SVG as the program reads them back: the layers of the drawing it makes, flattened. */
const readBack = (svgText) => {
  const r = openSVGAsDoc(svgText);
  return r.doc ? r.doc.layers.flatMap((l) => l.items) : [];
};

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const within = (a, b, eps = 1e-3) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
const fmt = (b) => `[${b.map((v) => Math.round(v * 10000) / 10000).join(', ')}]`;

const OUT = path.join(ROOT, 'scratch', 'export-check');
fs.mkdirSync(OUT, { recursive: true });
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
const dxfInfo = (file) => {
  const r = run('python3', ['-I', path.join(ROOT, 'test/oracle/dxf_check.py'), file]);
  if (r.status !== 0) throw new Error(`FAIL: dxf_check.py: ${r.stderr}`);
  return JSON.parse(r.stdout)[file];
};
const pngInfo = (file, ...points) => {
  const r = run('python3', ['-I', path.join(ROOT, 'e2e/helpers/png_check.py'), file, ...points.map((p) => p.join(','))]);
  if (r.status !== 0) throw new Error(`FAIL: png_check.py: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
const pdfOps = (file) => {
  const r = run('python3', ['-I', path.join(ROOT, 'test/oracle/pdf_ops.py')], { input: fs.readFileSync(file) });
  if (r.status !== 0) throw new Error(`FAIL: pdf_ops.py: ${r.stderr}`);
  return JSON.parse(r.stdout);
};

// ───────────── the drawing to export, and a drawing with three artboards on the "disk" ─────────────
const style = (fill) => ({ fill: fill ? { color: fill } : null, stroke: { color: '#222222', width: 1 / 72 } });
const PLATE = { type: 'path', name: 'Plate', shape: { kind: 'rect', cx: 4, cy: 3, w: 6, h: 4, r: 0.5, rot: 0 }, style: style('#e2574a') }; // [1, 1, 7, 5], rounded corners
const HOLE = { type: 'path', name: 'Hole', shape: { kind: 'ellipse', cx: 4, cy: 3, rx: 0.75, ry: 0.75, rot: 0 }, style: style(null) };
const BRACE = poly([[8, 1], [9, 2], [10, 1]]); // open
const CURVE = { type: 'path', name: 'Curve', subpaths: [{ closed: false, start: [8, 4], segs: [{ k: 'C', c1: [8.5, 6], c2: [9.5, 2], p: [10, 4] }] }], style: style(null) }; // open, a cubic
const GAPPED = poly([[1, 6], [3, 6], [3, 8], [1, 8], [1, 6.004]]); // a square that stops 0.004" short of closing
const RED = [226, 87, 74, 255];
const BLUE = [74, 144, 226, 255];

const sheets = createDoc({ w: 11, h: 8.5, name: 'Sheet 1' });
sheets.artboards.push({ id: 'ab2', name: 'Sheet 2', x: 20, y: 0, w: 8, h: 6 }, { id: 'ab3', name: 'Empty', x: 40, y: 0, w: 4, h: 4 });
sheets.layers[0].items.push(
  { ...makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 4, h: 3, r: 0, rot: 0 }, { fill: { color: '#e2574a' }, stroke: { color: '#222222', width: 1 / 72 } }), id: 'p2', name: 'Plate' },
  { ...makeShapePath({ kind: 'rect', cx: 24, cy: 3, w: 4, h: 2, r: 0, rot: 0 }, { fill: { color: '#4a90e2' }, stroke: { color: '#222222', width: 1 / 72 } }), id: 'p3', name: 'Cover' },
);
sheets.nextId = 10;
const SHEETS = 'C:\\Jobs\\sheets.jdv';

const ed = await startEditor({ fakeHost: { files: { [SHEETS]: serializeDoc(sheets) } } });
const { page, errors, host } = ed;

async function until(pred, what, ms = 6000) {
  const t0 = Date.now();
  for (;;) {
    const st = await ed.state();
    if (pred(st)) return st;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what} (title "${st.title}", dirty ${st.dirty}, steps ${st.steps})`);
    await page.waitForTimeout(40);
  }
}
const waitHost = async (read, pred, what, ms = 8000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await read();
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what}: ${JSON.stringify(v).slice(0, 300)}`);
    await page.waitForTimeout(40);
  }
};
const calls = async (name) => (await host.log()).filter((c) => c.call === name);
const toastTexts = async () => (await ed.toasts()).map((t) => t.text);
const quiet = () => page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 12000 });
const waitToast = async (re, what) => {
  const t0 = Date.now();
  for (;;) {
    const t = (await ed.toasts()).find((x) => re.test(x.text));
    if (t) return t;
    if (Date.now() - t0 > 8000) throw new Error(`FAIL: no message for ${what}: ${JSON.stringify(await toastTexts())}`);
    await page.waitForTimeout(30);
  }
};
/** Copies a file from the fake "disk" to scratch/export-check and resolves its local path. */
async function fetchOut(diskPath) {
  const bytes = await host.file(diskPath);
  if (!bytes) throw new Error(`FAIL: nothing was written to ${diskPath}`);
  const local = path.join(OUT, diskPath.split('\\').pop());
  fs.writeFileSync(local, bytes);
  return local;
}
/** The busy messages shown so far (the page records them from the start). */
const busyTexts = () => page.evaluate(() => window.__busy.slice());
/** A radio button of the dialog on top by the words of its label. */
const radioOf = (label) => page.locator('.jdv-shade').last().locator('label.jdv-chk', { hasText: label }).locator('input[type=radio]').first();
const checkedRadio = () => page.evaluate(() => [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('input[type=radio]:checked')?.closest('label').textContent.trim() ?? null);
const radioFocus = () => page.evaluate(() => document.activeElement?.type === 'radio' && document.activeElement.checked);
const dlgText = async () => (await ed.dialog()).text.replace(/\s+/g, ' ').trim();
const reportRows = () => page.evaluate(() => Object.fromEntries([...[...document.querySelectorAll('.jdv-shade')].at(-1).querySelectorAll('.jdv-linerow')]
  .map((r) => [r.firstChild.textContent, r.lastChild.textContent])));
const reportNotes = () => page.evaluate(() => [...[...document.querySelectorAll('.jdv-shade')].at(-1).querySelectorAll('.jdv-sevlist li')].map((li) => li.textContent));
const fieldValue = (label) => ed.dialogInput(label).inputValue();
const sizeLine = () => page.evaluate(() => [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-sizeline')?.textContent ?? '');
/** Types into a dialog field the way a person does: select the text, type. */
async function typeInto(label, text) {
  const f = ed.dialogInput(label);
  await f.click();
  await f.fill(text);
}
/** Everything about "the drawing is as it was": an export is not a Save. */
const snapshot = async () => {
  const s = await ed.state();
  return { title: s.title, dirty: s.dirty, steps: s.steps, undo: s.undo, redo: s.redo, file: s.file.path, recent: (await host.recent()).length };
};
const exportFrom = async (id) => ed.menu('File', id, 'Export');

try {
  await page.evaluate(() => {
    window.__busy = [];
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains('jdv-busy')) window.__busy.push(n.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });

  // ═════════ the File menu: what the Export submenu holds ═════════
  const sub = await ed.menuItems('File', 'Export');
  check(same(sub.map((i) => [i.label, i.disabled]), [['Export SVG…', false], ['Export DXF…', false], ['Export PDF…', false], ['Export PNG…', false]]), 'File > Export holds Export SVG…, Export DXF…, Export PDF…, Export PNG…, all available');

  // ═════════ a drawing to export: one artboard, 11" x 8 1/2" ═════════
  await ed.addItems([PLATE, HOLE, BRACE, CURVE, GAPPED]);
  await ed.settle();
  let base = await snapshot();
  check(!base.dirty && (await ed.state()).layers[0].items.length === 5, 'the drawing: a rounded plate with a hole, a bracket line, a curve and a square that stops 0.004" short of closing');
  const st0 = await ed.state();
  const drawing = [Math.min(...st0.layers[0].items.map((i) => i.bounds[0])), Math.min(...st0.layers[0].items.map((i) => i.bounds[1])), Math.max(...st0.layers[0].items.map((i) => i.bounds[2])), Math.max(...st0.layers[0].items.map((i) => i.bounds[3]))];

  // ═════════ SVG: one artboard, so straight to the Save dialog ═════════
  await host.clearLog();
  await host.next({ save: ['C:\\Out\\duct.svg'] });
  await exportFrom('file.exportSvg');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\duct.svg', 'the SVG to be written');
  check((await ed.dialogCount()) === 0, 'with one artboard there is nothing to ask: no box, the Save dialog comes at once');
  let exp = (await calls('exportFile'))[0];
  check(exp.defaultName === 'Untitled.svg' && same(exp.filters?.map((f) => f.extensions), [['svg']]), `the Save dialog starts at "${exp.defaultName}" and offers .svg files`);
  check((await busyTexts()).includes('Exporting…'), 'the "Exporting…" message was up while the file was made');
  await waitToast(/^SVG drawing saved: C:\\Out\\duct\.svg$/, 'the saved message');
  check(true, 'the message says "SVG drawing saved: C:\\Out\\duct.svg"');
  const svgFile = await fetchOut('C:\\Out\\duct.svg');
  const svgText = fs.readFileSync(svgFile, 'utf8');
  check(/^<\?xml/.test(svgText) && /width="11in" height="8\.5in"/.test(svgText), 'the file is an SVG as big as the artboard: width="11in" height="8.5in"');
  const back = readBack(svgText);
  check(back.length === 5, `the program's own reader finds the 5 objects in it (${back.length})`);
  const boxes = back.map((it) => itemBounds(it));
  check(within([Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))], drawing, 0.01), `read back, the objects cover the same box as in the window ${fmt(drawing)}`);
  check(back.some((it) => it.subpaths.some((sp) => sp.segs.some((s) => s.k === 'A'))), 'the rounded corners and the hole are still true arcs in the SVG (arc commands, not lines)');
  check(same(await snapshot(), base), 'an export is not a Save: the title, the unsaved mark, the undo history and the recent list are as they were');
  await quiet();
  const writes = Object.keys(await host.files()).length;
  await exportFrom('file.exportSvg'); // no answer queued: the person cancels the Save dialog
  await page.waitForTimeout(500);
  check(Object.keys(await host.files()).length === writes && (await ed.toasts()).length === 0 && (await ed.dialogCount()) === 0, 'a cancelled Save dialog writes nothing and says nothing');
  await host.fail('The disk is full.');
  await host.next({ save: ['C:\\Out\\full.svg'] });
  await exportFrom('file.exportSvg');
  const failed = await waitToast(/^Export failed: /, 'the failure');
  check(failed.text === 'Export failed: The disk is full' && failed.kind.includes('error') && !(await host.files())['C:\\Out\\full.svg'], 'a write that fails says "Export failed: The disk is full" as an error (no full stop at the end), and no file is left');
  await host.fail(null);
  await quiet();

  // ═════════ PDF ═════════
  await host.next({ save: ['C:\\Out\\duct.pdf'] });
  await exportFrom('file.exportPdf');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\duct.pdf', 'the PDF to be written');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'Untitled.pdf' && same(exp.filters?.map((f) => f.extensions), [['pdf']]), `the Save dialog starts at "${exp.defaultName}" and offers .pdf files`);
  await waitToast(/^PDF file saved: C:\\Out\\duct\.pdf$/, 'the saved message');
  check(true, 'the message says "PDF file saved: C:\\Out\\duct.pdf"');
  const pdfFile = await fetchOut('C:\\Out\\duct.pdf');
  check(fs.readFileSync(pdfFile).subarray(0, 5).toString() === '%PDF-' && run('qpdf', ['--check', pdfFile]).status === 0, 'qpdf checks the file: a well-formed PDF');
  const ops = pdfOps(pdfFile);
  check(ops.pages.length === 1 && within(ops.pages[0].mediabox, [0, 0, 792, 612], 0.01), 'one page, 792 x 612 points: the artboard at 72 points to the inch');
  check(ops.pages[0].ops.some((o) => o[0] === 'c') && ops.pages[0].ops.some((o) => o[0] === 'S' || o[0] === 'B' || o[0] === 'f'), 'the page draws curves and strokes or fills them');
  run('pdftoppm', ['-r', '72', '-png', '-singlefile', pdfFile, path.join(OUT, 'duct-pdf')]);
  const pdfPic = pngInfo(path.join(OUT, 'duct-pdf.png'), [144, 432], [684, 90]);
  check(within(pdfPic.size, [792, 612], 0) && within(pdfPic.pixels[0].slice(0, 3), RED.slice(0, 3), 6) && within(pdfPic.pixels[1].slice(0, 3), [255, 255, 255], 0), `poppler draws it: the plate is red (${pdfPic.pixels[0]}), the empty part white`);
  check(same(await snapshot(), base), 'and the drawing is as it was');
  await quiet();

  // ═════════ DXF ═════════
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  let dlg = await ed.dialog();
  check(same(dlg.buttons, ['Export', 'Cancel']) && dlg.primary === 'Export' && dlg.buttonsInView, 'File > Export > Export DXF… opens EXPORT DXF; its buttons are Export and Cancel, Export being the one Enter chooses');
  const text = await dlgText();
  check(/File type Lines and arcs \(CNC, R12\)/i.test(text) && /Polylines with bulges \(R12\)/.test(text) && /Light polylines with bulges \(R2000\)/.test(text), 'it offers the three DXF types by name: Lines and arcs (CNC, R12), Polylines with bulges (R12), Light polylines with bulges (R2000)');
  check(/Every straight piece is a line, every round piece an arc and every whole circle a circle\. This is the one most plasma tables want(?!\.)/.test(text) && /Choose it only if your cutting software asks for it(?!\.)/.test(text), 'each type says in the words of the shop what it is');
  check(/Accuracy Curve tolerance .*How far a curve may stray/i.test(text) && /Close gaps under .*An open outline whose two ends are closer than this is closed/.test(text), 'and the two accuracy fields with a sentence each: Curve tolerance, Close gaps under');
  check((await checkedRadio()) === 'Lines and arcs (CNC, R12)' && (await radioFocus()), 'Lines and arcs is chosen, and the choice (not the first number) has the focus');
  check((await fieldValue('Curve tolerance')) === '0.001"' && (await fieldValue('Close gaps under')) === '0.01"', `the fields start at ${await fieldValue('Curve tolerance')} and ${await fieldValue('Close gaps under')}`);
  await shotBoth(page, 'jdvector-export-dxf');
  // wrong numbers are said, not guessed
  await typeInto('Curve tolerance', '0');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  dlg = await ed.dialog();
  check(dlg.title === 'EXPORT DXF' && dlg.error === 'The curve tolerance must be a length above zero, like 8-1/2 or 36in', `a tolerance of 0 stays in the box with the reason: "${dlg.error}"`);
  check(await ed.dialogInput('Curve tolerance').evaluate((el) => el.classList.contains('bad')), 'and the field is marked');
  await typeInto('Curve tolerance', '0.001');
  await typeInto('Close gaps under', 'wide');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  dlg = await ed.dialog();
  check(dlg.error === 'The gap limit must be a length of zero or more, like 1/8 or 3mm', `a gap limit that is not a length: "${dlg.error}"`);
  await typeInto('Close gaps under', '0.01');
  const saveDialogs = (await calls('exportFile')).length;
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await calls('exportFile')).length === saveDialogs && (await ed.toasts()).length === 0, 'Escape closes it: no Save dialog, no file, no message');

  // the default type: lines and arcs; the gap of 0.004" is closed
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  await host.next({ save: ['C:\\Out\\duct.dxf'] });
  const busyBefore = (await busyTexts()).length;
  await page.keyboard.press('Enter');
  await ed.waitDialog('DXF REPORT');
  check((await busyTexts()).length === busyBefore + 1 && (await busyTexts()).at(-1) === 'Exporting…', 'the "Exporting…" message was up while the DXF was made');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'Untitled.dxf' && same(exp.filters?.map((f) => f.extensions), [['dxf']]), `the Save dialog starts at "${exp.defaultName}" and offers .dxf files`);
  dlg = await ed.dialog();
  check(same(dlg.buttons, ['OK']) && dlg.primary === 'OK' && dlg.title === 'DXF REPORT' && !/Saved to/.test(dlg.text), 'afterwards a report titled DXF REPORT, one button OK, and it does not say where the file went (the saved message does)');
  await waitToast(/^DXF drawing saved: C:\\Out\\duct\.dxf$/, 'the saved message'); // shown with the report; it may be gone (2.6 s) by the time the report is read
  let rows = await reportRows();
  check(rows.Circles === '1' && Number(rows.Arcs) >= 4 && Number(rows.Lines) >= 6 && rows['Closed outlines'] === '3' && rows['Open outlines'] === '2' && rows['Gaps closed'] === '1', `the report counts what is in the file: ${JSON.stringify(rows)}`);
  check(rows['Curves cut into arcs and lines'] === '1' && /^0\.\d+"$/.test(rows['Largest curve deviation']), `the cubic was cut into arcs and lines and says how far they stray: ${rows['Largest curve deviation']}`);
  let notes = await reportNotes();
  check(notes.length === 1 && /^Note: 2 outlines are open: lines, not closed parts\. Most cutting programs will not cut an open outline as a part\. Close them with Object > Path > Close, or raise Close gaps under \(now 0\.01"\) and export again\.$/.test(notes[0]), `and what to look at: "${notes[0]}"`);
  await shotBoth(page, 'jdvector-export-dxf-report');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  const dxfFile = await fetchOut('C:\\Out\\duct.dxf');
  let info = dxfInfo(dxfFile);
  const kinds = (i) => i.entities.reduce((n, e) => ({ ...n, [e.type]: (n[e.type] || 0) + 1 }), {});
  check(info.ok && info.audit_errors.length === 0 && info.version === 'AC1009' && info.insunits === 1, `ezdxf reads it: R12 (AC1009), inches, no audit errors`);
  check(kinds(info).CIRCLE === 1 && kinds(info).ARC >= 4 && kinds(info).LINE >= 6 && !kinds(info).POLYLINE && !kinds(info).SPLINE, `true arcs and circles all the way: ${JSON.stringify(kinds(info))} (the hole is one CIRCLE, the four rounded corners are ARCs)`);
  const circle = info.entities.find((e) => e.type === 'CIRCLE').segments[0];
  check(within([...circle.c, circle.r], [4, 3, 0.75], 1e-6), 'the hole is a circle at (4, 3) of radius 0.75, exactly');
  check(within([...info.extmin, ...info.extmax], [1, 1, 10, 8], 0.01), `the extents are the drawing's: ${fmt([...info.extmin, ...info.extmax])}`);
  check(same(await snapshot(), base), 'an export is not a Save: the drawing is as it was');

  // the choices are remembered; Polylines, gap 0
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  check((await fieldValue('Curve tolerance')) === '0.001"' && (await fieldValue('Close gaps under')) === '0.01"' && (await checkedRadio()) === 'Lines and arcs (CNC, R12)', 'the dialog starts with what was chosen last');
  await radioOf('Polylines with bulges (R12)').click();
  await typeInto('Close gaps under', '0');
  await typeInto('Curve tolerance', '0.0005');
  await host.next({ save: ['C:\\Out\\duct-poly.dxf'] });
  await ed.pressButton('Export');
  await ed.waitDialog('DXF REPORT');
  rows = await reportRows();
  check(Number(rows.Polylines) >= 3 && !('Lines' in rows) && rows['Gaps closed'] === '0' && rows['Closed outlines'] === '2' && rows['Open outlines'] === '3' && rows.Circles === '1', `Polylines, gap 0: polylines instead of lines, the square stays open: ${JSON.stringify(rows)}`);
  notes = await reportNotes();
  check(notes.length === 1 && /^Note: 3 outlines are open/.test(notes[0]) && /now 0"\)/.test(notes[0]), `three open outlines are said (and the gap limit now): "${notes[0].slice(0, 90)}..."`);
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  info = dxfInfo(await fetchOut('C:\\Out\\duct-poly.dxf'));
  check(info.ok && info.audit_errors.length === 0 && info.version === 'AC1009' && kinds(info).POLYLINE >= 3 && kinds(info).CIRCLE === 1 && !kinds(info).LINE, `ezdxf reads the polyline file: ${JSON.stringify(kinds(info))}`);
  check(info.entities.filter((e) => e.type === 'POLYLINE').some((e) => e.segments.some((s) => s.t === 'arc')), 'the arcs are bulges inside the polylines (ezdxf finds arcs in them)');
  await quiet();

  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  check((await checkedRadio()) === 'Polylines with bulges (R12)' && (await fieldValue('Close gaps under')) === '0"' && (await fieldValue('Curve tolerance')) === '0.0005"', 'and the next time: Polylines, 0", 0.0005"');
  // by keyboard: arrow down in the group chooses the next type
  await page.keyboard.press('ArrowDown');
  check((await checkedRadio()) === 'Light polylines with bulges (R2000)', 'the arrow keys move through the types');
  await host.next({ save: ['C:\\Out\\duct-lw.dxf'] });
  await page.keyboard.press('Enter');
  await ed.waitDialog('DXF REPORT');
  rows = await reportRows();
  check(Number(rows['Light polylines']) >= 3 && !('Polylines' in rows), `Light polylines in the report: ${JSON.stringify(rows)}`);
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  info = dxfInfo(await fetchOut('C:\\Out\\duct-lw.dxf'));
  check(info.ok && info.audit_errors.length === 0 && info.version === 'AC1015' && kinds(info).LWPOLYLINE >= 3 && kinds(info).CIRCLE === 1, `ezdxf reads the R2000 file: ${info.version}, ${JSON.stringify(kinds(info))}`);
  await quiet();
  await ed.reload();
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  check((await checkedRadio()) === 'Light polylines with bulges (R2000)' && (await fieldValue('Close gaps under')) === '0"', 'after the program is started again the choices are still there');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  // (the window is a new drawing now: the same objects again, and the observer of the busy messages)
  await ed.addItems([PLATE, HOLE, BRACE, CURVE, GAPPED]);
  await ed.settle();
  base = await snapshot();
  await page.evaluate(() => {
    window.__busy = [];
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains('jdv-busy')) window.__busy.push(n.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });

  // a cancelled Save dialog after the questions: no report
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  await ed.pressButton('Export'); // nothing queued: the Save dialog is cancelled
  await page.waitForTimeout(700);
  check((await ed.dialogCount()) === 0 && (await ed.toasts()).filter((t) => /saved/.test(t.text)).length === 0, 'a cancelled Save dialog after the questions: no report, no "saved" message');
  // a failing write: the error, no report
  await host.fail('The network drive is gone.');
  await host.next({ save: ['\\\\server\\jobs\\x.dxf'] });
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  await ed.pressButton('Export');
  const f2 = await waitToast(/^Export failed: /, 'the failure');
  check(f2.text === 'Export failed: The network drive is gone' && (await ed.dialogCount()) === 0, 'a write that fails: "Export failed: The network drive is gone" and no report');
  await host.fail(null);

  // ═════════ PNG ═════════
  await quiet();
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  dlg = await ed.dialog();
  check(same(dlg.buttons, ['Export', 'Cancel']) && dlg.primary === 'Export' && dlg.buttonsInView, 'Export PNG… opens EXPORT PNG with Export and Cancel');
  const ptext = await dlgText();
  check(/72 pixels per inch \(screen\)/.test(ptext) && /150 pixels per inch \(draft print\)/.test(ptext) && /300 pixels per inch \(print\)/.test(ptext) && /Custom/.test(ptext) && /Transparent/.test(ptext) && /White/.test(ptext), 'it offers 72 (screen), 150 (draft print), 300 (print) and a custom resolution, on a transparent or white ground');
  check((await checkedRadio()) === '300 pixels per inch (print)' && (await radioFocus()), 'first time: 300 pixels per inch, and the choice has the focus');
  check((await sizeLine()) === 'The picture will be 3,300 x 2,550 pixels (11" x 8 1/2" at 300 pixels per inch)', `it says how big the picture will be: "${await sizeLine()}"`);
  await page.keyboard.press('ArrowUp');
  check((await checkedRadio()) === '150 pixels per inch (draft print)' && (await sizeLine()) === 'The picture will be 1,650 x 1,275 pixels (11" x 8 1/2" at 150 pixels per inch)', `ArrowUp chooses 150 and the sentence follows: "${await sizeLine()}"`);
  await typeInto('Pixels per inch', '100');
  check((await checkedRadio()) === 'Custom' && (await sizeLine()) === 'The picture will be 1,100 x 850 pixels (11" x 8 1/2" at 100 pixels per inch)', `typing in the custom field chooses Custom: "${await sizeLine()}"`);
  await shotBoth(page, 'jdvector-export-png');
  await typeInto('Pixels per inch', '2400');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  dlg = await ed.dialog();
  check(dlg.title === 'EXPORT PNG' && dlg.error === 'That picture would be 26,400 x 20,400 pixels. A side can be 16,384 pixels at the most, so use a lower resolution', `too big: "${dlg.error}"`);
  await typeInto('Pixels per inch', '0');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  check((await ed.dialog()).error === 'The resolution must be a whole number from 1 to 2400', `a resolution of 0: "${(await ed.dialog()).error}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // 72 by keyboard, transparent: the pixels
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  await radioOf('72 pixels per inch').click();
  await host.next({ save: ['C:\\Out\\duct-72.png'] });
  await page.keyboard.press('Enter');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\duct-72.png', 'the PNG to be written');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'Untitled.png' && same(exp.filters?.map((f) => f.extensions), [['png']]), `the Save dialog starts at "${exp.defaultName}" and offers .png files`);
  await waitToast(/^PNG image saved: C:\\Out\\duct-72\.png$/, 'the saved message');
  let png = pngInfo(await fetchOut('C:\\Out\\duct-72.png'), [144, 432], [684, 90], [288, 396]);
  check(png.ok && png.format === 'PNG' && within(png.size, [792, 612], 0), `Pillow reads a 792 x 612 pixel picture (${png.size})`);
  check(png.phys && png.phys[2] === 1 && png.phys[0] === Math.round(72 / 0.0254) && png.phys[0] === png.phys[1], `it says how big it is: ${png.phys[0]} pixels per metre = 72 per inch (the pHYs chunk), so other programs open it at 11" x 8 1/2"`);
  check(within(png.pixels[0], RED, 2), `the plate is red where the plate is (${png.pixels[0]})`);
  check(png.pixels[1][3] === 0, `and transparent where there is nothing (alpha ${png.pixels[1][3]})`);
  check(within(png.pixels[2].slice(0, 3), RED.slice(0, 3), 2) && png.pixels[2][3] === 255, 'the hole has no fill of its own: the plate shows through it');

  // white, 150, remembered
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  check((await checkedRadio()) === '72 pixels per inch (screen)', 'the next time the dialog starts at 72 (what was chosen last)');
  await radioOf('150 pixels per inch').click();
  await radioOf('White').click();
  await host.next({ save: ['C:\\Out\\duct-150.png'] });
  await ed.pressButton('Export');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\duct-150.png', 'the 150 ppi PNG to be written');
  png = pngInfo(await fetchOut('C:\\Out\\duct-150.png'), [300, 900], [1425, 188]);
  check(png.ok && within(png.size, [1650, 1275], 0) && Math.abs(png.dpi[0] - 150) < 0.02, `150 per inch: ${png.size[0]} x ${png.size[1]} pixels, ${png.dpi[0].toFixed(2)} dpi`);
  check(within(png.pixels[0], RED, 2) && same(png.pixels[1], [255, 255, 255, 255]) && png.opaque === 1650 * 1275, 'white ground: the empty part is white and every pixel is opaque');
  await quiet();

  // a custom resolution, white, then the choices come back
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  check((await checkedRadio()) === '150 pixels per inch (draft print)' && await radioOf('White').isChecked(), 'and the next time 150 and White');
  await typeInto('Pixels per inch', '100');
  await host.next({ save: ['C:\\Out\\duct-100.png'] });
  await page.keyboard.press('Enter');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\duct-100.png', 'the 100 ppi PNG to be written');
  png = pngInfo(await fetchOut('C:\\Out\\duct-100.png'));
  check(png.ok && within(png.size, [1100, 850], 0) && Math.abs(png.dpi[0] - 100) < 0.02, `a custom 100 per inch: ${png.size[0]} x ${png.size[1]} pixels, ${png.dpi[0].toFixed(2)} dpi`);
  await quiet();
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  check((await checkedRadio()) === 'Custom' && (await fieldValue('Pixels per inch')) === '100' && await radioOf('White').isChecked(), 'the custom resolution comes back: Custom, 100, White');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check(same(await snapshot(), base), 'after four kinds of export the drawing is as it was: nothing unsaved, no undo step, no new recent file');

  // ═════════ a drawing with several artboards ═════════
  await host.next({ open: [SHEETS] });
  await ed.menu('File', 'file.open');
  let st = await until((s) => s.title === 'sheets.jdv - AlmostVector', 'sheets.jdv to open');
  check(st.artboard.name === 'Sheet 1' && st.layers[0].items.length === 2, 'sheets.jdv: three artboards (Sheet 1, Sheet 2, Empty), a plate on the first and a cover on the second');
  const sheetsBase = await snapshot();
  await host.clearLog();

  await exportFrom('file.exportSvg');
  await ed.waitDialog('EXPORT SVG');
  dlg = await ed.dialog();
  check(same(dlg.buttons, ['Export', 'Cancel']) && /Artboard/.test(dlg.text) && /Only the objects that touch this artboard are written\./.test(dlg.text), 'with several artboards the SVG asks which one, and says what the file will hold');
  const opts = await ed.dialogInput('Artboard').evaluate((s) => [...s.options].map((o) => o.textContent));
  check(same(opts, ['Sheet 1 (11" x 8 1/2")', 'Sheet 2 (8" x 6")', 'Empty (4" x 4")']), `the list: ${opts.join(' | ')}`);
  await ed.dialogInput('Artboard').selectOption({ label: 'Sheet 2 (8" x 6")' });
  await host.next({ save: ['C:\\Out\\sheets-2.svg'] });
  await ed.pressButton('Export');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\sheets-2.svg', 'the SVG of sheet 2');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'sheets - Sheet 2.svg', `the Save dialog starts at "${exp.defaultName}" (the sheet's name is added, so two sheets do not meet in one file)`);
  const svg2 = fs.readFileSync(await fetchOut('C:\\Out\\sheets-2.svg'), 'utf8');
  const back2 = readBack(svg2);
  check(/width="8in" height="6in"/.test(svg2) && back2.length === 1 && within(itemBounds(back2[0]), [2, 2, 6, 4], 0.01), `the page is sheet 2 (8" x 6") with the cover on it and not the plate: ${back2.length} object at ${fmt(itemBounds(back2[0]))}`);
  await quiet();

  await exportFrom('file.exportPdf');
  await ed.waitDialog('EXPORT PDF');
  await ed.dialogInput('Artboard').selectOption({ label: 'Sheet 2 (8" x 6")' });
  await host.next({ save: ['C:\\Out\\sheets-2.pdf'] });
  await page.keyboard.press('Enter');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\sheets-2.pdf', 'the PDF of sheet 2');
  const pdf2 = await fetchOut('C:\\Out\\sheets-2.pdf');
  const ops2 = pdfOps(pdf2);
  check(run('qpdf', ['--check', pdf2]).status === 0 && within(ops2.pages[0].mediabox, [0, 0, 576, 432], 0.01), 'the PDF of sheet 2 is a 576 x 432 point page');
  run('pdftoppm', ['-r', '72', '-png', '-singlefile', pdf2, path.join(OUT, 'sheets-2-pdf')]);
  const pic2 = pngInfo(path.join(OUT, 'sheets-2-pdf.png'), [288, 216], [100, 100]);
  check(within(pic2.pixels[0].slice(0, 3), BLUE.slice(0, 3), 6) && same(pic2.pixels[1], [255, 255, 255, 255]), `poppler draws the blue cover (${pic2.pixels[0]}) and nothing else`);
  await quiet();

  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  await radioOf('Lines and arcs (CNC, R12)').click();
  check((await ed.dialogInput('Artboard').inputValue()) === 'ab1' && /Only the objects that touch this artboard are written\. Its bottom-left corner is where the drawing starts \(0, 0\)(?!\.)/.test(await dlgText()), 'the DXF asks which artboard too, the first one chosen');
  await shotBoth(page, 'jdvector-export-dxf-sheets');
  await ed.dialogInput('Artboard').selectOption({ label: 'Sheet 2 (8" x 6")' });
  await host.next({ save: ['C:\\Out\\sheets-2.dxf'] });
  await ed.pressButton('Export');
  await ed.waitDialog('DXF REPORT');
  rows = await reportRows();
  check(rows.Lines === '4' && rows['Closed outlines'] === '1' && rows['Open outlines'] === '0' && !(await reportNotes()).length, `sheet 2: one outline of four lines, nothing about open outlines: ${JSON.stringify(rows)}`);
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  exp = (await calls('exportFile')).at(-1);
  info = dxfInfo(await fetchOut('C:\\Out\\sheets-2.dxf'));
  check(exp.defaultName === 'sheets - Sheet 2.dxf' && info.ok && info.audit_errors.length === 0 && info.entities.length === 4 && within([...info.extmin, ...info.extmax], [2, 2, 6, 4], 1e-6), `ezdxf: the 4 lines of the cover only, measured from the corner of sheet 2: ${fmt([...info.extmin, ...info.extmax])}`);
  await quiet();
  await exportFrom('file.exportDxf');
  await ed.waitDialog('EXPORT DXF');
  await ed.dialogInput('Artboard').selectOption({ label: 'Empty (4" x 4")' });
  await host.next({ save: ['C:\\Out\\empty.dxf'] });
  await ed.pressButton('Export');
  await ed.waitDialog('DXF REPORT');
  notes = await reportNotes();
  check(notes.length === 1 && notes[0] === 'Note: The file is empty: no visible object touches this artboard. Hidden layers and hidden objects are not exported.', `an artboard with nothing on it says so: "${notes[0]}"`);
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  await quiet();

  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  await ed.dialogInput('Artboard').selectOption({ label: 'Sheet 2 (8" x 6")' });
  check((await sizeLine()) === 'The picture will be 800 x 600 pixels (8" x 6" at 100 pixels per inch)', `the PNG of sheet 2 follows the artboard: "${await sizeLine()}"`);
  await radioOf('72 pixels per inch').click();
  await radioOf('Transparent').click();
  await host.next({ save: ['C:\\Out\\sheets-2.png'] });
  await ed.pressButton('Export');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\sheets-2.png', 'the PNG of sheet 2');
  exp = (await calls('exportFile')).at(-1);
  png = pngInfo(await fetchOut('C:\\Out\\sheets-2.png'), [288, 216], [100, 100]);
  check(exp.defaultName === 'sheets - Sheet 2.png' && within(png.size, [576, 432], 0) && within(png.pixels[0], BLUE, 2) && png.pixels[1][3] === 0, `the picture is sheet 2 (576 x 432 pixels): the cover in blue, the rest transparent`);
  check(same(await snapshot(), sheetsBase), 'sheets.jdv is as it was after all of that: saved, no undo step');

  noErrors(errors);
} finally {
  await ed.close();
}
