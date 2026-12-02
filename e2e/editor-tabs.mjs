// Several drawings at once, a tab each (src/app/drawings.js, doctabs.js): open two files with one Ctrl+O, edit each, switch and check that
// each kept its own shapes, undo history, zoom and unsaved mark; the keys (Ctrl+W, Ctrl+PageDown / PageUp); closing with Save / Don't
// Save / Cancel; opening an open file (its tab comes up); Open Recent; the hub's answers (isDirty, dirtyName, dirtyNames, save); closing the
// last tab (one fresh Untitled stays); two files dropped on the window; the Ctrl+K rows; selection and folding per drawing; and two unsaved drawings coming back as two tabs after the program was started again.
import { startEditor, check, noErrors } from './helpers/editor.mjs';
import { serializeDoc, parseJdv } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

const A = 'C:\\Jobs\\plate-a.jdv';
const B = 'C:\\Jobs\\plate-b.jdv';
const mk = (name, w, h, rects) => {
  const d = createDoc({ w, h, name });
  rects.forEach(([cx, cy], i) => d.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx, cy, w: 2, h: 2, r: 0, rot: 0 }), id: `p${i + 2}`, name: `Part ${i + 1}` }));
  d.nextId = rects.length + 2;
  return serializeDoc(d);
};
const ed = await startEditor({
  fakeHost: {
    files: { [A]: mk('Plate A', 17, 11, [[3, 3]]), [B]: mk('Plate B', 24, 36, [[5, 5], [10, 10]]) },
    recent: [{ path: B, name: 'plate-b.jdv', time: Date.now() }],
  },
});
const { page, errors, host } = ed;

