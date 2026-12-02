// Big sheets (the QA round): a PNG starts at the largest of 300 / 150 / 72 pixels per inch that the size limits allow for the artboard asked
// for, and says how many pixels that makes; a PDF page over 200 inches (14,400 points) on a side is written and then the person is told
// that some readers will not show it. Real File menu, real dialogs, real keys; the files are read back by qpdf and Pillow.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { startEditor, check, noErrors, shotBoth } from './helpers/editor.mjs';
import { ROOT } from './lib.mjs';
import { serializeDoc } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const within = (a, b, eps = 1e-3) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);

const OUT = path.join(ROOT, 'scratch', 'bigsheet-check');
fs.mkdirSync(OUT, { recursive: true });
const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, ...opts });
const pngInfo = (file) => {
  const r = run('python3', ['-I', path.join(ROOT, 'e2e/helpers/png_check.py'), file]);
  if (r.status !== 0) throw new Error(`FAIL: png_check.py: ${r.stderr}`);
  return JSON.parse(r.stdout);
};
const pdfOps = (file) => {
  const r = run('python3', ['-I', path.join(ROOT, 'test/oracle/pdf_ops.py')], { input: fs.readFileSync(file) });
  if (r.status !== 0) throw new Error(`FAIL: pdf_ops.py: ${r.stderr}`);
  return JSON.parse(r.stdout);
};

// ───────────── a drawing with four artboards of very different sizes ─────────────
const BOARDS = [
  { id: 'ab1', name: 'Bracket', x: 0, y: 0, w: 11, h: 8.5 }, // 300 ppi: 3,300 x 2,550
  { id: 'ab2', name: 'Table', x: 20, y: 0, w: 36, h: 48 }, // 300 ppi is 155 million pixels; 150 ppi is 39 million: 150
  { id: 'ab3', name: 'Sheet', x: 100, y: 0, w: 48, h: 96 }, // 150 ppi is 7,200 x 14,400 = 103.7 million pixels, one step over: 72
  { id: 'ab4', name: 'Wide', x: 200, y: 0, w: 250, h: 40 }, // 72 ppi is 18,000 pixels wide, over the side limit of 16,384; and a PDF page over 200 inches
];
const doc = createDoc({ w: 11, h: 8.5, name: 'Big sheets' });
doc.artboards = BOARDS.map((b) => ({ ...b }));
BOARDS.forEach((b, i) => {
  doc.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: b.x + b.w / 2, cy: b.y + b.h / 2, w: b.w / 2, h: b.h / 2, r: 0, rot: 0 }, { fill: { color: '#e2574a' }, stroke: { color: '#222222', width: 1 / 72 } }), id: `p${i + 2}`, name: b.name });
});
doc.nextId = 10;
const BIG = 'C:\\Jobs\\big.jdv';

