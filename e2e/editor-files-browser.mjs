// Files in a plain browser tab (no desktop bridge: src/host.js falls back to downloads and the browser's file chooser): the copy of
// unsaved work that is offered back after the tab was reloaded, Save and Save As that download the .jdv, Open through the file
// chooser, a file dropped on the page, no recent files (a browser has no paths), and the warning when a tab with unsaved work is
// closed. The desktop side of the same features is e2e/editor-files.mjs.
import fs from 'node:fs';
import { startEditor, check, noErrors } from './helpers/editor.mjs';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

const bracket = createDoc({ w: 17, h: 11, name: 'Bracket' });
bracket.layers[0].items.push(
  { ...makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 2, h: 2, r: 0, rot: 0 }), id: 'p2', name: 'Plate' },
  { ...makeShapePath({ kind: 'rect', cx: 8, cy: 5, w: 3, h: 1, r: 0, rot: 0 }), id: 'p3', name: 'Lug' },
);
bracket.nextId = 4;
const other = createDoc({ w: 24, h: 36, name: 'Sheet B' });
other.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: 6, cy: 6, w: 3, h: 3, r: 0, rot: 0 }), id: 'p2', name: 'Cover' });
other.nextId = 3;
const bracketText = serializeDoc(bracket);
const otherText = serializeDoc(other);

const ed = await startEditor();
const { page, errors } = ed;
const seen = []; // the browser's own dialogs (the "leave this page?" question)
let answer = (d) => d.accept();
const watchDialogs = (p) => p.on('dialog', (d) => {
  seen.push(d.type());
  return answer(d);
});
watchDialogs(page);

const names = async () => (await ed.state()).layers.flatMap((l) => l.items.map((i) => i.name));
const quiet = () => page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 9000 });
/** What a key press makes the browser download: { name, doc } (the file is parsed with the program's own reader). */
async function downloads(press) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), press()]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  return { name: dl.suggestedFilename(), parsed: parseJdv(text) };
}
/**
 * The browser's file chooser that a key press opens. One listener stays on the page for the whole flow, instead of a `waitForEvent`
 * that is set up together with the key press: Playwright switches the interception of file choosers on for each such wait, and a key
 * pressed while that is being switched on opens the chooser natively, which headless Chromium then cancels at once (the page logged a
 * keydown, the program's `input.click()` with the key as user activation, and the input's `cancel` event 2 ms later). The program was
 * right every time; the flow was racing the test tool. It failed once in a full run and passed in the others, so it does not show
 * in a single run of the flow.
 */
