// Files, with a stand-in for the desktop bridge (e2e/helpers/fakehost.mjs: the same calls and answers as src/host.js documents):
// the window title and the unsaved mark, Save / Save As / Open / Open Recent / New, the "Unsaved changes" question with its three
// answers, a save that fails, files that cannot be read, files that open with warnings, autosave and the offer to recover after a
// crash, what the shell asks when it closes the window, files dropped on the window or handed over by the shell, and what is
// written to the preferences file (the folder the file dialogs start in, the keys other programs keep there).
import { startEditor, check, noErrors, shotBoth } from './helpers/editor.mjs';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

// ───────────── the files on the "disk" ─────────────
const bracket = createDoc({ w: 17, h: 11, name: 'Bracket' });
bracket.layers[0].items.push(
  { ...makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 2, h: 2, r: 0, rot: 0 }), id: 'p2', name: 'Plate' },
  { ...makeShapePath({ kind: 'rect', cx: 8, cy: 5, w: 3, h: 1, r: 0, rot: 0 }), id: 'p3', name: 'Lug' },
);
bracket.nextId = 4;
const other = createDoc({ w: 24, h: 36, name: 'Sheet B' });
other.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: 6, cy: 6, w: 3, h: 3, r: 0, rot: 0 }), id: 'p2', name: 'Cover' });
other.nextId = 3;
const noVersion = JSON.stringify({ format: 'jdvector', doc: createDoc({ w: 8.5, h: 11, name: 'Old file' }) });

const BRACKET = 'C:\\Jobs\\bracket.jdv';
const BRACKET_OLD = 'C:\\Old\\bracket.jdv';
const OTHER = 'C:\\Jobs\\other.jdv';
const BROKEN = 'C:\\Jobs\\broken.jdv';
const WRONG = 'C:\\Jobs\\wrong.jdv';
const TXT = 'C:\\Jobs\\notes.txt';
const WARN = 'C:\\Jobs\\old-format.jdv';
const GONE = 'C:\\Jobs\\gone.jdv';
const now = Date.now();
const bracketText = serializeDoc(bracket);
const otherText = serializeDoc(other);

const ed = await startEditor({
  fakeHost: {
    files: {
      [BRACKET]: bracketText,
      [BRACKET_OLD]: serializeDoc(createDoc({ w: 11, h: 8.5, name: 'Old bracket' })),
      [OTHER]: otherText,
      [BROKEN]: '{ this is not a drawing',
      [WRONG]: JSON.stringify({ hello: 'world' }),
      [TXT]: 'Call the supplier about the 14 gauge.',
      [WARN]: noVersion,
      [GONE]: bracketText,
    },
    recent: [
      { path: BRACKET, name: 'bracket.jdv', time: now - 1000 },
      { path: BRACKET_OLD, name: 'bracket.jdv', time: now - 2000 },
      { path: GONE, name: 'gone.jdv', time: now - 3000 },
    ],
    prefs: { hub: { theme: 'keep me' }, jdvector: { custom: 'keep me too' } },
  },
});
const { page, errors, host } = ed;