const ed = await startEditor({ fakeHost: { files: { [BIG]: serializeDoc(doc) } } });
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
const waitHost = async (read, pred, what, ms = 20000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await read();
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what}: ${JSON.stringify(v).slice(0, 300)}`);
    await page.waitForTimeout(40);
  }
};
const calls = async (name) => (await host.log()).filter((c) => c.call === name);
const quiet = () => page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 12000 });
const waitToast = async (re, what) => {
  const t0 = Date.now();
  for (;;) {
    const t = (await ed.toasts()).find((x) => re.test(x.text));
    if (t) return t;
    if (Date.now() - t0 > 8000) throw new Error(`FAIL: no message for ${what}: ${JSON.stringify((await ed.toasts()).map((x) => x.text))}`);
    await page.waitForTimeout(30);
  }
};
async function fetchOut(diskPath) {
  const bytes = await host.file(diskPath);
  if (!bytes) throw new Error(`FAIL: nothing was written to ${diskPath}`);
  const local = path.join(OUT, diskPath.split('\\').pop());
  fs.writeFileSync(local, bytes);
  return local;
}
const checkedRadio = () => page.evaluate(() => [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('input[type=radio]:checked')?.closest('label').textContent.trim() ?? null);
const sizeLine = () => page.evaluate(() => [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('.jdv-sizeline')?.textContent ?? '');
const boardLabels = () => ed.dialogInput('Artboard').evaluate((s) => [...s.options].map((o) => o.textContent));
const pickBoard = async (name) => {
  const labels = await boardLabels();
  const label = labels.find((l) => l.startsWith(`${name} (`));
  if (!label) throw new Error(`FAIL: no artboard "${name}" in ${JSON.stringify(labels)}`);
  await ed.dialogInput('Artboard').selectOption({ label });
};
const exportFrom = (id) => ed.menu('File', id, 'Export');
const snapshot = async () => {
  const s = await ed.state();
  return { title: s.title, dirty: s.dirty, steps: s.steps, undo: s.undo, file: s.file.path };
};

try {
  await host.next({ open: [BIG] });
  await ed.menu('File', 'file.open');
  await until((s) => s.title === 'big.jdv - AlmostVector', 'big.jdv to open');
  const base = await snapshot();
  check(base.dirty === false, 'big.jdv: four artboards (Bracket 11" x 8 1/2", Table 36" x 48", Sheet 48" x 96", Wide 250" x 40"), saved');

  // ═════════ PNG: the dialog starts on the best resolution the limits allow for the artboard ═════════
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  const labels = await boardLabels();
  check(labels.length === 4 && labels[0].startsWith('Bracket (') && labels[3].startsWith('Wide ('), `the dialog asks which artboard: ${labels.join(' | ')}`);
  check((await checkedRadio()) === '300 pixels per inch (print)' && (await sizeLine()) === 'The picture will be 3,300 x 2,550 pixels (11" x 8 1/2" at 300 pixels per inch)', `Bracket: 300 pixels per inch, and the dialog says the size: "${await sizeLine()}"`);
  await pickBoard('Table');
  check((await checkedRadio()) === '150 pixels per inch (draft print)' && (await sizeLine()) === 'The picture will be 5,400 x 7,200 pixels (36" x 48" at 150 pixels per inch)', `Table: 300 would be 155 million pixels, so it starts on 150: "${await sizeLine()}"`);
  await pickBoard('Sheet');
  check((await checkedRadio()) === '72 pixels per inch (screen)' && (await sizeLine()) === 'The picture will be 3,456 x 6,912 pixels (48" x 96" at 72 pixels per inch)', `Sheet (4' x 8'): 150 would be 103.7 million pixels, over the limit of 100 million, so it starts on 72: "${await sizeLine()}"`);
  check(((await ed.dialog()).error || '') === '' && (await ed.dialog()).buttonsInView, 'and the dialog has nothing to complain about');
  await pickBoard('Wide');
  check((await checkedRadio()) === '72 pixels per inch (screen)' && (await sizeLine()) === 'The picture will be 18,000 x 2,880 pixels (250" x 40" at 72 pixels per inch)', `Wide: not even 72 fits; it starts on 72 and says the size: "${await sizeLine()}"`);
  await shotBoth(page, 'jdvector-export-png-wide');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(150);
  let dlg = await ed.dialog();
  check(dlg.title === 'EXPORT PNG' && dlg.error === 'That picture would be 18,000 x 2,880 pixels. A side can be 16,384 pixels at the most, so use a lower resolution', `Export says why that cannot be made and stays open: "${dlg.error}"`);
  check((await calls('exportFile')).length === 0, 'and no Save dialog came');
  await pickBoard('Bracket');
  check((await checkedRadio()) === '300 pixels per inch (print)', 'back to the Bracket: until a resolution is picked, the one the dialog starts on follows the artboard');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // the Bracket at the best resolution is written; what was the default is not remembered as a choice
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  check((await checkedRadio()) === '300 pixels per inch (print)', 'the next time the dialog starts on 300 for the Bracket again (nothing was chosen)');
  await host.next({ save: ['C:\\Out\\bracket.png'] });
  await page.keyboard.press('Enter');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\bracket.png', 'the PNG to be written');
  const png = pngInfo(await fetchOut('C:\\Out\\bracket.png'));
  check(png.ok && within(png.size, [3300, 2550], 0) && Math.abs(png.dpi[0] - 300) < 0.05, `Pillow reads ${png.size[0]} x ${png.size[1]} pixels at ${png.dpi[0].toFixed(2)} dpi: the size the dialog said`);
  await waitToast(/^PNG image saved: C:\\Out\\bracket\.png$/, 'the saved message');
  await quiet();
  await exportFrom('file.exportPng');
  await ed.waitDialog('EXPORT PNG');
  await pickBoard('Table');
  check((await checkedRadio()) === '150 pixels per inch (draft print)', 'an export at the usual resolution does not tie the next artboard to it: Table starts on 150 again');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check(same(await snapshot(), base), 'a picture is not a Save: the drawing is as it was');

  // ═════════ PDF: a page over 200 inches is written, and then the person is told ═════════
  await host.clearLog();
  await exportFrom('file.exportPdf');
  await ed.waitDialog('EXPORT PDF');
  await pickBoard('Wide');
  await host.next({ save: ['C:\\Out\\wide.pdf'] });
  await ed.pressButton('Export');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\wide.pdf', 'the PDF to be written');
  await ed.waitDialog('Exported with warnings');
  dlg = await ed.dialog();
  const words = dlg.text.replace(/\s+/g, ' ').trim();
  check(/^wide\.pdf was saved, but:/.test(words), `the box opens with a sentence of its own, as the other problem boxes do: "${words.slice(0, 40)}"`);
  check(/The page is 250" x 40" \(18,000 x 2,880 points\)/.test(words), `the box gives the size of the page in the units of the drawing, joined with " x ": "${words.slice(0, 160)}"`);
  check(/Some PDF readers cannot show a page larger than 200" \(14,400 points\) on a side/.test(words), 'and says that some PDF readers cannot show pages that large, and what the limit is');
  check(!/saved anyway/.test(words) && same(dlg.buttons, ['OK']) && dlg.buttonsInView, 'the intro already says the file was saved, so nothing says it twice; OK is the only answer');
  await shotBoth(page, 'jdvector-export-pdf-large');
  const pdf = await fetchOut('C:\\Out\\wide.pdf');
  check(run('qpdf', ['--check', pdf]).status === 0, 'the file is there and qpdf finds it well-formed');
  check(within(pdfOps(pdf).pages[0].mediabox, [0, 0, 18000, 2880], 0.01), 'its page is 18,000 x 2,880 points: the whole artboard');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.toasts()).some((t) => /^PDF file saved: C:\\Out\\wide\.pdf$/.test(t.text)), 'the saved message was shown too');
  await quiet();

  // 200 inches on the nose is allowed; a page that every reader shows says nothing
  await exportFrom('file.exportPdf');
  await ed.waitDialog('EXPORT PDF');
  await pickBoard('Table');
  await host.next({ save: ['C:\\Out\\table.pdf'] });
  await ed.pressButton('Export');
  await waitHost(() => host.lastExport(), (e) => e?.path === 'C:\\Out\\table.pdf', 'the PDF of the table to be written');
  await waitToast(/^PDF file saved: C:\\Out\\table\.pdf$/, 'the saved message');
  await page.waitForTimeout(300);
  check((await ed.dialogCount()) === 0, 'a 36" x 48" page: the file is saved and nothing else is said');
  check(same(await snapshot(), base), 'an export is not a Save: the drawing is as it was');

  noErrors(errors);
} finally {
  await ed.close();
}
