// SVG and DXF coming in (part B): File > Open makes a new unsaved drawing of the file, File > Place… (Ctrl+Shift+P) puts the file INTO the
// open drawing as one undo step, a DXF that does not say its units asks (the real "Choose the units" box: Open / Place / Cancel, the
// size each answer makes, remembered), problems are listed in a box, files dropped on the window keep the path the shell knows. Real
// menus, real keys, real mouse; the fake desktop bridge (e2e/helpers/fakehost.mjs) plays the file dialogs and the disk.
import fs from 'node:fs';
import { startEditor, check, noErrors, shotBoth } from './helpers/editor.mjs';
import { fixture } from './lib.mjs';
import { serializeDoc } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const within = (a, b, eps = 1e-3) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
const fmt = (b) => `[${b.map((v) => Math.round(v * 10000) / 10000).join(', ')}]`;
const binary = (p) => ({ b64: fs.readFileSync(p).toString('base64') });

/** DXF text for a few LINEs / CIRCLEs; `header` = lines of the HEADER section as [code, value] pairs (none = a file that says nothing). */
function dxf({ header = [], lines = [], circles = [] } = {}) {
  const t = [];
  const tag = (code, value) => t.push(String(code).padStart(3, ' '), String(value));
  if (header.length) {
    tag(0, 'SECTION'); tag(2, 'HEADER');
    for (const [code, value] of header) tag(code, value);
    tag(0, 'ENDSEC');
  }
  tag(0, 'SECTION'); tag(2, 'ENTITIES');
  for (const [layer, x1, y1, x2, y2] of lines) {
    tag(0, 'LINE'); tag(8, layer); tag(10, x1); tag(20, y1); tag(30, 0); tag(11, x2); tag(21, y2); tag(31, 0);
  }
  for (const [layer, x, y, r] of circles) {
    tag(0, 'CIRCLE'); tag(8, layer); tag(10, x); tag(20, y); tag(30, 0); tag(40, r);
  }
  tag(0, 'ENDSEC'); tag(0, 'EOF');
  return `${t.join('\n')}\n`;
}
const squareLines = (layer, size) => [[layer, 0, 0, size, 0], [layer, size, 0, size, size], [layer, size, size, 0, size], [layer, 0, size, 0, 0]];

// ───────────── the files on the "disk" ─────────────
const BAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="6in" height="4in" viewBox="0 0 432 288">
  <rect x="36" y="36" width="144" height="72" fill="#3b82f6" stroke="#111111" stroke-width="2"/>
  <circle cx="288" cy="144" r="36" fill="#ef4444"/>
  <path d="M 72 216 A 36 36 0 0 1 144 216 L 144 252 L 72 252 Z" fill="#22c55e" stroke="#111111" stroke-width="2"/>