const choosers = [];
page.on('filechooser', (c) => choosers.push(c));
async function chooserAfter(press) {
  const n = choosers.length;
  await press();
  const t0 = Date.now();
  while (choosers.length === n) {
    if (Date.now() - t0 > 8000) throw new Error("FAIL: waited for the browser's file chooser");
    await page.waitForTimeout(25);
  }
  return choosers[n];
}
/** Moves the object under `pt` by (dx, dy) inches with the mouse. */
async function edit(pt, dx = 1, dy = 0) {
  await ed.click(pt);
  await ed.drag(pt, [pt[0] + dx, pt[1] + dy]);
}
const until = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  for (;;) {
    const st = await ed.state();
    if (pred(st)) return st;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what} (title "${st.title}", dirty ${st.dirty})`);
    await page.waitForTimeout(40);
  }
};
const stored = (key) => page.evaluate((k) => localStorage.getItem(k), key);
const waitStored = async (key, present, what) => {
  const t0 = Date.now();
  for (;;) {
    if (((await stored(key)) !== null) === present) return;
    if (Date.now() - t0 > 8000) throw new Error(`FAIL: waited for ${what}`);
    await page.waitForTimeout(40);
  }
};

try {
  check(await page.evaluate(() => !window.jdvectorHost), 'no desktop bridge: this is the browser fallback');
  let st = await ed.state();
  check(st.title === 'Untitled - AlmostVector' && !st.dirty, 'a new tab: "Untitled - AlmostVector"');

  // ═════════ a copy of unsaved work, offered back when the tab is opened again ═════════
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  await ed.dialogField('Autosave minutes').fill('0.02');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  await ed.addRects([{ x: 2, y: 2, w: 3, h: 1.5 }]);
  await waitStored('jdvector.autosave.Untitled', true, 'the autosave copy in the browser\'s storage');
  check(parseJdv(JSON.parse(await stored('jdvector.autosave.Untitled')).data).doc.layers[0].items.length === 1, 'an unsaved change: a copy is kept in the browser, named "Untitled"');
  await page.reload(); // answered "Leave": the page is gone, the copy stays (a browser tab may be closed by accident)
  await page.waitForFunction(() => !!window.jdvector, null, { timeout: 20000 });
  check(seen.includes('beforeunload'), 'reloading a tab with unsaved work was asked about first (the browser\'s "Leave site?")');
  await ed.waitDialog('Recover unsaved work');
  check(/found a copy of "Untitled"/.test((await ed.dialog()).text), 'the next visit offers the copy back');
  await ed.pressButton('Recover');
  st = await until((s) => s.title === '• Untitled - AlmostVector', 'the recovered drawing');
  check(st.dirty && st.layers[0].items.length === 1 && st.file.path === null, 'Recover: the rectangle is back, unsaved');
  // the setting is kept by the browser too: a tab opened later has it
  check((await ed.state()).prefs.autosaveMinutes === 0.02, 'the preferences came back with the page (autosave 0.02 minutes)');

  // ═════════ Save and Save As download the file ═════════
  await quiet();
  let dl = await downloads(() => page.keyboard.press('Control+s'));
  check(dl.name === 'Untitled.jdv' && dl.parsed.doc && dl.parsed.warnings.length === 0 && dl.parsed.doc.layers[0].items.length === 1, 'Ctrl+S: the browser downloads "Untitled.jdv", and it reads back as the drawing');
  st = await until((s) => !s.dirty && s.title === 'Untitled.jdv - AlmostVector', 'the drawing to be marked saved');
  check((await ed.toasts()).some((t) => t.text === 'Drawing saved: Untitled.jdv'), 'a message says "Drawing saved: Untitled.jdv"');
  await waitStored('jdvector.autosave.Untitled', false, 'the copy to be deleted by the save');
  check((await stored('jdvector.autosave.Untitled')) === null, 'Save deleted the copy of the work');
  await edit([3.5, 2.75], 1, 0);
  check((await ed.state()).dirty, 'moving the rectangle: unsaved again');
  dl = await downloads(() => page.keyboard.press('Control+s'));
  check(dl.name === 'Untitled.jdv' && Math.abs(dl.parsed.doc.layers[0].items[0].shape.cx - 4.5) < 0.02, 'Ctrl+S again downloads again (a browser has no file to write over): the rectangle is at 4.5"');
  st = await until((s) => !s.dirty, 'the second save');
  dl = await downloads(() => page.keyboard.press('Control+Shift+s'));
  check(dl.name === 'Untitled.jdv', 'Ctrl+Shift+S downloads too');
  await page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 9000 });
  const file = await ed.menuItems('File');
  check(file.find((i) => i.id === 'file.openRecent')?.disabled === true, 'File > Open Recent is greyed out: a browser has no paths to open again');
  check((await ed.state()).title === 'Untitled.jdv - AlmostVector', 'the tab is titled after the file it last saved');

  // ═════════ Open through the browser's file chooser ═════════
  const chooser = await chooserAfter(() => page.keyboard.press('Control+o'));
  check(chooser.isMultiple() === true, 'Ctrl+O opens the browser\'s file chooser for several files (a tab each)');
  await chooser.setFiles({ name: 'bracket.jdv', mimeType: 'application/json', buffer: Buffer.from(bracketText) });
  st = await until((s) => s.title === 'bracket.jdv - AlmostVector', 'the chosen file');
  check(st.artboard.name === 'Bracket' && same(await names(), ['Plate', 'Lug']) && !st.dirty && st.file.path === null, 'the chosen file is open: "Bracket", Plate and Lug, not unsaved, no path');
  await edit([3, 3]);
  check((await ed.state()).title === '• bracket.jdv - AlmostVector', 'Plate moved: "• bracket.jdv - AlmostVector"');
  const tabNames = () => page.evaluate(() => [...document.querySelectorAll('.jdv-doctab .jdv-doctab-name')].map((t) => t.textContent));
  const chooser2 = await chooserAfter(() => page.keyboard.press('Control+o'));
  await chooser2.setFiles({ name: 'other.jdv', mimeType: 'application/json', buffer: Buffer.from(otherText) });
  st = await until((s) => s.title === 'other.jdv - AlmostVector', 'other.jdv in a tab');
  check((await ed.dialogCount()) === 0 && same(await tabNames(), ['Untitled.jdv', 'bracket.jdv', 'other.jdv']), 'a file chosen on unsaved work asks nothing: it opens in a tab of its own');
  check(st.artboard.name === 'Sheet B' && same(await names(), ['Cover']), 'other.jdv is open');
  await page.locator('.jdv-doctab', { hasText: 'bracket.jdv' }).click();
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  check((await ed.dialog()).text.trim() === 'Save changes to bracket.jdv?', 'closing the unsaved tab: "Save changes to bracket.jdv?"');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).title === '• bracket.jdv - AlmostVector' && (await tabNames()).length === 3, 'Cancel keeps bracket.jdv');
  await page.keyboard.press('Control+w');
  await ed.waitDialog('Unsaved changes');
  dl = await downloads(() => ed.pressButton('Save'));
  check(dl.name === 'bracket.jdv' && Math.abs(dl.parsed.doc.layers[0].items.find((i) => i.name === 'Plate').shape.cx - 4) < 0.02, 'Save in the question downloads "bracket.jdv" with the moved Plate (its name, as it was opened)...');
  await until(async () => (await tabNames()).length === 2, 'bracket.jdv closed');
  check(same(await tabNames(), ['Untitled.jdv', 'other.jdv']), '... and then its tab is closed');

  // ═════════ a file dropped on the page ═════════
  const dt = await page.evaluateHandle((text) => {
    const t = new DataTransfer();
    t.items.add(new File([text], 'dropped.jdv'));
    return t;
  }, bracketText);
  await page.dispatchEvent('.jdv-root', 'dragover', { dataTransfer: dt });
  check(await page.evaluate(() => document.querySelector('.jdv-root').classList.contains('drop')), 'a file dragged over the page: "Drop drawings to open them"');
  await page.dispatchEvent('.jdv-root', 'drop', { dataTransfer: dt });
  st = await until((s) => s.title === 'dropped.jdv - AlmostVector', 'the dropped file');
  check(st.artboard.name === 'Bracket' && same(await names(), ['Plate', 'Lug']) && !st.dirty, 'dropped: "Bracket" is open');

  // ═════════ closing a tab that has unsaved work ═════════
  const other2 = await ed.another();
  watchDialogs(other2.page);
  await other2.addRects([{ x: 1, y: 1, w: 1, h: 1 }]);
  seen.length = 0;
  answer = (d) => d.dismiss(); // "Stay on this page"
  await other2.page.keyboard.press('Control+z'); // a real key press in the page: the browser only asks after the page was used
  await other2.page.keyboard.press('Control+Shift+z');
  await other2.page.close({ runBeforeUnload: true });
  await page.waitForTimeout(400);
  check(seen.includes('beforeunload') && !other2.page.isClosed(), 'closing a tab with unsaved work: the browser asks, and "stay" keeps the tab');
  const other3 = await ed.another(); // a tab with nothing unsaved (a page that has refused to close once does not close again)
  watchDialogs(other3.page);
  await other3.page.keyboard.press('Control+a');
  answer = (d) => d.accept();
  seen.length = 0;
  const closed = other3.page.waitForEvent('close', { timeout: 5000 }).then(() => true, () => false);
  await other3.page.close({ runBeforeUnload: true });
  check((await closed) && !seen.includes('beforeunload'), 'with nothing unsaved a tab closes without a question');

  noErrors(errors);
} finally {
  await ed.close();
}