const tabs = () => page.evaluate(() => [...document.querySelectorAll('.jdv-doctab')].map((t) => ({
  name: t.querySelector('.jdv-doctab-name').textContent, active: t.classList.contains('active'), dirty: !!t.querySelector('.jdv-doctab-dirty'), title: t.title,
})));
const names = async () => (await tabs()).map((t) => t.name);
const activeName = async () => (await tabs()).find((t) => t.active)?.name;
const items = async () => (await ed.state()).layers.flatMap((l) => l.items.map((i) => i.name));
const until = async (pred, what, ms = 6000) => {
  const t0 = Date.now();
  for (;;) {
    if (await pred()) return;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what}; tabs ${JSON.stringify(await tabs())}`);
    await page.waitForTimeout(40);
  }
};
const same1 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const clickTab = (name) => page.locator('.jdv-doctab', { hasText: name }).first().click();
const askAnswer = async (button) => {
  await ed.waitDialog('Unsaved changes');
  const text = (await ed.dialog()).text;
  await ed.pressButton(button);
  await ed.waitNoDialog();
  return text;
};

try {
  let t = await tabs();
  check(t.length === 1 && t[0].name === 'Untitled' && t[0].active && !t[0].dirty, 'a new window has one tab, Untitled');
  check((await ed.menuItems('File')).filter((i) => ['Save All', 'Close', 'Close All'].includes(i.label)).map((i) => `${i.label}:${i.keys}:${i.disabled}`).join('|') === 'Save All::true|Close:Ctrl+W:false|Close All::true',
    'File menu: Save All and Close All are greyed out with nothing to do; Close has Ctrl+W');
  check((await ed.menuItems('Window')).filter((i) => /Drawing/.test(i.label)).every((i) => i.disabled), 'Window menu: Next / Previous Drawing are greyed out with one drawing');

  // ═════════ Open two files with one Ctrl+O ═════════
  await host.next({ open: [[A, B]] });
  await page.keyboard.press('Control+o');
  await until(async () => (await names()).length === 2, 'two tabs');
  t = await tabs();
  check(t.map((x) => x.name).join() === 'plate-a.jdv,plate-b.jdv' && t[1].active, 'two files picked at once: a tab each, the untouched Untitled made room, the last one is up');
  check(t[0].title === A && t[1].title === B, 'a tab\'s tooltip is the file\'s full path');
  check((await ed.state()).title === 'plate-b.jdv - AlmostVector', 'the window title is the active drawing\'s');
  check((await items()).join() === 'Part 1,Part 2', 'plate-b has its two parts');

  // ═════════ edit each, switch, each keeps its own ═════════
  await ed.addRects([{ x: 20, y: 20, w: 2, h: 2 }]);
  t = await tabs();
  check(t[1].dirty && !t[0].dirty, 'plate-b changed: the dirty dot is on its tab only');
  check((await ed.state()).title === '• plate-b.jdv - AlmostVector', 'title: "• plate-b.jdv - AlmostVector"');
  await clickTab('plate-a.jdv');
  await until(async () => (await activeName()) === 'plate-a.jdv', 'plate-a up');
  check((await items()).join() === 'Part 1' && !(await ed.state()).dirty && (await ed.state()).steps === 0, 'plate-a: its one part, no changes, no undo steps (not plate-b\'s)');
  await page.evaluate(() => { const a = window.jdvector.app; a.view.zoom = 2.5; a.view.ox += 37; a.view.changed(); });
  const view = await page.evaluate(() => ({ z: window.jdvector.app.view.zoom, ox: window.jdvector.app.view.ox }));
  await ed.click([3, 3]);
  await ed.drag([3, 3], [4, 3]); // moves Part 1 with the mouse
  let st = await ed.state();
  check(st.dirty && st.steps === 1 && st.undo, 'plate-a: moving Part 1 is one undo step, and unsaved');
  t = await tabs();
  check(t.every((x) => x.dirty), 'both tabs show the dirty dot');
  await page.keyboard.press('Control+PageUp');
  await until(async () => (await activeName()) === 'plate-b.jdv', 'Ctrl+PageUp to plate-b');
  st = await ed.state();
  check((await items()).length === 3 && st.steps === 1 && st.artboard.w === 24, 'Ctrl+PageUp: plate-b, with its three parts, its own one undo step and its 24" artboard');
  await page.keyboard.press('Control+PageDown');
  await until(async () => (await activeName()) === 'plate-a.jdv', 'Ctrl+PageDown wraps to plate-a');
  const back = await page.evaluate(() => ({ z: window.jdvector.app.view.zoom, ox: window.jdvector.app.view.ox }));
  check(Math.abs(back.z - view.z) < 1e-9 && Math.abs(back.ox - view.ox) < 1e-9, 'plate-a came back at its own zoom and position');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(!st.dirty && st.steps === 0 && (await tabs())[1].dirty, 'Ctrl+Z undid plate-a\'s move only: plate-a is clean, plate-b still unsaved');
  check((await page.evaluate(() => ({ dirty: window.jdvector.isDirty(), one: window.jdvector.dirtyName(), all: window.jdvector.dirtyNames() }))).one === 'plate-b.jdv', 'the hub\'s answers: one unsaved drawing, named plate-b.jdv');

  // ═════════ opening an open file brings its tab up ═════════
  await host.next({ open: [B] });
  await page.keyboard.press('Control+o');
  await until(async () => (await activeName()) === 'plate-b.jdv', 'plate-b up again');
  check((await tabs()).length === 2 && (await items()).length === 3, 'Open on a file that is open: its tab comes up, no third tab, its unsaved work untouched');
  await clickTab('plate-a.jdv');
  await ed.menu('File', 'Open Recent', undefined).catch(() => {});
  await page.keyboard.press('Escape');
  await ed.openMenu('File');
  await page.hover('.jdv-menu-item:has(.jdv-menu-label:text-is("Open Recent"))');
  await page.click('.jdv-menu.sub .jdv-menu-item:has(.jdv-menu-label:text-is("plate-b.jdv"))');
  await until(async () => (await activeName()) === 'plate-b.jdv', 'Open Recent brings plate-b up');
  check((await tabs()).length === 2, 'Open Recent on an open file: its tab comes up');

  // ═════════ closing: Cancel, Don't Save, Save ═════════
  await page.locator('.jdv-doctab', { hasText: 'plate-b.jdv' }).locator('.jdv-doctab-x').click();
  let q = await askAnswer('Cancel');
  check(/Save changes to plate-b\.jdv\?/.test(q) && (await names()).length === 2 && (await activeName()) === 'plate-b.jdv', 'the close button on an unsaved tab asks "Save changes to plate-b.jdv?"; Cancel keeps it');
  await page.keyboard.press('Control+w');
  await askAnswer("Don't Save");
  await until(async () => (await names()).length === 1, 'plate-b closed');
  check((await activeName()) === 'plate-a.jdv' && !(await tabs())[0].dirty, "Ctrl+W then Don't Save: plate-b is gone, plate-a is up");
  check(!(await host.files())[B].includes('"Part 3"') && (await host.file(B)).length > 0, "Don't Save left the file on disk as it was");
  await host.next({ open: [B] });
  await page.keyboard.press('Control+o');
  await until(async () => (await names()).length === 2, 'plate-b reopened');
  await ed.addRects([{ x: 30, y: 30, w: 2, h: 2 }]);
  await middleClose('plate-b.jdv');
  await askAnswer('Save');
  await until(async () => (await names()).length === 1, 'plate-b closed by Save');
  const saved = parseJdv((await host.file(B)).toString('utf8'));
  check(saved.doc.layers[0].items.length === 3, 'a middle-click on the tab, then Save: the file on disk has the new rectangle (3 parts) and the tab is closed');

  // ═════════ Save All through the hub's save() ═════════
  await host.next({ open: [B] });
  await page.keyboard.press('Control+o');
  await until(async () => (await names()).length === 2, 'plate-b again');
  await ed.addRects([{ x: 2, y: 30, w: 2, h: 2 }]);
  await clickTab('plate-a.jdv');
  await ed.addRects([{ x: 2, y: 2, w: 1, h: 1 }]);
  check((await page.evaluate(() => window.jdvector.dirtyName())) === '2 drawings', 'two unsaved drawings: dirtyName() says "2 drawings"');
  check((await page.evaluate(() => window.jdvector.save())) === true, 'the hub\'s save() saves both');
  check((await tabs()).every((x) => !x.dirty) && (await activeName()) === 'plate-a.jdv', 'Save All: no dirty dots, the drawing that was up is still up');
  check(parseJdv((await host.file(A)).toString('utf8')).doc.layers[0].items.length === 2 && parseJdv((await host.file(B)).toString('utf8')).doc.layers[0].items.length === 4, 'both files on disk have their new rectangle');

  // ═════════ Close All and the last tab ═════════
  await ed.menu('File', 'file.closeAll');
  await until(async () => (await names()).join() === 'Untitled', 'Close All');
  t = await tabs();
  check(t.length === 1 && t[0].active && !t[0].dirty, 'Close All: one fresh Untitled is left, never a blank window');
  await page.keyboard.press('Control+w');
  await page.waitForTimeout(150);
  check((await names()).join() === 'Untitled', 'Ctrl+W on the only (fresh) drawing leaves one fresh Untitled');

  // ═════════ dropping two files on the window: a tab each ═════════
  const dropTexts = [mk('Drop one', 17, 11, [[3, 3], [6, 6]]), mk('Drop two', 24, 36, [[5, 5]])].map((x) => (typeof x === 'string' ? x : Buffer.from(x).toString('utf8')));
  await page.evaluate((texts) => {
    const dt = new DataTransfer();
    texts.forEach((x, i) => { const f = new File([x], `drop-${i + 1}.jdv`); Object.defineProperty(f, 'path', { value: `C:\\Drops\\drop-${i + 1}.jdv` }); dt.items.add(f); }); // the desktop gives a dropped file its path
    document.querySelector('.jdv-root').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, dropTexts);
  await until(async () => (await names()).includes('drop-1.jdv') && (await names()).includes('drop-2.jdv'), 'two dropped files to open');
  t = await tabs();
  check(t.length === 2 && t.map((x) => x.name).join() === 'drop-1.jdv,drop-2.jdv' && t[1].active, 'two files dropped at once: two tabs (the untouched Untitled made room), the last one is up');

  // ═════════ the Ctrl+K rows ═════════
  const rows = await page.evaluate(() => window.__almostProgram.palette({ kind: 'list' }));
  const row = (id) => rows.find((r) => r.id === id);
  check(['file.saveAll:Save All', 'file.close:Close', 'file.closeAll:Close All', 'window.nextDrawing:Next Drawing', 'window.prevDrawing:Previous Drawing'].every((x) => { const [id, label] = x.split(':'); return row(id)?.label === label; }),
    'Ctrl+K lists Save All, Close, Close All, Next Drawing and Previous Drawing');
  check(row('file.close').keys === 'Ctrl+W' && row('window.nextDrawing').enabled && row('window.prevDrawing').enabled && row('file.closeAll').enabled && !row('file.saveAll').enabled && /./.test(row('file.saveAll').reason),
    'with two clean drawings: Next / Previous / Close All are on, Save All is off and says why');
  await page.evaluate(() => window.__almostProgram.palette({ kind: 'run', id: 'window.prevDrawing' }));
  await until(async () => (await activeName()) === 'drop-1.jdv', 'the Previous Drawing row to run');
  await page.evaluate(() => window.__almostProgram.palette({ kind: 'run', id: 'window.nextDrawing' }));
  await until(async () => (await activeName()) === 'drop-2.jdv', 'the Next Drawing row to run');

  // ═════════ selection and layer folding stay with their drawing ═════════
  await clickTab('drop-1');
  await until(async () => (await activeName()) === 'drop-1.jdv', 'drop-1');
  const one = (await ed.state()).layers[0].items.map((i) => i.id);
  await ed.select([one[0]]);
  await page.locator('[data-panel="layers"] button[title="Hide Contents"]').first().click();
  const hasShow = () => page.locator('[data-panel="layers"] button[title="Show Contents"]').count();
  check((await hasShow()) >= 1 && same1((await ed.state()).selection, [one[0]]), 'drop-1: one part selected and its layer folded');
  await clickTab('drop-2');
  await until(async () => (await activeName()) === 'drop-2.jdv', 'drop-2');
  check((await ed.state()).selection.length === 0 && (await hasShow()) === 0, 'drop-2: nothing selected and its layer is open (not drop-1\'s)');
  await clickTab('drop-1');
  await until(async () => (await activeName()) === 'drop-1.jdv', 'drop-1 again');
  check(same1((await ed.state()).selection, [one[0]]) && (await hasShow()) >= 1, 'back on drop-1: the selection and the folded layer are as they were');
  await ed.menu('File', 'file.closeAll');
  await until(async () => (await names()).join() === 'Untitled', 'Close All after the drops');

  // ═════════ two unsaved drawings come back as two tabs ═════════
  await ed.addRects([{ x: 2, y: 2, w: 1, h: 1 }, { x: 5, y: 5, w: 1, h: 1 }]);
  await page.locator('.jdv-doctab-add').click();
  await ed.waitDialog('NEW DOCUMENT');
  await ed.pressButton('Create');
  await ed.waitNoDialog();
  await until(async () => (await names()).length === 2, 'a second drawing from the + tab');
  await ed.addRects([{ x: 3, y: 3, w: 1, h: 1 }]);
  await page.evaluate(() => window.jdvector.app.autosave.writeNow());
  const copies = await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('fakehost.autosave') || '{}')).sort());
  check(copies.join() === 'Untitled,Untitled 2', 'autosave keeps a copy of each unsaved drawing, under its own name');
  const again = await ed.another(); // the program started again
  await again.waitDialog('Recover unsaved work');
  await again.pressButton('Recover');
  await again.waitDialog('Recover unsaved work');
  await again.pressButton('Recover');
  await again.waitNoDialog();
  const tabs2 = await again.page.evaluate(() => [...document.querySelectorAll('.jdv-doctab')].map((x) => ({ n: x.querySelector('.jdv-doctab-name').textContent, d: !!x.querySelector('.jdv-doctab-dirty') })));
  check(tabs2.length === 2 && tabs2.every((x) => x.d), 'Recover twice: two tabs, both unsaved');
  const counts = [];
  for (const x of tabs2) {
    await again.page.locator('.jdv-doctab', { has: again.page.locator('.jdv-doctab-name', { hasText: new RegExp(`^${x.n}$`) }) }).click();
    counts.push((await again.state()).layers[0].items.length);
  }
  check(counts.slice().sort().join() === '1,2', 'each recovered drawing has its own shapes (one with 2 rectangles, one with 1)');
  noErrors(errors);
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
await ed.close();

async function middleClose(name) {
  const box = await page.locator('.jdv-doctab', { hasText: name }).first().boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'middle' });
}