/** Polls an editor's state (the first one unless `who` is given) until `pred` holds. */
async function until(pred, what, ms = 6000, who = ed) {
  const t0 = Date.now();
  for (;;) {
    const st = await who.state();
    if (pred(st)) return st;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what} (title "${st.title}", dirty ${st.dirty})`);
    await who.page.waitForTimeout(40);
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
const names = async () => (await ed.state()).layers.flatMap((l) => l.items.map((i) => i.name));
const toastTexts = async () => (await ed.toasts()).map((t) => t.text);
const read = async (path) => parseJdv((await host.files())[path]);
/** Moves the object under `pt` by (dx, dy) inches with the mouse (select it, drag it): a real edit that leaves the drawing unsaved. */
async function edit(pt, dx = 1, dy = 0) {
  await ed.click(pt);
  await ed.drag(pt, [pt[0] + dx, pt[1] + dy]);
}
/** Waits until no message is on screen, so "no message was shown" can be told from "an older one is still fading". */
const quiet = async () => {
  await page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 9000 });
};
/** The text of the Open Recent submenu as shown: [label, ...] without the separator and "Clear Recent Files". */
const recentLabels = async () => (await ed.menuItems('File', 'Open Recent')).map((i) => i.label);

try {
  // ═════════ the window title, the unsaved mark ═════════
  let st = await ed.state();
  check(st.title === 'Untitled - AlmostVector' && !st.dirty, 'a new window: "Untitled - AlmostVector", nothing unsaved');
  const first = await host.log();
  check(first.some((c) => c.call === 'setTitle' && c.title === 'Untitled - AlmostVector') && first.some((c) => c.call === 'setDirty' && c.dirty === false), 'the shell is told the title and that nothing is unsaved');
  await ed.addRects([{ x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' }]);
  st = await ed.state();
  check(st.title === '• Untitled - AlmostVector' && st.dirty, 'a change: "• Untitled - AlmostVector"');
  await waitHost(() => calls('setDirty'), (l) => l.some((c) => c.dirty === true), 'setDirty(true)');
  check((await calls('setTitle')).some((c) => c.title === '• Untitled - AlmostVector'), 'the shell gets the new title with the mark');

  // ═════════ Save a drawing that has no file yet ═════════
  await page.keyboard.press('Control+s');
  await waitHost(() => calls('exportFile'), (l) => l.length === 1, 'the save dialog');
  let exp = (await calls('exportFile'))[0];
  check(exp.defaultName === 'Untitled.jdv' && exp.filters?.[0]?.extensions?.includes('jdv'), `Ctrl+S on a new drawing asks where: the dialog starts with "${exp.defaultName}" and offers .jdv`);
  st = await ed.state();
  check(st.dirty && !(await toastTexts()).some((t) => /saved/.test(t)), 'a cancelled dialog changes nothing: still unsaved, no message');
  await host.next({ save: ['C:\\Jobs\\duct.jdv'] });
  await page.keyboard.press('Control+s');
  st = await until((s) => !s.dirty && s.title === 'duct.jdv - AlmostVector', 'the drawing to be saved');
  check(true, `after saving: "${st.title}"`);
  check((await toastTexts()).includes('Drawing saved: C:\\Jobs\\duct.jdv'), 'a message says "Drawing saved: C:\\Jobs\\duct.jdv"');
  let r = await read('C:\\Jobs\\duct.jdv');
  check(r.doc && r.warnings.length === 0 && r.doc.layers[0].items.length === 1 && r.doc.artboards[0].w === 11, 'the file on disk is the drawing (one rectangle, 11" wide artboard) and reads back without a warning');
  check((await host.recent())[0]?.path === 'C:\\Jobs\\duct.jdv', 'it heads the list of recent files');
  let prefs = await waitHost(() => host.prefs(), (p) => p.jdvector?.lastDir === 'C:\\Jobs', 'the folder to be remembered');
  check(prefs.jdvector.lastDir === 'C:\\Jobs', 'the folder is kept for the next file dialog (prefs.jdvector.lastDir)');
  check(prefs.hub?.theme === 'keep me' && prefs.jdvector.custom === 'keep me too' && prefs.jdvector.prefs?.units === 'frac', 'what other programs keep in the same file is not touched');
  check(Object.keys(await host.autosaves()).length === 0, 'no autosave copy is left');
  // undo history survives a save
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.dirty && st.layers[0].items.length === 0 && st.title === '• duct.jdv - AlmostVector', 'Ctrl+Z after saving still undoes: the rectangle is gone and the drawing is unsaved again');
  await page.keyboard.press('Control+Shift+z');
  st = await ed.state();
  check(!st.dirty && st.layers[0].items.length === 1, 'Ctrl+Shift+Z brings it back, and the drawing is the saved one again');

  // ═════════ Save again: in place ═════════
  await ed.settle();
  await ed.click([2, 5.75]);
  await ed.drag([2, 5.75], [3, 5.75]);
  check((await ed.state()).dirty, 'moving the rectangle makes the drawing unsaved');
  const exportsBefore = (await calls('exportFile')).length;
  await page.keyboard.press('Control+s');
  await until((s) => !s.dirty, 'the in-place save');
  const w = (await calls('writeFile')).at(-1);
  check(w.path === 'C:\\Jobs\\duct.jdv' && w.overwrite === true && (await calls('exportFile')).length === exportsBefore, 'Save writes over the same file, with no dialog');
  r = await read('C:\\Jobs\\duct.jdv');
  check(Math.abs(r.doc.layers[0].items[0].shape.cx - 3) < 0.02, 'and the file has the moved rectangle (its centre went from 2" to 3")');

  // ═════════ Save As ═════════
  await host.next({ save: ['C:\\Jobs\\duct-2.jdv'] });
  await page.keyboard.press('Control+Shift+s');
  await until((s) => s.title === 'duct-2.jdv - AlmostVector', 'Save As');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'C:\\Jobs\\duct.jdv', 'Save As starts in the folder of the file it has now');
  check((await host.files())['C:\\Jobs\\duct-2.jdv'] && (await host.files())['C:\\Jobs\\duct.jdv'], 'both files are on disk: the first is left as it was');
  check((await host.recent())[0].path === 'C:\\Jobs\\duct-2.jdv', 'and the new one is first in the recent list');

  // ═════════ Open ═════════
  await host.next({ open: [BRACKET] });
  await page.keyboard.press('Control+o');
  st = await until((s) => s.title === 'bracket.jdv - AlmostVector', 'Open');
  const imp = (await calls('importFile')).at(-1);
  check(imp.filters?.[0]?.extensions?.includes('jdv'), 'Ctrl+O shows the host\'s open dialog with .jdv files');
  check(st.artboard.w === 17 && st.artboard.h === 11 && st.artboard.name === 'Bracket', 'the drawing in the file is in the window: a 17" x 11" artboard called Bracket');
  check(same(await names(), ['Plate', 'Lug']), 'its objects are in the Layers panel: Plate, Lug');
  check(!st.dirty && st.steps === 0 && st.undo === null, 'it is not unsaved and has no undo history of its own to undo');
  const corner = await ed.point([0, 0]);
  const far = await ed.point([17, 11]);
  const cv = await page.locator('.jdv-canvas').boundingBox();
  check(corner[0] >= cv.x && far[0] <= cv.x + cv.width && far[1] >= cv.y && corner[1] <= cv.y + cv.height, 'the whole artboard is in view');
  check((await host.recent())[0].path === BRACKET, 'the file heads the recent list');


  // ═════════ opening adds a tab; the "Unsaved changes" question is asked when an unsaved drawing is closed ═════════
  const tabNames = () => page.evaluate(() => [...document.querySelectorAll('.jdv-doctab .jdv-doctab-name')].map((t) => t.textContent));
  await page.locator('.jdv-doctab', { hasText: 'duct-2.jdv' }).locator('.jdv-doctab-x').click(); // the drawing Save As made is clean: it closes without a question
  for (let i = 0; i < 50 && !same(await tabNames(), ['bracket.jdv']); i++) await page.waitForTimeout(40);
  check(same(await tabNames(), ['bracket.jdv']) && (await ed.dialogCount()) === 0, 'closing the saved duct-2.jdv tab asks nothing: only bracket.jdv is left');
  await edit([3, 3]); // Plate (2" square at 3", 3") moves 1" right
  st = await ed.state();
  check(st.dirty && st.title === '• bracket.jdv - AlmostVector', 'Plate was moved: "• bracket.jdv - AlmostVector"');
  await quiet();
  await host.next({ open: [OTHER] });
  await page.keyboard.press('Control+o');
  st = await until((s2) => s2.title === 'other.jdv - AlmostVector', 'other.jdv opened in a tab');
  check((await ed.dialogCount()) === 0 && same(await tabNames(), ['bracket.jdv', 'other.jdv']), 'Ctrl+O on unsaved work asks nothing: other.jdv opens in a tab beside bracket.jdv');
  check(st.artboard.name === 'Sheet B' && st.artboard.w === 24 && st.artboard.h === 36 && same(await names(), ['Cover']) && !st.dirty, 'other.jdv is open (24" x 36" Sheet B, Cover), nothing unsaved in it');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.title === 'other.jdv - AlmostVector' && same(await names(), ['Cover']), 'Ctrl+Z in other.jdv does not touch bracket.jdv\'s moved Plate (each drawing has its own history)');
  await edit([6, 6]); // Cover
  st = await ed.state();
  check(st.dirty && st.title === '• other.jdv - AlmostVector', 'Cover was moved: "• other.jdv - AlmostVector"');
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  let dlg = await ed.dialog();
  check(dlg.text.trim() === 'Save changes to other.jdv?', `Ctrl+W on unsaved work asks: "${dlg.text.trim()}"`);
  check(same(dlg.buttons, ['Save', "Don't Save", 'Cancel']) && dlg.primary === 'Save' && /primary/.test(dlg.focus), 'the answers are Save, Don\'t Save, Cancel; Save is the one Enter chooses');
  check(dlg.buttonsInView, 'and all three buttons are in view');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === '• other.jdv - AlmostVector' && same(await tabNames(), ['bracket.jdv', 'other.jdv']), 'Cancel: both tabs are as they were, other.jdv still unsaved');
  check((await toastTexts()).length === 0, 'and nothing is said');
  for (const how of ['Escape', 'the X']) {
    await page.keyboard.press('Control+w');
    await ed.waitDialog('Unsaved changes');
    if (how === 'Escape') await page.keyboard.press('Escape');
    else await page.click('.jdv-shade .jdv-dlg-x');
    await ed.waitNoDialog();
    st = await ed.state();
    check(st.title === '• other.jdv - AlmostVector' && same(await tabNames(), ['bracket.jdv', 'other.jdv']), `${how} answers Cancel`);
  }
  check(((await host.files())[OTHER]) === otherText, 'and other.jdv on disk is not touched');
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  await ed.pressButton("Don't Save");
  st = await until((s2) => s2.title === '• bracket.jdv - AlmostVector', "Don't Save closes other.jdv");
  check(same(await tabNames(), ['bracket.jdv']) && same(await names(), ['Plate', 'Lug']) && st.dirty, "Don't Save: other.jdv is closed, bracket.jdv is up with its moved Plate, still unsaved");
  check((await host.files())[OTHER] === otherText, 'and the moved Cover was thrown away: other.jdv on disk is as it was');

  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  check((await ed.dialog()).text.trim() === 'Save changes to bracket.jdv?', 'the question names the drawing: bracket.jdv');
  await page.keyboard.press('Enter'); // the default answer: Save
  st = await until((s2) => s2.title === 'Untitled - AlmostVector', 'Save, then close bracket.jdv');
  r = await read(BRACKET);
  check(Math.abs(r.doc.layers[0].items[0].shape.cx - 4) < 0.02, 'Save (Enter): bracket.jdv on disk has the moved Plate (its centre went from 3" to 4"), and the tab was closed');
  check((await toastTexts()).includes(`Drawing saved: ${BRACKET}`) && same(await tabNames(), ['Untitled']) && !st.dirty, 'the message says it was saved; the last tab closed, so one fresh Untitled is left');
  await host.putFile(BRACKET, bracketText); // the disk as it was seeded
  await host.next({ open: [BRACKET] });
  await page.keyboard.press('Control+o');
  st = await until((s2) => s2.title === 'bracket.jdv - AlmostVector', 'bracket.jdv opened over the untouched Untitled');
  check(same(await tabNames(), ['bracket.jdv']) && same(await names(), ['Plate', 'Lug']), 'Open replaces a lone untouched Untitled: one tab, bracket.jdv');

  // New: no question (nothing is replaced); closing an unsaved new drawing asks, and a cancelled Save As cancels the close
  await ed.menu('File', 'New…');
  await ed.waitDialog('NEW DOCUMENT');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check(!(await ed.dialogCount()) && same(await tabNames(), ['bracket.jdv']), 'Cancel in the New Document box changes nothing');
  await ed.menu('File', 'New…');
  await ed.waitDialog('NEW DOCUMENT');
  await ed.dialogField('Name').fill('Fresh');
  await ed.pressButton('Create');
  st = await until((s2) => s2.title === 'Fresh - AlmostVector', 'the new drawing');
  check((await ed.dialogCount()) === 0 && same(await tabNames(), ['bracket.jdv', 'Fresh']), 'File > New: after Create a tab is added and no question is asked');
  check(st.artboard.name === 'Fresh' && st.artboard.w === 11 && st.artboard.h === 8.5 && !st.dirty && st.layers[0].items.length === 0 && st.file.path === null, 'a new empty 11" x 8.5" drawing called Fresh, with no file yet');
  await ed.addRects([{ x: 2, y: 2, w: 3, h: 2 }]);
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  check((await ed.dialog()).text.trim() === 'Save changes to Fresh?', 'for a drawing with no file the question names it: Fresh');
  await ed.pressButton('Save');
  await waitHost(() => calls('exportFile'), (l) => l.length >= 3, 'the Save As box'); // duct, duct-2 and the one just now
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'Fresh.jdv', `Save As starts with the drawing's name: "${exp.defaultName}"`);
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === '• Fresh - AlmostVector' && st.dirty && st.layers[0].items.length === 1 && same(await tabNames(), ['bracket.jdv', 'Fresh']), 'Save As cancelled: the close is cancelled too, Fresh stays and is still unsaved');
  await host.next({ save: ['C:\\Jobs\\fresh.jdv'] });
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  await ed.pressButton('Save');
  st = await until((s2) => s2.title === 'bracket.jdv - AlmostVector', 'Save As, then close Fresh');
  r = await read('C:\\Jobs\\fresh.jdv');
  check(r.doc && r.doc.layers[0].items.length === 1 && r.doc.artboards[0].name === 'Fresh', 'Save As given a name: fresh.jdv holds the Fresh drawing, then its tab was closed');

  // ═════════ saving that fails ═════════
  await edit([3, 3]); // bracket.jdv was just opened again: Plate is at 3" and moves to 4"
  st = await ed.state();
  check(st.dirty && st.title === '• bracket.jdv - AlmostVector', 'bracket.jdv is edited again');
  await quiet();
  await host.fail('There is not enough space on the disk.');
  await page.keyboard.press('Control+s');
  await ed.waitDialog('Saving failed');
  dlg = await ed.dialog();
  check(dlg.text.trim() === 'bracket.jdv could not be saved: There is not enough space on the disk.' && same(dlg.buttons, ['OK']), `Ctrl+S that fails says why: "${dlg.text.trim()}"`);
  await shotBoth(page, 'jdvector-editor-files-failed');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.dirty && st.title === '• bracket.jdv - AlmostVector' && !(await toastTexts()).some((t) => /Drawing saved/.test(t)), 'after OK the drawing is still unsaved and no "saved" message was shown');
  check((await host.files())[BRACKET] === bracketText, 'the file on disk is as it was');
  await host.next({ save: ['C:\\Jobs\\elsewhere.jdv'] }); // the dialog is answered, the write fails
  await page.keyboard.press('Control+Shift+s');
  await ed.waitDialog('Saving failed');
  check((await ed.dialog()).text.trim() === 'bracket.jdv could not be saved: There is not enough space on the disk.', 'Save As that fails says the same');
  await page.keyboard.press('Escape'); // Escape closes the message like OK does
  await ed.waitNoDialog();
  check((await ed.state()).dirty, 'and the drawing is still unsaved');
  await host.fail(null);
  await page.keyboard.press('Control+s');
  st = await until((s2) => !s2.dirty, 'Save once the disk works again');
  check((await toastTexts()).includes(`Drawing saved: ${BRACKET}`) && Math.abs((await read(BRACKET)).doc.layers[0].items[0].shape.cx - 4) < 0.02, 'Save works again: "Drawing saved: C:\\Jobs\\bracket.jdv", Plate at 4" in the file');
  await host.putFile(BRACKET, bracketText); // the disk as it was seeded

  // ═════════ files that cannot be opened: no question, no change ═════════
  await edit([4, 3]); // unsaved again: if a bad file asked the question first, the flow would see a dialog
  await quiet();
  const tryOpen = async (path) => {
    await host.next({ open: [path] });
    await page.keyboard.press('Control+o');
    const t0 = Date.now();
    for (;;) {
      const t = (await ed.toasts()).find((x) => x.kind.includes('error'));
      if (t) return t.text;
      if (Date.now() - t0 > 5000) throw new Error(`FAIL: no error message for ${path}`);
      await page.waitForTimeout(30);
    }
  };
  let msg = await tryOpen(BROKEN);
  check(msg === 'Could not open broken.jdv: The file is damaged or was cut off before the end, so the drawing cannot be read', `a file cut off: "${msg}"`);
  check((await ed.dialogCount()) === 0, 'no question about the unsaved drawing: nothing is replaced');
  await quiet();
  msg = await tryOpen(WRONG);
  check(msg === 'Could not open wrong.jdv: This is not a AlmostVector drawing (it does not say so at the start of the file)', `JSON that is not a drawing: "${msg}"`);
  await quiet();
  msg = await tryOpen(TXT);
  check(/^Could not open notes\.txt: AlmostVector opens \.jdv.* files$/.test(msg), `a kind nothing can read: "${msg}"`);
  st = await ed.state();
  check(st.title === '• bracket.jdv - AlmostVector' && same(await names(), ['Plate', 'Lug']) && st.dirty && (await ed.dialogCount()) === 0, 'after three failures the window is as it was: bracket.jdv, unsaved, no dialog');
  check((await ed.toasts()).every((t) => t.kind.includes('error')), 'the failures were shown as errors');
  await quiet();

  // a file that opens, with a note: the drawing is open first, the list of what was odd follows
  await host.next({ open: [WARN] });
  await page.keyboard.press('Control+o');
  await ed.waitDialog('Opened with warnings'); // the file reads fine and opens in a tab: nothing is asked about the unsaved drawing beside it
  dlg = await ed.dialog();
  check(/old-format\.jdv was opened, but:/.test(dlg.text) && /Warning: The file has no usable version number; it was read as version 1\./.test(dlg.text) && same(dlg.buttons, ['OK']), `a file with a note opens, and says so: "${dlg.text.replace(/\s+/g, ' ').trim()}"`);
  st = await ed.state();
  check(st.title === 'old-format.jdv - AlmostVector' && st.artboard.name === 'Old file' && !st.dirty, 'behind the box the drawing is open: old-format.jdv, "Old file"');
  await shotBoth(page, 'jdvector-editor-files-warnings');
  await ed.pressButton('OK');
  await ed.waitNoDialog();

  // a reader for another kind (part B adds SVG and DXF the same way): the result is a new drawing that is not on disk yet
  await host.putFile('C:\\Jobs\\sample.jdtest', 'whatever the reader makes of it');
  await page.evaluate((json) => {
    window.jdvector.app.readers.set('jdtest', async () => ({ doc: JSON.parse(json), warnings: [{ severity: 'Note', text: 'Two lines were joined.' }, 'A curve was approximated.'] }));
  }, JSON.stringify(createDoc({ w: 20, h: 10, name: 'Imported' })));
  await host.next({ open: ['C:\\Jobs\\sample.jdtest'] });
  await page.keyboard.press('Control+o');
  await ed.waitDialog('Opened with warnings');
  dlg = await ed.dialog();
  check(/sample\.jdtest was opened, but:/.test(dlg.text) && /Note: Two lines were joined\./.test(dlg.text) && /Warning: A curve was approximated\./.test(dlg.text), 'every line starts with its word: "Note: ..." and "Warning: ..."');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === '• sample - AlmostVector' && st.dirty && st.file.path === null && st.artboard.w === 20 && st.artboard.name === 'Imported', 'another kind opens as a new drawing called "sample": unsaved, no file, 20" x 10"');
  await host.next({ save: ['C:\\Jobs\\sample.jdv'] });
  await page.keyboard.press('Control+s');
  st = await until((s2) => s2.title === 'sample.jdv - AlmostVector', 'Save of the imported drawing');
  exp = (await calls('exportFile')).at(-1);
  check(exp.defaultName === 'sample.jdv' && (await read('C:\\Jobs\\sample.jdv')).doc.artboards[0].name === 'Imported', 'Save asks where (it has no file), starting at "sample.jdv"; the .jdv holds the drawing');
  const filters = await page.evaluate(() => {
    const a = window.jdvector.app;
    const had = a.readers.has('dxf');
    if (!had) a.readers.set('dxf', async () => ({ doc: null, warnings: ['x'] }));
    const f = a.files.openFilters();
    if (!had) a.readers.delete('dxf');
    return f;
  });
  check(/^All drawings/.test(filters[0].name) && filters[0].extensions.includes('jdv') && filters[0].extensions.includes('dxf') && filters.some((f) => f.extensions.length === 1 && f.extensions[0] === 'dxf'), 'File > Open offers every kind that has a reader: "All drawings", then each kind');

  // ═════════ Open Recent ═════════
  await quiet();
  let labels = await recentLabels();
  check(labels[0] === 'sample.jdv' && labels.at(-1) === 'Clear Recent Files', `Open Recent: the newest first, "Clear Recent Files" last (${labels.length - 1} files)`);
  check(labels.includes(`bracket.jdv  -  C:\\Jobs`) && labels.includes(`bracket.jdv  -  C:\\Old`), 'two files with one name show their folders: "bracket.jdv  -  C:\\Jobs" and "bracket.jdv  -  C:\\Old"');
  check(labels.includes('other.jdv') && labels.includes('gone.jdv') && !labels.includes('other.jdv  -  C:\\Jobs'), 'a name that is unique is shown alone');
  await page.evaluate((p) => {
    const f = JSON.parse(localStorage.getItem('fakehost.files'));
    delete f[p];
    localStorage.setItem('fakehost.files', JSON.stringify(f));
  }, GONE); // somebody deleted it
  await ed.menu('File', 'gone.jdv', 'Open Recent');
  msg = await (async () => {
    const t0 = Date.now();
    for (;;) {
      const t = (await ed.toasts()).find((x) => x.kind.includes('error'));
      if (t) return t.text;
      if (Date.now() - t0 > 5000) throw new Error('FAIL: no message for the missing file');
      await page.waitForTimeout(30);
    }
  })();
  check(/^Could not open gone\.jdv: /.test(msg) && /ENOENT/.test(msg), `a recent file that is gone: "${msg}"`);
  labels = await waitHost(recentLabels, (l) => !l.includes('gone.jdv'), 'the missing file to drop out of the list');
  check(!labels.includes('gone.jdv') && labels.includes('other.jdv'), 'and it drops out of the list');
  await ed.menu('File', 'bracket.jdv  -  C:\\Old', 'Open Recent');
  st = await until((s2) => s2.title === 'bracket.jdv - AlmostVector' && s2.artboard.name === 'Old bracket', 'the recent file to open');
  check(st.file.path === BRACKET_OLD && !st.dirty, 'a recent file opens from the list: the one in C:\\Old (11" x 8.5", "Old bracket"), nothing unsaved');
  await ed.menu('File', 'Clear Recent Files', 'Open Recent');
  await waitHost(() => host.recent(), (l) => l.length === 0, 'the list to be cleared');
  const fileMenu = await ed.menuItems('File');
  check(fileMenu.find((i) => i.id === 'file.openRecent')?.disabled === true, 'after Clear Recent Files the Open Recent entry is greyed out');
  check((await calls('clearRecent')).length === 1, 'the host was asked once to clear the list');

  // ═════════ the busy overlay: only when the work takes a while ═════════
  await page.evaluate(() => {
    window.__busy = [];
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.classList?.contains('jdv-busy')) window.__busy.push(n.textContent);
    }).observe(document.body, { childList: true, subtree: true });
  });
  const busyTexts = () => page.evaluate(() => window.__busy.slice());
  await host.next({ open: [BRACKET] });
  await ed.menu('File', 'file.open');
  await until((s2) => s2.file.path === BRACKET, 'the quick open');
  await host.next({ open: [OTHER] });
  await ed.menu('File', 'file.open');
  await until((s2) => s2.file.path === OTHER, 'the second quick open');
  check((await busyTexts()).length === 0, 'a small file opens with no busy overlay (it never flashes)');
  await page.locator(`.jdv-doctab[title="${BRACKET.replace(/\\/g, "\\\\")}"] .jdv-doctab-x`).click(); // an open file is brought up, not read again: close it (its unsaved Plate is given up) so the slow read shows
  await ed.waitDialog('Unsaved changes');
  await ed.pressButton("Don't Save");
  await ed.waitNoDialog();
  await host.slow(900);
  await ed.menu('File', 'bracket.jdv', 'Open Recent'); // the label has no folder now: C:\Old\ is not in the list any more
  await page.waitForSelector('.jdv-busy', { timeout: 3000 });
  const wait = await page.evaluate(() => {
    const el = document.querySelector('.jdv-busy');
    const r = document.querySelector('.jdv-menubtn').getBoundingClientRect();
    return { text: el.textContent, covers: !!document.elementFromPoint(r.left + 5, r.top + 5)?.closest('.jdv-busy'), cursor: getComputedStyle(el).cursor };
  });
  check(wait.text === 'Opening bracket.jdv…', `a file that takes a while shows "${wait.text}"`);
  check(wait.covers && wait.cursor === 'progress', 'the overlay covers the window (the menu bar cannot be pressed) and the pointer shows progress');
  await until((s2) => s2.file.path === BRACKET, 'the slow open to finish');
  await page.waitForSelector('.jdv-busy', { state: 'detached', timeout: 3000 });
  check(true, 'and the overlay goes away when the file is open');
  // a slow save
  await ed.click([3, 3]);
  await ed.drag([3, 3], [4, 3]);
  check((await ed.state()).dirty, 'the drawing is changed again');
  await host.clearLog();
  await page.keyboard.press('Control+s');
  await page.waitForSelector('.jdv-busy', { timeout: 3000 });
  check((await page.evaluate(() => document.querySelector('.jdv-busy').textContent)) === 'Saving bracket.jdv…', 'a slow save shows "Saving bracket.jdv…"');
  await until((s2) => !s2.dirty, 'the slow save to finish');
  await page.waitForSelector('.jdv-busy', { state: 'detached', timeout: 3000 });
  check((await busyTexts()).length === 2, 'the overlay came up once for the open and once for the save');
  await host.slow(0);
  await host.putFile(BRACKET, bracketText); // the file the way it was, for what follows
  await host.next({ open: [BRACKET_OLD] });
  await ed.menu('File', 'file.open');
  await until((s2) => s2.file.path === BRACKET_OLD && s2.artboard.name === 'Old bracket', 'the old bracket to open again');

  // ═════════ autosave ═════════
  const setAutosave = async (who, minutes) => {
    await who.page.keyboard.press('Control+,');
    await who.waitDialog('PREFERENCES');
    await who.dialogField('Autosave minutes').fill(String(minutes));
    await who.pressButton('OK');
    await who.waitNoDialog();
  };
  const copies = () => host.autosaves();
  const copyDoc = async (name) => parseJdv((await copies())[name].data).doc;
  await setAutosave(ed, 0.02);
  st = await ed.state();
  check(st.prefs.autosaveMinutes === 0.02 && st.title === 'bracket.jdv - AlmostVector', 'Preferences: a copy of unsaved work every 0.02 minutes (1.2 seconds, so the flow does not wait long)');
  await page.waitForTimeout(1800);
  check((await calls('autosaveWrite')).length === 0, 'nothing is unsaved: no copy is made');
  await ed.addRects([{ x: 1, y: 1, w: 2, h: 1 }]); // centre (2", 1.5")
  await waitHost(copies, (a) => a.bracket, 'the first autosave copy', 8000);
  let d = await copyDoc('bracket');
  check(d.layers[0].items.length === 1 && d.artboards[0].name === 'Old bracket', 'an unsaved change: a copy appears, named after the drawing ("bracket"), and it holds the drawing as it is');
  await page.waitForTimeout(2600);
  check((await calls('autosaveWrite')).length === 1, 'nothing changed since: no second copy');
  await edit([2, 1.5], 1, 0);
  await waitHost(copies, (a) => a.bracket && parseJdv(a.bracket.data).doc.layers[0].items[0].shape.cx > 2.5, 'the copy to follow the change', 8000);
  check((await calls('autosaveWrite')).length === 2 && Math.abs((await copyDoc('bracket')).layers[0].items[0].shape.cx - 3) < 0.02, 'after a move the copy is written again, with the rectangle at 3"');
  await page.keyboard.press('Control+s');
  await until((s2) => !s2.dirty, 'Save');
  await waitHost(copies, (a) => !a.bracket, 'the copy to be deleted by the save');
  check((await calls('autosaveClear')).some((c) => c.name === 'bracket'), 'Save deletes the copy: it is on disk for real now');
  await setAutosave(ed, 0);
  await edit([3, 1.5], 1, 0);
  const written = (await calls('autosaveWrite')).length;
  await page.waitForTimeout(2300);
  check((await calls('autosaveWrite')).length === written && !(await copies()).bracket && (await ed.state()).dirty, 'with 0 minutes autosave is off: an unsaved change is left alone');
  await setAutosave(ed, 0.02);
  await waitHost(copies, (a) => a.bracket, 'autosave to start again', 8000);
  check(Math.abs((await copyDoc('bracket')).layers[0].items[0].shape.cx - 4) < 0.02, 'turned on again: the copy comes, with the rectangle at 4" (the unsaved move)');

  // ═════════ the program stops, and starts again ═════════
  await page.evaluate(() => window.jdvector.app.autosave.destroy()); // from here nothing runs in this window: no timer, no clean-up on exit
  const ed2 = await ed.another();
  await ed2.waitDialog('Recover unsaved work');
  dlg = await ed2.dialog();
  check(/AlmostVector found a copy of "bracket" that was not saved \(autosaved .+\)\. Open it\?/.test(dlg.text) && /Closing this window keeps it for next time\./.test(dlg.text), `the next start asks about it: "${dlg.text.replace(/\s+/g, ' ').trim()}"`);
  check(same(dlg.buttons, ['Recover', 'Discard']) && dlg.primary === 'Recover' && dlg.buttonsInView, 'Recover is the default answer, Discard the other');
  await shotBoth(ed2.page, 'jdvector-editor-files-recover');
  await ed2.page.keyboard.press('Escape');
  await ed2.waitNoDialog();
  check(!!(await copies()).bracket && (await ed2.state()).title === 'Untitled - AlmostVector', 'Escape closes the question and keeps the copy for next time; the window is a new drawing');
  await ed2.reload();
  await ed2.waitDialog('Recover unsaved work');
  await ed2.pressButton('Discard');
  await ed2.waitNoDialog();
  await waitHost(copies, (a) => !a.bracket, 'the copy to be deleted');
  let st2 = await ed2.state();
  check(st2.title === 'Untitled - AlmostVector' && !st2.dirty && st2.layers[0].items.length === 0, 'Discard: the copy is deleted, the window stays a new drawing');
  await ed2.reload();
  await ed2.page.waitForTimeout(700);
  check((await ed2.dialogCount()) === 0, 'and the next start does not ask again');

  await ed2.addRects([{ x: 2, y: 2, w: 3, h: 1.5 }]);
  await waitHost(copies, (a) => a.Untitled, 'the copy of a drawing that has no file', 8000);
  check((await copyDoc('Untitled')).layers[0].items.length === 1, 'a drawing with no file gets copies too, named "Untitled"');
  await ed2.page.evaluate(() => window.jdvector.app.autosave.destroy()); // stops again
  const ed3 = await ed.another();
  await ed3.waitDialog('Recover unsaved work');
  check(/found a copy of "Untitled"/.test((await ed3.dialog()).text), 'the next start asks about "Untitled"');
  await ed3.page.keyboard.press('Enter'); // Recover
  let st3 = await until((s2) => s2.title === '• Untitled - AlmostVector', 'the recovered drawing', 6000, ed3);
  check(st3.dirty && st3.file.path === null && st3.layers[0].items.length === 1 && st3.artboard.w === 11, 'Recover: the drawing is back, unsaved and with no file, as it was');
  await ed3.host.next({ save: ['C:\\Jobs\\recovered.jdv'] });
  await ed3.page.keyboard.press('Control+s');
  st3 = await until((s2) => s2.title === 'recovered.jdv - AlmostVector', 'Save of the recovered drawing', 6000, ed3);
  await waitHost(copies, (a) => Object.keys(a).length === 0, 'every copy to be deleted');
  check(!st3.dirty && (await read('C:\\Jobs\\recovered.jdv')).doc.layers[0].items.length === 1, 'Save asks where, writes it, and the copy is deleted: nothing is left to recover');

  // ═════════ the shell closes the window ═════════
  let ds = await ed3.host.dirtyState();
  check(ds.dirty === false && ds.name === 'recovered.jdv', 'the shell asks before it closes the window: nothing unsaved in "recovered.jdv"');
  await ed3.addRects([{ x: 6, y: 6, w: 1, h: 1 }]);
  ds = await ed3.host.dirtyState();
  check(ds.dirty === true && ds.name === 'recovered.jdv', 'after a change the answer is "unsaved changes in recovered.jdv"');
  check((await ed3.host.requestSave()) === true && !(await ed3.state()).dirty, 'the shell says Save: it is written (in place) and the answer is yes, so the window may close');
  check((await ed3.host.log()).filter((c) => c.call === 'writeFile').at(-1).path === 'C:\\Jobs\\recovered.jdv', 'the write went to the same file');
  await ed3.menu('File', 'New…');
  await ed3.waitDialog('NEW DOCUMENT');
  await ed3.pressButton('Create');
  await ed3.waitNoDialog();
  await ed3.addRects([{ x: 1, y: 1, w: 1, h: 1 }]);
  check((await ed3.host.requestSave()) === false && (await ed3.state()).dirty, 'a new drawing: Save opens the Save As box; cancelled, the answer is no, so the window stays open');
  await ed3.host.fail('The network drive is gone.');
  await ed3.host.next({ save: ['\\\\server\\jobs\\x.jdv'] });
  const pending = ed3.host.requestSave();
  await ed3.waitDialog('Saving failed');
  await ed3.pressButton('OK');
  check((await pending) === false && (await ed3.state()).dirty, 'a save that fails says why and the answer is no: the window stays open');
  await ed3.host.fail(null);
  await ed3.host.next({ save: ['C:\\Jobs\\scratch.jdv'] });
  check((await ed3.host.requestSave()) === true && (await ed3.state()).title === 'scratch.jdv - AlmostVector', 'saved at last: yes');

  // ═════════ files dropped on the window, files the shell hands over ═════════
  const dragIn = async (who, files, kind = 'Files') => {
    const dt = await who.page.evaluateHandle(([list, k]) => {
      const t = new DataTransfer();
      if (k === 'Files') for (const f of list) t.items.add(new File([f.text], f.name));
      else t.setData('text/plain', 'just some text');
      return t;
    }, [files, kind]);
    await who.page.dispatchEvent('.jdv-root', 'dragover', { dataTransfer: dt });
    return dt;
  };
  const rootDrop = (who) => who.page.evaluate(() => ({ drop: document.querySelector('.jdv-root').classList.contains('drop'), text: getComputedStyle(document.querySelector('.jdv-root'), '::after').content }));
  let dt = await dragIn(ed3, [], 'text');
  check(!(await rootDrop(ed3)).drop, 'dragging text over the window shows nothing: only files are taken');
  dt = await dragIn(ed3, [{ name: 'dropped.jdv', text: bracketText }]);
  let dr = await rootDrop(ed3);
  check(dr.drop && /Drop drawings to open them/.test(dr.text), 'dragging a file over the window says "Drop drawings to open them"');
  await ed3.page.dispatchEvent('.jdv-root', 'dragleave', { dataTransfer: dt });
  check(!(await rootDrop(ed3)).drop, 'taking it away again clears the message');
  dt = await dragIn(ed3, [{ name: 'dropped.jdv', text: bracketText }]);
  await ed3.page.dispatchEvent('.jdv-root', 'drop', { dataTransfer: dt });
  st3 = await until((s2) => s2.title === 'dropped.jdv - AlmostVector', 'the dropped file', 6000, ed3);
  check(!(await rootDrop(ed3)).drop && st3.artboard.name === 'Bracket' && st3.file.path === null && !st3.dirty, 'dropping it opens it ("Bracket", 17" x 11"); a drop gives no folder, so the drawing has no file path yet');
  await ed3.host.next({ save: ['C:\\Jobs\\dropped-copy.jdv'] });
  await ed3.page.keyboard.press('Control+s');
  await until((s2) => s2.title === 'dropped-copy.jdv - AlmostVector', 'Save of the dropped drawing', 6000, ed3);
  check((await ed3.host.log()).filter((c) => c.call === 'exportFile').at(-1).defaultName === 'dropped.jdv', 'Save on it asks where, starting at its own name "dropped.jdv"');
  await ed3.addRects([{ x: 1, y: 1, w: 1, h: 1 }]);
  dt = await dragIn(ed3, [{ name: 'other.jdv', text: otherText }, { name: 'dropped-2.jdv', text: bracketText }]);
  await ed3.page.dispatchEvent('.jdv-root', 'drop', { dataTransfer: dt });
  st3 = await until((s2) => s2.title === 'dropped-2.jdv - AlmostVector', 'the two dropped files', 6000, ed3);
  const tabs3 = () => ed3.page.evaluate(() => [...document.querySelectorAll('.jdv-doctab')].map((t) => `${t.classList.contains('active') ? '*' : ''}${t.querySelector('.jdv-doctab-name').textContent}${t.querySelector('.jdv-doctab-dirty') ? '+' : ''}`));
  check((await ed3.dialogCount()) === 0 && same(await tabs3(), ['recovered.jdv', 'scratch.jdv', 'dropped-copy.jdv+', 'other.jdv', '*dropped-2.jdv']), 'a drop onto unsaved work asks nothing: each dropped file opens in a tab of its own, the unsaved drawing keeps its tab');
  await ed3.page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 9000 });
  dt = await dragIn(ed3, [{ name: 'notes.txt', text: 'hello' }]);
  await ed3.page.dispatchEvent('.jdv-root', 'drop', { dataTransfer: dt });
  await ed3.page.waitForFunction(() => [...document.querySelectorAll('.jdv-toast.error')].some((t) => /^Could not open notes\.txt: /.test(t.textContent)), null, { timeout: 5000 });
  check((await ed3.dialogCount()) === 0, 'a dropped file nothing can read: an error message, no question');

  // the shell's "open this file" (double-click in the file manager, Open With, a second start of the program)
  const opening = await ed3.page.evaluate((path) => window.__hostCallbacks.openFile(path), OTHER);
  st3 = await ed3.state();
  check(opening === true && (await ed3.dialogCount()) === 0 && st3.file.path === OTHER && same(await tabs3(), ['recovered.jdv', 'scratch.jdv', 'dropped-copy.jdv+', 'other.jdv', 'dropped-2.jdv', '*other.jdv']), 'the shell hands over a file while work is unsaved: no question, it opens in a tab with its path (so Save writes over it)');
  await ed3.page.locator('.jdv-doctab', { hasText: 'scratch.jdv' }).click();
  const again = await ed3.page.evaluate((path) => window.__hostCallbacks.openFile(path), OTHER);
  check(again === true && (await tabs3()).length === 6 && (await ed3.state()).file.path === OTHER, 'the same file handed over again: its tab comes up, no seventh tab');

  // ═════════ what is kept in the preferences file ═════════
  prefs = await host.prefs();
  check(prefs.hub?.theme === 'keep me' && prefs.jdvector?.custom === 'keep me too', 'through all of it the keys other programs keep in the preferences file are as they were');
  check(prefs.jdvector.prefs.autosaveMinutes === 0.02 && typeof prefs.jdvector.lastDir === 'string' && prefs.jdvector.lastDir.startsWith('C:\\'), 'and the program\'s own keys are there: its preferences and the folder of the last file');
  noErrors(errors);
} finally {
  await ed.close();
}