</svg>`;
const SVG = 'C:\\Parts\\bracket.svg';
const DUCT = 'C:\\Parts\\duct.dxf'; // no units in the file: 95 x 38 as numbers
const FLANGE = 'C:\\Parts\\flange-mm.dxf'; // says millimetres
const PLATE = 'C:\\Parts\\plate.dxf'; // no units: a 254 x 254 outline on CUT and a hole on HOLES
const METRIC = 'C:\\Parts\\metric.dxf'; // no units but marked metric
const SPLINES = 'C:\\Parts\\splines.dxf'; // says inches, reads with two notes
const NOTHING = 'C:\\Parts\\nothing.dxf'; // only text and the like
const NOTES = 'C:\\Parts\\notes.txt';
const EMPTY_SVG = 'C:\\Parts\\empty.svg';
const SHEET = 'C:\\Parts\\sheet.jdv'; // an artboard that does not start at (0, 0)
const FAR = 'C:\\Parts\\far.dxf'; // says inches: a 10 x 6 part drawn at x 1520..1530, y 3040..3046, nowhere near the origin
const NEAR = 'C:\\Parts\\near.dxf'; // says inches: a 10 x 6 part at x 2..12, y 1..7: the origin is within a quarter of the part's size from it

const sheet = createDoc({ w: 17, h: 11, name: 'Sheet' });
sheet.artboards[0].x = 20;
sheet.artboards[0].y = 10;
sheet.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: 22, cy: 12, w: 2, h: 2, r: 0, rot: 0 }), id: 'p2', name: 'Plate' });
sheet.nextId = 3;

const ed = await startEditor({
  fakeHost: {
    files: {
      [SVG]: BAR_SVG,
      [DUCT]: binary(fixture('dxf/messy-no-header.dxf')),
      [FLANGE]: binary(fixture('dxf/units-mm.dxf')),
      [PLATE]: dxf({ lines: squareLines('CUT', 254), circles: [['HOLES', 127, 127, 25.4]] }),
      [METRIC]: dxf({ header: [[9, '$MEASUREMENT'], [70, 1]], lines: squareLines('CUT', 100) }),
      [SPLINES]: binary(fixture('dxf/splines.dxf')),
      [NOTHING]: binary(fixture('dxf/unsupported-only.dxf')),
      [NOTES]: 'Call the supplier about the 14 gauge.',
      [EMPTY_SVG]: '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"/>',
      [SHEET]: serializeDoc(sheet),
      [FAR]: dxf({ header: [[9, '$INSUNITS'], [70, 1]], lines: [['CUT', 1520, 3040, 1530, 3040], ['CUT', 1530, 3040, 1530, 3046], ['CUT', 1530, 3046, 1520, 3046], ['CUT', 1520, 3046, 1520, 3040]], circles: [['CUT', 1525, 3043, 1]] }),
      [NEAR]: dxf({ header: [[9, '$INSUNITS'], [70, 1]], lines: [['CUT', 2, 1, 12, 1], ['CUT', 12, 1, 12, 7], ['CUT', 12, 7, 2, 7], ['CUT', 2, 7, 2, 1]] }),
    },
  },
});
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
const waitHost = async (read, pred, what, ms = 6000) => {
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
const quiet = () => page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 9000 });
const errorToast = async () => {
  const t0 = Date.now();
  for (;;) {
    const t = (await ed.toasts()).find((x) => x.kind.includes('error'));
    if (t) return t.text;
    if (Date.now() - t0 > 5000) throw new Error('FAIL: no error message');
    await page.waitForTimeout(30);
  }
};
/** Box around everything the layers of the drawing hold now. */
const drawingBox = async () => {
  const st = await ed.state();
  const boxes = st.layers.flatMap((l) => l.items.map((i) => i.bounds)).filter(Boolean);
  return [Math.min(...boxes.map((b) => b[0])), Math.min(...boxes.map((b) => b[1])), Math.max(...boxes.map((b) => b[2])), Math.max(...boxes.map((b) => b[3]))];
};
const selectionBox = () => page.evaluate(() => window.jdvector.app.selectionBounds());
/** Where the first artboard is in the window: its rectangle on screen, the window's size, and how much of the window it fills along its longer side. */
const artboardOnScreen = () => page.evaluate(() => {
  const a = window.jdvector.app;
  const ab = window.jdvector.session.doc.artboards[0];
  const [x0, y0] = a.view.toScreen([ab.x, ab.y]);
  const [x1, y1] = a.view.toScreen([ab.x + ab.w, ab.y + ab.h]);
  const rect = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
  return { rect, view: [a.view.w, a.view.h], inside: rect[0] >= -1 && rect[1] >= -1 && rect[2] <= a.view.w + 1 && rect[3] <= a.view.h + 1, fill: Math.max((rect[2] - rect[0]) / a.view.w, (rect[3] - rect[1]) / a.view.h), artboard: { x: ab.x, y: ab.y, w: ab.w, h: ab.h } };
});
const viewCenter = () => page.evaluate(() => { const v = window.jdvector.app.view; return v.toDoc([v.w / 2, v.h / 2]); });
/** The "Choose the units" box: its words, its list, the sentence about the size. */
const unitsBox = () => page.evaluate(() => {
  const box = [...document.querySelectorAll('.jdv-shade')].at(-1);
  const sel = box.querySelector('select[aria-label="Units"]');
  return { options: [...sel.options].map((o) => o.textContent), value: sel.value, shown: sel.selectedOptions[0].textContent, size: box.querySelector('.jdv-sizeline').textContent, focusIsSelect: document.activeElement === sel };
});
const openFile = async (path) => {
  await host.next({ open: [path] });
  await ed.menu('File', 'file.open');
};
const placeFile = async (path, how = 'menu') => {
  await host.next({ open: [path] });
  if (how === 'menu') await ed.menu('File', 'file.place');
  else await page.keyboard.press('Control+Shift+p');
};

try {
  // ═════════ File > Open: an SVG ═════════
  let st = await ed.state();
  check(st.title === 'Untitled - AlmostVector' && !st.dirty && st.layers[0].items.length === 0, 'a new window: an empty Untitled drawing');
  await openFile(SVG);
  st = await until((s) => s.title === '• bracket - AlmostVector', 'the SVG to open');
  const imp = (await calls('importFile')).at(-1);
  check(imp.filters?.[0]?.extensions?.includes('svg') && imp.filters[0].extensions.includes('dxf') && imp.filters[0].extensions.includes('jdv'), 'File > Open offers .jdv, .svg and .dxf files together');
  check(st.dirty && st.file.path === null && st.artboard.w === 6 && st.artboard.h === 4, 'the SVG is a new unsaved drawing with no file yet, on a 6" x 4" artboard (its page)');
  let paths = await ed.paths();
  check(paths.length === 3, `its three shapes are in the drawing (${paths.length})`);
  check(paths.some((p) => p.subpaths.some((sp) => sp.segs.some((s) => s.k === 'A'))), 'the arc in its path stayed a true arc (a segment of kind A, not a pile of lines)');
  check(within(await drawingBox(), [0.5, 0.5, 4.5, 3.5]), `it covers [0.5, 0.5, 4.5, 3.5] inches, as the file's numbers say (${fmt(await drawingBox())})`);
  check((await ed.dialogCount()) === 0 && (await ed.toasts()).length === 0, 'and nothing is said: no box, no message');
  await waitHost(() => host.prefs(), (p) => p.jdvector?.lastDir === 'C:\\Parts', 'the folder to be remembered');
  check(true, 'the folder of the file is kept for the next file dialog (C:\\Parts)');
  await shotBoth(page, 'jdvector-import-svg');

  // ═════════ File > Open: a DXF that states its units ═════════
  await ed.settle();
  await openFile(FLANGE);
  st = await until((s) => s.title === '• flange-mm - AlmostVector', 'the millimetre DXF to open');
  check((await ed.dialogCount()) === 0, 'a DXF that says millimetres opens without asking anything');
  check(within(await drawingBox(), [0, 0, 140 / 25.4, 50 / 25.4]), `its 140 x 50 millimetres are 5.5118" x 1.9685" (${fmt(await drawingBox())})`);
  check(st.dirty && st.file.path === null && st.layers.map((l) => l.name).join() === 'U', 'a new unsaved drawing; its DXF layer U is a layer of the drawing');
  await shotBoth(page, 'jdvector-import-dxf');

  // ═════════ File > Open: a DXF that does not say its units asks ═════════
  // (the drawing in the window is unsaved: the question about the file comes first; Cancel there must not ask about the unsaved work)
  await openFile(DUCT);
  await ed.waitDialog('Choose the units');
  let dlg = await ed.dialog();
  check(/duct\.dxf does not say what its numbers are measured in\. Choose the units to read it in\./.test(dlg.text), `a DXF without units asks: "${dlg.text.replace(/\s+/g, ' ').trim().slice(0, 120)}"`);
  check(same(dlg.buttons, ['Open', 'Cancel']) && dlg.primary === 'Open' && dlg.buttonsInView, 'the answers are Open and Cancel; Open is the one Enter chooses');
  let box = await unitsBox();
  check(same(box.options, ['Inches', 'Millimeters', 'Feet', 'Centimeters', 'Meters']) && box.shown === 'Inches' && box.focusIsSelect, 'the list: Inches, Millimeters, Feet, Centimeters, Meters; Inches first (the units shown now), and the list has the focus');
  check(/That makes the drawing 95" x 38"$/.test(box.size), `it says what the answer makes of THIS drawing: "${box.size}"`);
  await ed.dialogInput('Units').selectOption('mm');
  box = await unitsBox();
  check(/That makes the drawing 3\.7402" x 1\.4961"$/.test(box.size), `choosing Millimeters changes the sentence: "${box.size}"`);
  await ed.dialogInput('Units').selectOption('cm');
  check(/37\.4016" x 14\.9606"$/.test((await unitsBox()).size), `and Centimeters: "${(await unitsBox()).size}"`);
  await ed.dialogInput('Units').selectOption('in');
  await shotBoth(page, 'jdvector-import-units');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === '• flange-mm - AlmostVector' && (await ed.toasts()).length === 0 && (await ed.dialogCount()) === 0, 'Cancel: nothing opens, nothing is said and the unsaved drawing is not asked about');

  await openFile(DUCT);
  await ed.waitDialog('Choose the units');
  check((await unitsBox()).shown === 'Inches', 'Cancel remembers nothing: the list starts at Inches again');
  await ed.dialogInput('Units').selectOption('mm');
  await page.keyboard.press('Enter'); // the default answer: Open
  // (drawing tabs: the file opens as a tab beside the unsaved drawing, nothing is asked)
  st = await until((s) => s.title === '• duct - AlmostVector', 'the DXF to open in millimetres');
  check(st.artboard.w === 4 && st.artboard.h === 2 && st.layers.length === 6 && st.layers.map((l) => l.name).join() === 'CUT,MARK,OFF,FROZEN,WHITE,GHOST', 'Open in Millimeters: a 4" x 2" artboard, one layer for each DXF layer');
  check(within(await drawingBox(), [0, 3 / 25.4, 95 / 25.4, 41 / 25.4]), `its 95 x 38 millimetres are 3.7402" x 1.4961" (${fmt(await drawingBox())})`);
  check((await ed.dialogCount()) === 0, 'and no box about the units is left (the answer is the note)');
  await waitHost(() => host.prefs(), (p) => p.jdvector?.memo?.dxfUnits?.units === 'mm', 'the answer to be kept with the preferences');
  check(true, 'the answer is kept with the preferences (memo.dxfUnits)');

  await ed.settle();
  await ed.menu('File', 'file.close'); // the opened drawing has no changes of its own: it closes without a question
  await ed.waitNoDialog();
  await openFile(DUCT);
  await ed.waitDialog('Choose the units');
  check((await unitsBox()).shown === 'Millimeters', 'the next DXF without units starts at Millimeters: the answer is remembered');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await ed.state()).title === '• flange-mm - AlmostVector' && (await ed.dialogCount()) === 0, 'Escape answers Cancel: no new tab');
  await ed.reload();
  await ed.settle();
  await openFile(DUCT);
  await ed.waitDialog('Choose the units');
  check((await unitsBox()).shown === 'Millimeters', 'and after the program is started again it still starts at Millimeters');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();

  // a file marked metric starts at Millimeters whatever was chosen before
  await ed.dialogCount();
  await openFile(PLATE); // not metric: starts where the last answer was left
  await ed.waitDialog('Choose the units');
  await ed.dialogInput('Units').selectOption('in');
  await page.keyboard.press('Enter');
  st = await until((s) => s.title === '• plate - AlmostVector', 'plate.dxf to open in inches');
  check(within(await drawingBox(), [0, 0, 254, 254]) && st.artboard.w === 254, 'Inches: the 254 x 254 outline is 254" square');
  await ed.settle();
  await openFile(METRIC);
  await ed.waitDialog('Choose the units');
  box = await unitsBox();
  dlg = await ed.dialog();
  check(box.shown === 'Millimeters' && /It is marked as metric\./.test(dlg.text), `a file marked metric says so and starts at Millimeters although Inches was chosen last ("${dlg.text.replace(/\s+/g, ' ').trim().slice(0, 140)}")`);
  await page.keyboard.press('Enter');
  st = await until((s) => s.title === '• metric - AlmostVector', 'metric.dxf to open');
  check(within(await drawingBox(), [0, 0, 100 / 25.4, 100 / 25.4]), '100 millimetres are 3.937"');

  // ═════════ files that give nothing ═════════
  await ed.settle();
  await quiet().catch(() => {});
  await openFile(NOTHING);
  let msg = await errorToast();
  check(/^Could not open nothing\.dxf: Nothing could be imported: the file has no lines, arcs or curves that this program reads$/.test(msg), `a DXF with nothing it can draw: "${msg}"`);
  check((await ed.dialogCount()) === 0 && (await ed.state()).title === 'metric - AlmostVector', 'no units question for it, and the drawing is as it was');
  await quiet();
  await openFile(EMPTY_SVG);
  msg = await errorToast();
  check(/^Could not open empty\.svg: Nothing to import/.test(msg), `an SVG with no shapes: "${msg}"`);
  await quiet();

  // ═════════ a file with notes: the drawing opens first, the list follows ═════════
  await openFile(SPLINES);
  await ed.waitDialog('Opened with warnings');
  dlg = await ed.dialog();
  check(/splines\.dxf was opened, but:/.test(dlg.text) && /2 splines \(rational or higher than 3rd degree\) were redrawn/.test(dlg.text) && /3 splines had only fit points/.test(dlg.text) && same(dlg.buttons, ['OK']), 'a DXF with splines opens and lists what was changed');
  st = await ed.state();
  check(st.title === '• splines - AlmostVector' && st.layers.length === 14, 'behind the box the drawing is open (14 layers, one for each spline layer)');
  await ed.pressButton('OK');
  await ed.waitNoDialog();

  // ═════════ File > Place… ═════════
  await openFile(SHEET);
  // (drawing tabs: the file opens as a tab of its own, nothing is asked)
  st = await until((s) => s.title === 'sheet.jdv - AlmostVector', 'sheet.jdv to open');
  check(st.artboard.x === 20 && st.artboard.y === 10 && !st.dirty && st.steps === 0, 'sheet.jdv: a 17" x 11" artboard whose bottom-left corner is at (20, 10), one rectangle on it');
  await host.clearLog();
  let before = await ed.state();
  await placeFile(FLANGE, 'menu');
  st = await until((s) => s.steps === before.steps + 1, 'the DXF to be placed');
  const pf = (await calls('importFile'))[0];
  check(/^Drawings to place/.test(pf.filters[0].name) && same(pf.filters[0].extensions, ['svg', 'dxf']) && same(pf.filters.slice(1).map((f) => f.extensions), [['svg'], ['dxf']]), `File > Place… asks for an SVG or DXF ("${pf.filters[0].name}")`);
  check(st.undo === 'Place' && st.dirty, 'the undo text is "Place" and the drawing is unsaved');
  check(within(await selectionBox(), [20, 10, 20 + 140 / 25.4, 10 + 50 / 25.4]), `a DXF's (0, 0) is the artboard's bottom-left corner: it covers ${fmt(await selectionBox())} from (20, 10)`);
  check(st.layers[0].items.length === 1 + 3 && st.selection.length === 3, 'its 3 objects are in the drawing and selected');
  check((await ed.dialogCount()) === 0 && (await ed.toasts()).length === 0, 'and nothing is said');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.steps === before.steps && st.layers[0].items.length === 1 && st.redo === 'Place', 'one Ctrl+Z takes all of it out again; Redo says "Place"');
  await page.keyboard.press('Control+Shift+z');
  st = await ed.state();
  check(st.layers[0].items.length === 4 && st.undo === 'Place', 'Ctrl+Shift+Z puts it back');
  await shotBoth(page, 'jdvector-import-place-dxf');

  // by key; a DXF without units asks, in the words of Place
  before = await ed.state();
  await placeFile(PLATE, 'key');
  await ed.waitDialog('Choose the units');
  dlg = await ed.dialog();
  check(/plate\.dxf does not say what its numbers are measured in\./.test(dlg.text) && same(dlg.buttons, ['Place', 'Cancel']) && dlg.primary === 'Place', 'Ctrl+Shift+P: a DXF without units asks, and the button says Place');
  check((await unitsBox()).shown === 'Millimeters' && /10" x 10"$/.test((await unitsBox()).size), 'it starts at Millimeters (the last answer, from Open) and says "That makes the drawing 10" x 10""');
  await ed.dialogInput('Units').selectOption('in');
  check(/254" x 254"$/.test((await unitsBox()).size), `Inches: "${(await unitsBox()).size}"`);
  await ed.dialogInput('Units').selectOption('mm');
  await shotBoth(page, 'jdvector-import-place-units');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.steps === before.steps && st.layers[0].items.length === 4, 'Escape: nothing is placed and nothing is said');
  check((await ed.toasts()).length === 0, 'no message');
  await placeFile(PLATE, 'key');
  await ed.waitDialog('Choose the units');
  await ed.dialogInput('Units').selectOption('mm');
  await page.keyboard.press('Enter');
  st = await until((s) => s.steps === before.steps + 1, 'plate.dxf to be placed');
  const placed = st.layers[0].items.slice(-2);
  check(same(placed.map((i) => [i.type, i.name]), [['group', 'CUT'], ['group', 'HOLES']]), 'the two DXF layers come in as two groups named CUT and HOLES');
  check(within(await selectionBox(), [20, 10, 30, 20]), `254 millimetres from the artboard's corner: ${fmt(await selectionBox())}`);
  check(st.undo === 'Place' && same(st.selection, placed.map((i) => i.id)), 'one undo step, "Place"; both groups are selected');
  const hole = (await ed.paths()).find((p) => p.subpaths.length === 1 && p.subpaths[0].closed && p.subpaths[0].segs.every((s) => s.k === 'A'));
  check(!!hole, 'the circle came in as true arcs');

  // an SVG goes to the middle of the window
  before = await ed.state();
  await placeFile(SVG, 'menu');
  st = await until((s) => s.steps === before.steps + 1, 'the SVG to be placed');
  const centre = await viewCenter();
  const sb = await selectionBox();
  check(within([(sb[0] + sb[2]) / 2, (sb[1] + sb[3]) / 2], centre), `an SVG: the middle of what it holds is the middle of the window (${fmt(centre)})`);
  check(Math.abs(sb[2] - sb[0] - 4) < 1e-3 && Math.abs(sb[3] - sb[1] - 3) < 1e-3 && st.undo === 'Place' && st.selection.length === 3, 'it is 4" x 3", one step called Place, its 3 shapes selected');
  check(st.artboard.x === 20 && st.artboard.w === 17, 'and the artboard is untouched');

  // a placed file with notes
  before = await ed.state();
  await placeFile(SPLINES, 'key');
  await ed.waitDialog('Placed with warnings');
  dlg = await ed.dialog();
  check(/splines\.dxf was placed, but:/.test(dlg.text) && /2 splines \(rational or higher than 3rd degree\)/.test(dlg.text) && /3 splines had only fit points/.test(dlg.text) && same(dlg.buttons, ['OK']), 'a file with notes: the drawing is changed first, then a list of what was changed');
  st = await ed.state();
  check(st.steps === before.steps + 1 && st.undo === 'Place', 'behind the box the splines are placed (one more step)');
  await shotBoth(page, 'jdvector-import-place-warnings');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  const vis = await page.evaluate(() => window.jdvector.app.view.visibleBounds());
  const pb = await selectionBox();
  check(pb[0] >= vis[0] - 1e-6 && pb[1] >= vis[1] - 1e-6 && pb[2] <= vis[2] + 1e-6 && pb[3] <= vis[3] + 1e-6, 'a drawing 154" wide is placed far from the window: the window moves to show it');

  // files that cannot be placed
  before = await ed.state();
  await quiet();
  await placeFile(NOTHING);
  msg = await errorToast();
  check(/^Could not place nothing\.dxf: Nothing could be imported/.test(msg), `nothing to place: "${msg}"`);
  await quiet();
  await placeFile(NOTES);
  msg = await errorToast();
  check(msg === 'Could not place notes.txt: AlmostVector places .svg and .dxf files. Use File > Open for other drawings', `a kind that cannot be placed: "${msg}"`);
  await quiet();
  await placeFile(EMPTY_SVG);
  msg = await errorToast();
  check(/^Could not place empty\.svg: Nothing to import/.test(msg), `an empty SVG: "${msg}"`);
  await quiet();
  await host.next({}); // the file dialog is cancelled
  await ed.menu('File', 'file.place');
  await page.waitForTimeout(250);
  st = await ed.state();
  check(st.steps === before.steps && (await ed.dialogCount()) === 0 && (await ed.toasts()).length === 0, 'a cancelled file dialog places nothing and says nothing');
  await ed.run('layer.setProps', { id: st.layers[0].id, locked: true });
  await placeFile(SVG);
  msg = await errorToast();
  check(/locked/.test(msg), `into a locked layer: "${msg}"`);
  check((await ed.state()).steps === before.steps + 1, 'refused, so nothing was placed (only the locking itself is a step)');
  await ed.run('layer.setProps', { id: st.layers[0].id, locked: false });

  // ═════════ files dropped on the window ═════════
  await quiet();
  await ed.settle();
  const drop = async (name, body, path) => {
    const dt = await page.evaluateHandle(([n, b, p]) => {
      const t = new DataTransfer();
      const bytes = typeof b === 'string' ? b : Uint8Array.from(atob(b.b64), (c) => c.charCodeAt(0));
      const f = new File([bytes], n);
      if (p) f.__path = p;
      t.items.add(f);
      return t;
    }, [name, body, path]);
    await page.dispatchEvent('.jdv-root', 'dragover', { dataTransfer: dt });
    await page.dispatchEvent('.jdv-root', 'drop', { dataTransfer: dt });
  };
  await drop('bracket.svg', BAR_SVG, 'C:\\Dropped\\bracket.svg');
  st = await until((s) => s.title === '• bracket - AlmostVector', 'the dropped SVG to open');
  check(st.layers[0].items.length === 3 && st.file.path === null, 'an SVG dropped on the window opens as a new unsaved drawing');
  await waitHost(() => host.prefs(), (p) => p.jdvector?.lastDir === 'C:\\Dropped', 'the folder of the dropped file to be remembered');
  check(true, 'the path the shell gave for the dropped file is used: the folder of the next file dialog is C:\\Dropped');
  await ed.settle();
  await drop('plate.dxf', await host.file(PLATE).then((b) => b.toString('utf8')), 'C:\\Dropped\\plate.dxf');
  await ed.waitDialog('Choose the units');
  check(/plate\.dxf does not say/.test((await ed.dialog()).text), 'a DXF without units dropped on the window asks about its units too');
  await ed.dialogInput('Units').selectOption('mm');
  await page.keyboard.press('Enter');
  st = await until((s) => s.title === '• plate - AlmostVector', 'the dropped DXF to open');
  check(within(await drawingBox(), [0, 0, 10, 10]), 'and is read in the units chosen: 10" square');
  await ed.settle();
  const jdvText = serializeDoc(createDoc({ w: 9, h: 7, name: 'Dropped drawing' }));
  await drop('dropped.jdv', jdvText, 'C:\\Dropped\\dropped.jdv');
  st = await until((s) => s.title === 'dropped.jdv - AlmostVector', 'the dropped drawing to open');
  check(st.file.path === 'C:\\Dropped\\dropped.jdv' && !st.dirty && (await host.recent())[0]?.path === 'C:\\Dropped\\dropped.jdv', 'a .jdv dropped on the window keeps the path the shell knows: Save writes over that file, and it heads the recent list');

  // ═════════ a DXF far from 0,0: the artboard goes around the drawing, and the window shows it ═════════
  await ed.settle();
  await openFile(FAR); // the drawing in the window (dropped.jdv) is saved: nothing to ask first
  await ed.waitDialog('Opened with warnings');
  dlg = await ed.dialog();
  check(/far\.dxf was opened, but:/.test(dlg.text) && /lies far from 0,0/.test(dlg.text) && /fitted around the drawing/.test(dlg.text) && /bottom-left corner/.test(dlg.text), `a plain warning says the artboard was fitted around a drawing far from 0,0 and how an exported DXF measures: "${dlg.text.replace(/\s+/g, ' ').trim().slice(0, 200)}"`);
  check(same(dlg.buttons, ['OK']) && dlg.buttonsInView, 'a message box with OK');
  st = await ed.state();
  check(same([st.artboard.x, st.artboard.y, st.artboard.w, st.artboard.h], [1520, 3040, 10, 6]), `the artboard is the drawing rounded out to whole inches: x ${st.artboard.x}, y ${st.artboard.y}, ${st.artboard.w} x ${st.artboard.h}`);
  check(within(await drawingBox(), [1520, 3040, 1530, 3046]), `the part is where the file says (${fmt(await drawingBox())}): its coordinates are not changed`);
  let board = await artboardOnScreen();
  check(board.inside && board.fill >= 0.5, `after File > Open the view fits the artboard: it fills ${(board.fill * 100).toFixed(0)} % of the window, all of it in view`);
  await shotBoth(page, 'jdvector-import-dxf-far');
  await ed.pressButton('OK');
  await ed.waitNoDialog();

  // File > Place of a DXF with layers that are off or frozen: those layers and their items stay out (as in File > Open), and a note says so
  {
    const beforeOff = await ed.state();
    await placeFile(DUCT, 'menu');
    await ed.waitDialog('Choose the units');
    await ed.dialogInput('Units').selectOption('mm');
    await page.keyboard.press('Enter');
    await ed.waitDialog('Placed with warnings');
    const note = (await ed.dialog()).text;
    check(/layers that are off or frozen/.test(note), `the note says items on off or frozen layers were left out: "${note.replace(/\s+/g, ' ').slice(0, 160)}"`);
    await ed.pressButton('OK');
    await ed.waitNoDialog();
    st = await until((s) => s.steps === beforeOff.steps + 1, 'duct.dxf to be placed');
    const names = st.layers[0].items.slice(beforeOff.layers[0].items.length).map((i) => i.name);
    check(names.length > 0 && names.includes('CUT') && !names.includes('OFF') && !names.includes('FROZEN'), `only the visible DXF layers came in (${names.join(', ')}): OFF and FROZEN stay out`);
    await page.keyboard.press('Control+z');
    await until((s) => s.steps === beforeOff.steps, 'the placement to be undone');
  }

  // the usual case keeps today's artboard: it reaches back to 0,0, so the coordinates of the file stay exact
  await openFile(NEAR);
  // (drawing tabs: the file opens as a tab of its own, nothing is asked)
  st = await until((s) => s.title === '• near - AlmostVector', 'near.dxf to open');
  check((await ed.dialogCount()) === 0 && (await ed.toasts()).length === 0, 'a drawing near the origin says nothing');
  check(same([st.artboard.x, st.artboard.y, st.artboard.w, st.artboard.h], [0, 0, 12, 7]), `its artboard keeps 0,0 as its bottom-left corner and covers the drawing: ${st.artboard.w} x ${st.artboard.h} from (${st.artboard.x}, ${st.artboard.y})`);
  board = await artboardOnScreen();
  check(board.inside && board.fill >= 0.5, `and the view fits that artboard too (${(board.fill * 100).toFixed(0)} % of the window)`);

  noErrors(errors);
} finally {
  await ed.close();
}
