// Every menu item the program ships, chosen through the real menu bar with the mouse (and, for everything that has a shortcut,
// once with its key as well): what each one does to the drawing, which ones are greyed out when they cannot act, the labels and
// shortcut texts the menus show. The flow ends by checking that no catalogue entry was left out, so a new entry without a test
// here fails this flow.
import fs from 'node:fs';
import { startEditor, check, noErrors, shotBoth, near, nearBox, fmtBox, poly, rect } from './helpers/editor.mjs';
import { serializeDoc } from '../src/core/io/jdv.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';

// a second drawing to open from disk
const other = createDoc({ w: 17, h: 11, name: 'Sheet B' });
other.layers[0].items.push({ ...makeShapePath({ kind: 'rect', cx: 3, cy: 3, w: 2, h: 2, r: 0, rot: 0 }), id: 'p2', name: 'Plate' });
other.nextId = 3;
const OTHER = 'C:\\Jobs\\other.jdv';
const BRACKET = 'C:\\Jobs\\bracket.jdv';

const ed = await startEditor({ fakeHost: { files: { [OTHER]: serializeDoc(other) } } });
const { page, errors } = ed;

const viaMenu = new Set();
const viaKey = new Set();
const menu = async (menuName, id, sub) => {
  viaMenu.add(id);
  await ed.menu(menuName, id, sub);
};
const key = async (id, combo) => {
  viaKey.add(id);
  await page.keyboard.press(combo);
};
/** Items of the layer, bottom to top, as ids. */
const order = async () => (await ed.state()).layers[0].items.map((i) => i.id);
const sel = async () => (await ed.state()).selection;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Clears the drawing and puts the three rectangles back; resolves their ids [red, green, blue]. */
async function reset() {
  await ed.runRaw('object.unlockAll', {});
  await ed.runRaw('object.showAll', {});
  const ids = await page.evaluate(() => window.jdvector.session.doc.layers.flatMap((l) => l.items.map((i) => i.id)));
  if (ids.length) await ed.run('object.delete', { ids });
  const made = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 3, y: 1.5, w: 2, h: 1, fill: '#4a90e2' },
  ]);
  await ed.settle();
  return made;
}

try {
  // ═════════ the menu bar and what each menu shows ═════════
  check(same(await ed.menuTitles(), ['File', 'Edit', 'Object', 'Select', 'View', 'Window', 'Help']), 'menu bar: File, Edit, Object, Select, View, Window, Help');

  // label -> shortcut, in the order the menus list them (a separator never shows here)
  const SHOWN = {
    File: [['New…', 'Ctrl+N'], ['Open…', 'Ctrl+O'], ['Open Recent', ''], ['Save', 'Ctrl+S'], ['Save As…', 'Ctrl+Shift+S'], ['Save All', ''], ['Close', 'Ctrl+W'], ['Close All', ''], ['Document Setup…', 'Ctrl+Alt+P'], ['Place…', 'Ctrl+Shift+P'], ['Export', '']],
    Edit: [['Undo', 'Ctrl+Z'], ['Redo', 'Ctrl+Shift+Z'], ['Cut', 'Ctrl+X'], ['Copy', 'Ctrl+C'], ['Paste', 'Ctrl+V'], ['Paste in Place', 'Ctrl+Shift+V'], ['Delete', 'Del'], ['Preferences…', 'Ctrl+,']],
    Object: [['Group', 'Ctrl+G'], ['Ungroup', 'Ctrl+Shift+G'], ['Isolate Selected Group', ''], ['Exit Isolation', ''], ['Arrange', ''], ['Lock', 'Ctrl+2'], ['Unlock All', 'Ctrl+Alt+2'], ['Hide', 'Ctrl+3'], ['Show All', 'Ctrl+Alt+3'], ['Transform', ''], ['Expand Shape', ''], ['Expand…', ''], ['Path', ''], ['Compound Path', ''], ['Pathfinder', '']],
    Select: [['Select All', 'Ctrl+A'], ['Deselect', 'Ctrl+Shift+A'], ['Inverse', ''], ['Reselect', 'Ctrl+6'], ['Same', ''], ['Next Object Above', 'Ctrl+Alt+]'], ['Next Object Below', 'Ctrl+Alt+[']],
    View: [['Outline', 'Ctrl+Y'], ['Zoom In', 'Ctrl++'], ['Zoom Out', 'Ctrl+-'], ['Fit Artboard in Window', 'Ctrl+0'], ['Fit All in Window', 'Ctrl+Alt+0'], ['Zoom to Selection', 'Ctrl+Alt+1'], ['Actual Size', 'Ctrl+1'], ['Rulers', 'Ctrl+R'], ['Grid', "Ctrl+'"], ['Hide Bounding Box', 'Ctrl+Shift+B'], ['Guides', ''], ['Snapping', 'F3'], ['Smart Guides', 'Ctrl+U'], ['Snap to Point', ''], ['Snap to Grid', "Ctrl+Shift+'"]],
    Window: [['Next Drawing', 'Ctrl+PgDn'], ['Previous Drawing', 'Ctrl+PgUp'], ['Properties', ''], ['Align', ''], ['Info', ''], ['Layers', ''], ['Pathfinder', '']],
    Help: [['Keyboard Shortcuts…', ''], ['About AlmostVector', '']],
  };
  for (const [name, want] of Object.entries(SHOWN)) {
    const items = await ed.menuItems(name);
    const got = items.map((i) => [i.label, i.keys]);
    check(same(got, want), `${name} menu shows ${want.map((w) => w[0]).join(', ')} with their shortcuts${same(got, want) ? '' : ` (got ${JSON.stringify(got)})`}`);
  }
  // an empty drawing: what cannot act is greyed out, and a click on it does nothing
  const disabledNow = async (name) => (await ed.menuItems(name)).filter((i) => i.disabled).map((i) => i.label);
  check(same(await disabledNow('File'), ['Open Recent', 'Save All', 'Close All']), 'File: Open Recent (nothing was opened yet), Save All and Close All (one empty new drawing) are greyed out; Place… and Export need no selection');
  check(same(await disabledNow('Edit'), ['Undo', 'Redo', 'Cut', 'Copy', 'Delete']), 'Edit: nothing to undo, redo, cut, copy or delete yet (Paste is always available: what is on the system clipboard is only known when it is pasted)');
  check(same(await disabledNow('Object'), ['Group', 'Ungroup', 'Isolate Selected Group', 'Exit Isolation', 'Arrange', 'Lock', 'Unlock All', 'Hide', 'Show All', 'Transform', 'Expand Shape', 'Expand…', 'Path', 'Compound Path', 'Pathfinder']), 'Object: every entry is greyed out on an empty drawing');
  check(same(await disabledNow('Select'), ['Select All', 'Deselect', 'Inverse', 'Reselect', 'Same', 'Next Object Above', 'Next Object Below']), 'Select: every entry is greyed out on an empty drawing');
  check((await disabledNow('View')).length === 0 && same(await disabledNow('Window'), ['Next Drawing', 'Previous Drawing']) && (await disabledNow('Help')).length === 0, 'View and Help: nothing is greyed out; Window: only Next / Previous Drawing (one drawing is open)');
  await ed.openMenu('Edit');
  await page.click('.jdv-menu [data-id="edit.delete"]', { force: true });
  check(await page.evaluate(() => !!document.querySelector('.jdv-menu')), 'a click on a greyed-out entry does nothing (the menu stays open)');
  await page.keyboard.press('Escape');
  check((await ed.state()).steps === 0, 'and the drawing is untouched');

  // ═════════ Select ═════════
  let [a, b, c] = await reset();
  await page.evaluate(() => window.jdvector.app.deselect());
  check(same(await disabledNow('Select'), ['Deselect', 'Reselect', 'Same', 'Next Object Above', 'Next Object Below']), 'Select: with objects and no selection Deselect, Reselect (nothing chosen yet), Same and Next Object Above / Below are greyed out');
  await menu('Select', 'select.all');
  check(same(await sel(), [a, b, c]) && (await ed.statusText()).sel === '3 paths', 'Select > Select All selects every object');
  await key('select.none', 'Control+Shift+a');
  check((await sel()).length === 0, 'Ctrl+Shift+A deselects');
  await key('select.all', 'Control+a');
  check(same(await sel(), [a, b, c]), 'Ctrl+A selects all');
  await menu('Select', 'select.none');
  check((await sel()).length === 0, 'Select > Deselect');
  await ed.click([2, 5.75]);
  await menu('Select', 'select.inverse');
  check(same(await sel(), [b, c]), 'Select > Inverse selects what was not selected');
  await page.evaluate(() => window.jdvector.app.deselect());
  // locked and hidden objects are not part of Select All
  await ed.run('object.setProps', { ids: [c], locked: true });
  await menu('Select', 'select.all');
  check(same(await sel(), [a, b]), 'Select All leaves a locked object out');
  await ed.run('object.unlockAll', {});

  // ═════════ Select, pass 2: Same, Reselect, Next Object, Isolation, Bounding Box ═════════
  [a, b, c] = await reset();
  const [a2] = await ed.addRects([{ x: 9, y: 5, w: 2, h: 1.5, fill: '#e2574a' }]);
  await page.evaluate(() => window.jdvector.app.deselect());
  const sorted = (l) => [...l].sort();
  await ed.click([2, 5.75]);
  await menu('Select', 'select.sameFill', 'Same');
  check(same(sorted(await sel()), sorted([a, a2])), 'Select > Same > Fill Color selects the parts with the same fill');
  await ed.click([6, 5.75]);
  await menu('Select', 'select.sameStroke', 'Same');
  check((await sel()).length === 4, 'Select > Same > Stroke Color selects the parts with the same stroke color');
  await menu('Select', 'select.sameWeight', 'Same');
  check((await sel()).length === 4, 'Select > Same > Stroke Weight selects the parts with the same stroke weight');
  await ed.click([2, 5.75]);
  await menu('Select', 'select.sameFillStroke', 'Same');
  check(same(sorted(await sel()), sorted([a, a2])), 'Select > Same > Fill and Stroke selects the parts with the same fill and stroke');
  await ed.click([12, 8]);
  check((await sel()).length === 0, 'clicked away');
  await key('select.reselect', 'Control+6');
  check(same(sorted(await sel()), sorted([a, a2])), 'Ctrl+6 makes the last Select-menu choice again');
  await ed.click([12, 8]);
  check((await sel()).length === 0, 'clicked away again');
  await menu('Select', 'select.reselect');
  check(same(sorted(await sel()), sorted([a, a2])), 'Select > Reselect (chosen from the menu) makes the last Select-menu choice again');
  await ed.click([2, 5.75]);
  await key('select.above', 'Control+Alt+]');
  check(same(await sel(), [b]), 'Ctrl+Alt+] selects the next object above');
  await key('select.below', 'Control+Alt+[');
  check(same(await sel(), [a]), 'Ctrl+Alt+[ selects the next object below');
  await menu('Select', 'select.above');
  check(same(await sel(), [b]), 'Select > Next Object Above');
  await menu('Select', 'select.below');
  check(same(await sel(), [a]), 'Select > Next Object Below');
  await ed.select([a, b]);
  await key('object.group', 'Control+g');
  const isoBar = () => page.evaluate(() => { const e = document.querySelector('.jdv-isolation'); return !!e && e.offsetParent !== null; });
  await menu('Object', 'object.isolate');
  check(await isoBar(), 'Object > Isolate Selected Group opens the isolation bar');
  await menu('Object', 'object.exitIsolation');
  check(!(await isoBar()), 'Object > Exit Isolation closes it');
  await menu('View', 'view.boundingBox');
  check((await ed.menuItems('View')).find((i) => i.id === 'view.boundingBox').label === 'Show Bounding Box', 'View > Hide Bounding Box hides it, the entry then says Show Bounding Box');
  await key('view.boundingBox', 'Control+Shift+b');
  check((await ed.menuItems('View')).find((i) => i.id === 'view.boundingBox').label === 'Hide Bounding Box', 'Ctrl+Shift+B shows it again');
  await ed.run('object.unlockAll', {});

  // ═════════ Edit ═════════
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  const startSteps = (await ed.state()).steps;
  await menu('Edit', 'edit.copy');
  check(await page.evaluate(() => window.jdvector.app.clipboard?.items.length === 1), 'Edit > Copy keeps the selection on the clipboard');
  check((await ed.state()).steps === startSteps, 'copying is not an undo step');
  const count = async () => (await ed.state()).layers[0].items.length;
  /** Paste reads the system clipboard first (it is asynchronous): waits until the layer holds `want` objects. */
  const countIs = async (want) => {
    await page.waitForFunction((w) => window.jdvector.session.doc.layers[0].items.length === w, want, { timeout: 4000 }).catch(() => {});
    return (await count()) === want;
  };
  check(!(await ed.menuItems('Edit')).find((i) => i.id === 'edit.paste').disabled, 'Paste is available once something was copied');
  await menu('Edit', 'edit.paste');
  check(await countIs(4), 'Edit > Paste adds the copy');
  let st = await ed.state();
  check(st.layers[0].items.length === 4 && st.undo === 'Paste' && st.steps === startSteps + 1, 'one undo step named Paste');
  const pasted = st.selection[0];
  const view = await page.evaluate(() => { const v = window.jdvector.app.view; return v.toDoc([v.w / 2, v.h / 2]); });
  const pb = await ed.bounds(pasted);
  check(near((pb[0] + pb[2]) / 2, view[0], 1e-6) && near((pb[1] + pb[3]) / 2, view[1], 1e-6), `the pasted copy lands in the middle of what the window shows (${fmtBox(pb)})`);
  let n = await count();
  await key('edit.pasteInPlace', 'Control+Shift+v');
  check(await countIs(n + 1), 'Ctrl+Shift+V pastes again');
  st = await ed.state();
  check(nearBox(await ed.bounds(st.selection[0]), await ed.bounds(a)), 'Paste in Place puts the copy exactly where the original is');
  await menu('Edit', 'edit.pasteInPlace');
  check((await countIs(n + 2)) && nearBox(await ed.bounds((await sel())[0]), await ed.bounds(a)), 'Edit > Paste in Place does the same');
  await key('edit.paste', 'Control+v');
  check(await countIs(n + 3), 'Ctrl+V pastes');
  await key('edit.copy', 'Control+c');
  await key('edit.cut', 'Control+x');
  check((await count()) === n + 2 && (await page.evaluate(() => window.jdvector.app.clipboard?.items.length)) === 1, 'Ctrl+X cuts: the objects are gone and kept on the clipboard');
  await menu('Edit', 'edit.paste');
  check(await countIs(n + 3), 'Edit > Paste after a cut brings them back');
  await menu('Edit', 'edit.cut');
  check((await count()) === n + 2, 'Edit > Cut removes the selection');
  // Delete (the copies pasted above sit on top of the originals: count what is left)
  n = await count();
  await ed.click([6, 5.75]);
  await menu('Edit', 'edit.delete');
  check((await count()) === n - 1 && (await sel()).length === 0, 'Edit > Delete removes the selection');
  n = await count();
  await ed.click([2, 5.75]);
  await key('edit.delete', 'Delete');
  check((await count()) === n - 1, 'the Del key deletes');
  // Undo and Redo with the step's name
  let items = await ed.menuItems('Edit');
  check(items[0].label === 'Undo Delete' && !items[0].disabled && items[1].disabled, `Edit shows "${items[0].label}" and Redo is greyed out`);
  await menu('Edit', 'edit.undo');
  st = await ed.state();
  check(st.layers[0].items.length === n && st.redo === 'Delete', 'Edit > Undo takes the delete back');
  items = await ed.menuItems('Edit');
  check(items[1].label === 'Redo Delete' && !items[1].disabled, `the menu now offers "${items[1].label}"`);
  await menu('Edit', 'edit.redo');
  check((await count()) === n - 1, 'Edit > Redo does it again');
  await key('edit.undo', 'Control+z');
  check((await count()) === n, 'Ctrl+Z undoes');
  await key('edit.redo', 'Control+Shift+z');
  check((await count()) === n - 1, 'Ctrl+Shift+Z redoes');

  // ═════════ Object ═════════
  /** One action, twice: through the menu, then (after an undo) through its key; `effect()` must hold after each. */
  async function twice(id, menuName, combo, effect, what, sub) {
    await menu(menuName, id, sub);
    if (process.env.DEBUG_FLOW) console.log('   order', JSON.stringify(await order()), 'sel', JSON.stringify(await sel()));
    check(await effect(), `${menuName} > ${sub ? `${sub} > ` : ''}${what}`);
    await page.keyboard.press('Control+z');
    await key(id, combo);
    check(await effect(), `${what} with its key (${combo.replace('Control', 'Ctrl')})`);
  }
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  check(same(await sel(), [a, b]), 'two rectangles are selected');
  check(same((await ed.menuItems('Object', 'Arrange')).map((i) => [i.label, i.keys, i.disabled]), [['Bring to Front', 'Ctrl+Shift+]', false], ['Bring Forward', 'Ctrl+]', false], ['Send Backward', 'Ctrl+[', false], ['Send to Back', 'Ctrl+Shift+[', false]]), 'Object > Arrange offers the four stacking orders with their keys');
  await ed.openMenu('Object');
  await page.hover('.jdv-menu-item:has(.jdv-menu-label:text-is("Arrange"))');
  console.log('shots', await shotBoth(page, 'jdvector-editor-menus'));
  await page.keyboard.press('Escape');
  // Group and Ungroup
  const grouped = async () => {
    const it = (await ed.state()).layers[0].items;
    return it.length === 2 && it[0].type === 'group' && same(it[0].items.map((x) => x.id), [a, b]) && it[1].id === c && (await ed.statusText()).sel === '1 group';
  };
  await twice('object.group', 'Object', 'Control+g', grouped, 'Group (two rectangles become one group at the top one\'s place)');
  const g = (await sel())[0];
  const ungrouped = async () => same(await order(), [a, b, c]) && same(await sel(), [a, b]);
  await twice('object.ungroup', 'Object', 'Control+Shift+g', ungrouped, 'Ungroup (the rectangles are back, still selected)');
  check((await ed.menuItems('Object')).find((i) => i.id === 'object.ungroup').disabled, 'Ungroup is greyed out when no group is selected');
  void g;
  // Arrange
  await ed.click([2, 5.75]);
  await twice('object.front', 'Object', 'Control+Shift+BracketRight', async () => same(await order(), [b, c, a]), 'Bring to Front', 'Arrange');
  await twice('object.back', 'Object', 'Control+Shift+BracketLeft', async () => same(await order(), [a, b, c]) && (await ed.state()).undo !== null, 'Send to Back', 'Arrange');
  await ed.click([6, 5.75]); // green: the second of three
  await twice('object.forward', 'Object', 'Control+BracketRight', async () => same(await order(), [a, c, b]), 'Bring Forward', 'Arrange');
  await twice('object.backward', 'Object', 'Control+BracketLeft', async () => same(await order(), [a, b, c]), 'Send Backward', 'Arrange');

  // Lock, Unlock All, Hide, Show All
  await ed.click([2, 5.75]);
  await twice('object.lock', 'Object', 'Control+2', async () => ((await ed.state()).layers[0].items.find((i) => i.id === a).locked === true) && (await sel()).length === 0, 'Lock (locked, and no longer selected)');
  await ed.click([2, 5.75]);
  check((await sel()).length === 0, 'a locked object cannot be picked with the mouse');
  check(!(await ed.menuItems('Object')).find((i) => i.id === 'object.unlockAll').disabled, 'Unlock All is available while something is locked');
  await menu('Object', 'object.unlockAll');
  check((await ed.state()).layers[0].items.every((i) => !i.locked), 'Object > Unlock All unlocks everything');
  await ed.run('object.setProps', { ids: [a], locked: true });
  await key('object.unlockAll', 'Control+Alt+2');
  check((await ed.state()).layers[0].items.every((i) => !i.locked) && (await ed.menuItems('Object')).find((i) => i.id === 'object.unlockAll').disabled, 'Ctrl+Alt+2 unlocks all; the entry is greyed out again');
  await ed.click([6, 5.75]);
  await twice('object.hide', 'Object', 'Control+3', async () => ((await ed.state()).layers[0].items.find((i) => i.id === b).hidden === true) && (await sel()).length === 0, 'Hide (hidden, and no longer selected)');
  check(same(await ed.pixel([6, 5.75]), [255, 255, 255, 255]), 'a hidden object is not drawn');
  await ed.click([6, 5.75]);
  check((await sel()).length === 0, 'a hidden object cannot be picked either');
  await menu('Object', 'object.showAll');
  st = await ed.state();
  check(st.layers[0].items.every((i) => !i.hidden) && same(st.selection, [b]), 'Object > Show All brings it back, selected');
  await ed.run('object.setProps', { ids: [b], hidden: true });
  await key('object.showAll', 'Control+Alt+3');
  check((await ed.state()).layers[0].items.every((i) => !i.hidden), 'Ctrl+Alt+3 shows all');

  // Expand Shape
  await page.evaluate(() => window.jdvector.app.deselect());
  check((await ed.menuItems('Object')).find((i) => i.id === 'object.expandShape').disabled, 'Expand Shape is greyed out with nothing selected');
  await ed.click([4, 2]); // the blue rectangle
  check((await ed.state()).layers[0].items.find((i) => i.id === c).shape === 'rect', 'the blue rectangle is a live shape');
  await menu('Object', 'object.expandShape');
  check((await ed.state()).layers[0].items.find((i) => i.id === c).shape === null, 'Object > Expand Shape turns it into a plain path');
  check((await ed.menuItems('Object')).find((i) => i.id === 'object.expandShape').disabled, 'and the entry is greyed out for a plain path');
  check(nearBox(await ed.bounds(c), [3, 1.5, 5, 2.5]), 'the shape did not move');

  // Path: Join, Close, Reverse
  const [pathA, pathB] = await ed.addItems([poly([[6, 0.5], [8, 0.5]]), poly([[8, 0.5], [8, 2.5]])]);
  check(same((await ed.menuItems('Object', 'Path')).map((i) => [i.label, i.keys, i.disabled]), [['Join', 'Ctrl+J', false], ['Average…', 'Ctrl+Alt+J', true], ['Join and Average', 'Ctrl+Alt+Shift+J', false], ['Close', '', false], ['Reverse Path Direction', '', false], ['Offset Path…', '', false], ['Outline Stroke', '', false]]), 'Object > Path offers Join, Average… (greyed out until two points are selected), Join and Average, Close, Reverse Path Direction, Offset Path… and Outline Stroke for open paths');
  const joined = async () => {
    const it = (await ed.state()).layers[0].items;
    const p = it.find((x) => x.id === pathA || x.id === pathB);
    return it.length === 3 + 1 && p && p.anchors === 3 && !p.closed[0];
  };
  await twice('path.join', 'Object', 'Control+j', joined, 'Join (two open paths that meet become one with three anchors)', 'Path');
  const joinedId = (await sel())[0];
  await menu('Object', 'path.close', 'Path');
  let p = (await ed.state()).layers[0].items.find((i) => i.id === joinedId);
  check(p.closed[0] === true && p.anchors === 3, 'Path > Close closes the open path');
  check((await ed.menuItems('Object', 'Path')).find((i) => i.id === 'path.close').disabled, 'Close is greyed out for a closed path');
  await page.keyboard.press('Control+z');
  p = (await ed.state()).layers[0].items.find((i) => i.id === joinedId);
  check(p.closed[0] === false, 'Ctrl+Z opens it again');
  const [open1] = await ed.addItems([poly([[1, 0.5], [2, 0.5], [2, 1.2]])]);
  const from = (await ed.state()).layers[0].items.find((i) => i.id === open1);
  await menu('Object', 'path.reverse', 'Path');
  p = (await ed.state()).layers[0].items.find((i) => i.id === open1);
  check(same(p.start, from.end) && same(p.end, from.start), 'Path > Reverse Path Direction swaps the first and last points');
  await page.keyboard.press('Control+z');
  check(same((await ed.state()).layers[0].items.find((i) => i.id === open1).start, from.start), 'and undo turns it back');

  // Path: Join and Average, Average… (the AVERAGE dialog itself is e2e/editor-pass1-paths.mjs's)
  const [avA, avB] = await ed.addItems([poly([[4, 3], [5, 3]]), poly([[5.2, 3.2], [6.5, 3.2]])]);
  const nItems = (await ed.state()).layers[0].items.length;
  await ed.select([avA, avB]);
  await menu('Object', 'path.joinAverage', 'Path');
  check((await ed.state()).layers[0].items.length === nItems - 1, 'Path > Join and Average joins the two paths into one');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.length === nItems, 'and undo gives the two paths back');
  await ed.select([avA, avB]);
  await key('path.joinAverage', 'Control+Alt+Shift+j');
  check((await ed.state()).layers[0].items.length === nItems - 1, 'Ctrl+Alt+Shift+J does the same');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('a');
  await ed.drag([4.9, 2.9], [5.3, 3.3]);
  const stepsAvg = (await ed.state()).steps;
  await menu('Object', 'path.average', 'Path');
  await ed.waitDialog('AVERAGE');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).steps === stepsAvg + 1, 'Path > Average…: OK averages the two selected points in one step');
  await page.keyboard.press('Control+z');
  await key('path.average', 'Control+Alt+j');
  await ed.waitDialog('AVERAGE');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).steps === stepsAvg + 1, 'Ctrl+Alt+J opens the same AVERAGE box, and OK averages in one step');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('v');

  // Compound Path: Make, Release
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  const compoundMenu = await ed.menuItems('Object', 'Compound Path');
  check(same(compoundMenu.filter((i) => !/Fill Rule/.test(i.label)).map((i) => [i.label, i.keys, i.disabled]), [['Make', 'Ctrl+8', false], ['Release', 'Ctrl+Alt+Shift+8', true]]), 'Object > Compound Path: Make is available, Release is greyed out');
  check(same(compoundMenu.filter((i) => /Fill Rule/.test(i.label)).map((i) => [i.label, i.disabled]), [['Non-Zero Fill Rule', false], ['Even-Odd Fill Rule', false]]), 'Object > Compound Path: the two fill rules (pass 2, CP3) can be chosen for the selected paths');
  const made = async () => {
    const it = (await ed.state()).layers[0].items;
    return it.length === 2 && it.some((x) => x.subpaths === 2);
  };
  await twice('path.makeCompound', 'Object', 'Control+8', made, 'Make (two paths become one with two parts)', 'Compound Path');
  const released = async () => {
    const it = (await ed.state()).layers[0].items;
    return it.length === 3 && it.every((x) => x.subpaths === 1);
  };
  await menu('Object', 'path.releaseCompound', 'Compound Path');
  check(await released(), 'Compound Path > Release: one path per part again');
  await page.keyboard.press('Control+z');
  await key('path.releaseCompound', 'Control+Alt+Shift+8');
  check(await released(), 'Release with its key (Ctrl+Alt+Shift+8)');

  // Transform: Move…, Rotate…, Reflect…, Scale…, Shear…, Transform Again, Transform Each… (each ends in one object.transform; the dialogs are e2e/editor-transform.mjs's)
  const boxOf = (id) => ed.bounds(id);
  const dialogThen = async (title, fields, button = 'OK') => {
    await ed.waitDialog(title);
    for (const [label, text] of fields) await ed.dialogInput(label).fill(text);
    await ed.pressButton(button);
    await ed.waitNoDialog();
  };
  [a, b, c] = await reset();
  await ed.click([2, 5.75]); // the red rectangle, [1, 5, 3, 6.5]
  check(same((await ed.menuItems('Object', 'Transform')).map((i) => [i.label, i.keys, i.disabled]), [['Move…', 'Ctrl+Shift+M', false], ['Rotate…', '', false], ['Reflect…', '', false], ['Scale…', '', false], ['Shear…', '', false], ['Transform Again', 'Ctrl+D', true], ['Transform Each…', 'Ctrl+Alt+Shift+D', false]]), 'Object > Transform offers Move… (Ctrl+Shift+M), Rotate…, Reflect…, Scale…, Shear…, Transform Again (Ctrl+D, greyed out until something was transformed) and Transform Each… (Ctrl+Alt+Shift+D)');
  await menu('Object', 'object.move', 'Transform');
  await dialogThen('MOVE', [['Horizontal', '1']]);
  check(nearBox(await boxOf(a), [2, 5, 4, 6.5]), 'Transform > Move…: the red rectangle moved 1" to the right');
  await page.keyboard.press('Control+z');
  await key('object.move', 'Control+Shift+m');
  await dialogThen('MOVE', [['Horizontal', '1']]);
  check(nearBox(await boxOf(a), [2, 5, 4, 6.5]), 'Move… with its key (Ctrl+Shift+M)');
  await key('object.transformAgain', 'Control+d');
  check(nearBox(await boxOf(a), [3, 5, 5, 6.5]), 'Ctrl+D repeats the move: 1" further');
  await page.keyboard.press('Control+z');
  await menu('Object', 'object.transformAgain', 'Transform');
  check(nearBox(await boxOf(a), [3, 5, 5, 6.5]), 'Transform > Transform Again does the same');
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await menu('Object', 'object.rotate', 'Transform');
  await dialogThen('ROTATE', [['Angle', '90']]);
  check(nearBox(await boxOf(a), [1.25, 4.75, 2.75, 6.75]), 'Transform > Rotate…: 90 degrees about its middle stands the 2" x 1 1/2" rectangle upright');
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  await menu('Object', 'object.reflect', 'Transform');
  await ed.waitDialog('REFLECT');
  await page.locator('.jdv-shade').last().locator('label.jdv-chk', { hasText: 'Vertical axis' }).locator('input').check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await boxOf(a), [5, 5, 7, 6.5]) && nearBox(await boxOf(b), [1, 5, 3, 6.5]), 'Transform > Reflect…: a vertical axis through the middle of both swaps left and right');
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await menu('Object', 'object.scale', 'Transform');
  await dialogThen('SCALE', [['Scale', '200%']]);
  check(nearBox(await boxOf(a), [0, 4.25, 4, 7.25]), 'Transform > Scale…: 200% about its middle makes it 4" x 3"');
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await menu('Object', 'object.shear', 'Transform');
  await ed.waitDialog('SHEAR');
  await ed.dialogInput('Shear angle').fill('45');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await boxOf(a), [0.25, 5, 3.75, 6.5]), 'Transform > Shear…: 45 degrees on the horizontal axis about its middle leans the 2" x 1 1/2" rectangle: it is 3 1/2" wide');
  check((await ed.state()).undo === 'Shear', 'Shear… is one step, "Shear"');
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  await menu('Object', 'object.transformEach', 'Transform');
  await ed.waitDialog('TRANSFORM EACH');
  await ed.dialogInput('Angle').fill('90');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await boxOf(a), [1.25, 4.75, 2.75, 6.75]) && (await ed.state()).undo === 'Transform each', 'Transform > Transform Each…: 90 degrees about its own middle stands the rectangle upright, one step "Transform each"');
  await key('object.transformEach', 'Control+Alt+Shift+d');
  await ed.waitDialog('TRANSFORM EACH');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).undo === 'Transform each', 'Ctrl+Alt+Shift+D opens TRANSFORM EACH too (Cancel changes nothing)');

  // Offset Path…
  [a, b, c] = await reset();
  await ed.click([2, 5.75]);
  const stepsBefore = (await ed.state()).steps;
  await menu('Object', 'path.offset', 'Path');
  await ed.waitDialog('OFFSET PATH');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  const grown = await page.evaluate(() => window.jdvector.app.selectionBounds());
  check(st.steps === stepsBefore + 1 && !nearBox(grown, [1, 5, 3, 6.5]), `Path > Offset Path…: OK offsets the outline in one step (the selection now covers ${fmtBox(grown)})`);

  // Pathfinder: two overlapping squares, the second in front
  const overlap = async () => {
    const ids = await page.evaluate(() => window.jdvector.session.doc.layers.flatMap((l) => l.items.map((i) => i.id)));
    if (ids.length) await ed.run('object.delete', { ids });
    await ed.addItems([rect(1, 1, 2, 2, '#e2574a'), rect(2, 2, 2, 2, '#4a90e2')]);
  };
  const selBox = () => page.evaluate(() => window.jdvector.app.selectionBounds());
  for (const [id, label, want, parts] of [['pathfinder.unite', 'Unite', [1, 1, 4, 4], 1], ['pathfinder.minusFront', 'Minus Front', [1, 1, 3, 3], 1], ['pathfinder.intersect', 'Intersect', [2, 2, 3, 3], 1], ['pathfinder.exclude', 'Exclude', [1, 1, 4, 4], 1]]) {
    await overlap();
    await menu('Object', id, 'Pathfinder');
    st = await ed.state();
    check(st.layers[0].items.length === parts && nearBox(await selBox(), want, 1e-4), `Pathfinder > ${label}: two squares become ${parts} object covering ${fmtBox(want)}`);
    await page.keyboard.press('Control+z');
    check((await ed.state()).layers[0].items.length === 2, 'and undo gives both squares back');
  }
  // pass 2 (P2C): the six pathfinders of Object > Pathfinder: items left on the layer, the box the selection covers
  for (const [id, label, want, parts] of [['pathfinder.divide', 'Divide', [1, 1, 4, 4], 1], ['pathfinder.trim', 'Trim', [1, 1, 4, 4], 2], ['pathfinder.merge', 'Merge', [1, 1, 4, 4], 2], ['pathfinder.crop', 'Crop', [2, 2, 3, 3], 1], ['pathfinder.outline', 'Outline', [1, 1, 4, 4], 1], ['pathfinder.minusBack', 'Minus Back', [2, 2, 4, 4], 1]]) {
    await overlap();
    await menu('Object', id, 'Pathfinder');
    st = await ed.state();
    check(st.layers[0].items.length === parts && nearBox(await selBox(), want, 0.01), `Pathfinder > ${label}: two squares leave ${parts} object(s) covering ${fmtBox(want)} (${st.layers[0].items.length}, ${fmtBox(await selBox())})`);
    await page.keyboard.press('Control+z');
    check((await ed.state()).layers[0].items.length === 2, 'and undo gives both squares back');
  }
  // pass 2 (P2C): Object > Path > Outline Stroke, Object > Expand… (the dialog, OK with Enter) and the two fill rules
  await overlap();
  const [back, front] = (await ed.state()).layers[0].items.map((i) => i.id);
  await ed.select([front]);
  const stepsOs = (await ed.state()).steps;
  await menu('Object', 'path.outlineStroke', 'Path');
  st = await ed.state();
  check(st.steps === stepsOs + 1 && st.undo === 'Outline stroke' && st.layers[0].items.length === 2 && st.layers[0].items[1].type === 'group', 'Path > Outline Stroke: a square with a fill and a stroke becomes a group of the fill and the frame, one step');
  await page.keyboard.press('Control+z');
  await ed.select([front]);
  await menu('Object', 'object.expand');
  await ed.waitDialog('EXPAND');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.undo === 'Expand' && st.layers[0].items.some((i) => i.type === 'group') , 'Object > Expand…: OK (Enter) with Object and Stroke ticked expands the live square and outlines its stroke, one step "Expand"');
  await page.keyboard.press('Control+z');
  await ed.select([back, front]);
  await key('path.makeCompound', 'Control+8');
  await menu('Object', 'path.fillNonzero', 'Compound Path');
  check((await ed.state()).undo === 'Non-zero fill rule', 'Compound Path > Non-Zero Fill Rule: one step "Non-zero fill rule"');
  await menu('Object', 'path.fillEvenodd', 'Compound Path');
  check((await ed.state()).undo === 'Even-odd fill rule', 'Compound Path > Even-Odd Fill Rule: one step "Even-odd fill rule"');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // ═════════ a shortcut pressed while a menu is open ═════════
  // it closes the menu and does not act on the drawing behind it; a modifier held on its own is no shortcut
  [a, b, c] = await reset();
  await ed.select([a]);
  const stepsOpen = (await ed.state()).steps;
  const menuOpen = () => page.evaluate(() => !!document.querySelector('.jdv-menu'));
  for (const [name, combo, what] of [['Edit', 'Delete', 'Delete'], ['File', 'Control+z', 'Ctrl+Z'], ['Object', 'PageUp', 'a key that is not a menu key (the arrow keys, Enter, Home and End move inside the menu now, CTX-05)'], ['Select', 'h', 'the letter of a tool'], ['View', 'Control+y', 'Ctrl+Y (Outline)']]) {
    await ed.openMenu(name);
    check(await menuOpen(), `the ${name} menu is open`);
    await page.keyboard.press(combo);
    const st = await ed.state();
    check(!(await menuOpen()) && st.steps === stepsOpen && st.layers[0].items.length === 3 && st.outline === false && st.tool === 'select', `${what} with the ${name} menu open: the menu closes and the drawing behind it is not touched`);
  }
  await ed.openMenu('Edit');
  await page.keyboard.down('Control');
  await page.keyboard.down('Shift');
  check(await menuOpen(), 'Ctrl or Shift held down on its own does not close the menu');
  await page.keyboard.up('Shift');
  await page.keyboard.up('Control');
  await page.keyboard.press('Escape');
  check(!(await menuOpen()), 'Escape closes it');
  await page.keyboard.press('Delete');
  check((await ed.state()).layers[0].items.length === 2, 'and with no menu open the same key works again');
  await page.keyboard.press('Control+z');

  // ═════════ View ═════════
  [a, b, c] = await reset();
  await ed.run('object.align', { ids: [a], how: 'left', to: 'artboard' }).catch(() => {});
  [a, b, c] = await reset();
  const fitZoom = (await ed.state()).zoom;
  await menu('View', 'view.outline');
  check((await ed.state()).outline === true && (await ed.menuItems('View')).find((i) => i.id === 'view.outline').checked, 'View > Outline: on, and the entry shows a check mark');
  check(same(await ed.pixel([2, 5.75]), [255, 255, 255, 255]), 'in Outline view the inside of a rectangle is not filled');
  await key('view.outline', 'Control+y');
  check((await ed.state()).outline === false && !(await ed.menuItems('View')).find((i) => i.id === 'view.outline').checked, 'Ctrl+Y turns Outline off again');
  check(same((await ed.pixel([2, 5.75])).slice(0, 3), [226, 87, 74]), 'and the rectangle is filled again');

  await menu('View', 'view.actual');
  check(near((await ed.state()).zoom, 1, 1e-12) && (await ed.statusText()).zoom === '100%', 'View > Actual Size: 100%');
  await key('view.zoomIn', 'Control+Equal');
  check(near((await ed.state()).zoom, 1.5, 1e-12) && (await ed.statusText()).zoom === '150%', 'Ctrl++ zooms in to the next level (150%)');
  await menu('View', 'view.zoomIn');
  check(near((await ed.state()).zoom, 2, 1e-12), 'View > Zoom In: 200%');
  await key('view.zoomOut', 'Control+Minus');
  check(near((await ed.state()).zoom, 1.5, 1e-12), 'Ctrl+- zooms out to the level below');
  await menu('View', 'view.zoomOut');
  check(near((await ed.state()).zoom, 1, 1e-12), 'View > Zoom Out: 100%');
  await key('view.fit', 'Control+0');
  check(near((await ed.state()).zoom, fitZoom, 1e-9), `Ctrl+0 fits the artboard in the window (${Math.round(fitZoom * 100)}%)`);
  await key('view.actual', 'Control+1');
  check(near((await ed.state()).zoom, 1, 1e-12), 'Ctrl+1 is 100%');
  await page.keyboard.press('F6');
  check(near((await ed.state()).zoom, fitZoom, 1e-9), 'F6 fits too');
  await key('view.actual', 'Control+1');
  await menu('View', 'view.fit');
  check(near((await ed.state()).zoom, fitZoom, 1e-9), 'View > Fit Artboard in Window');
  // Fit All in Window: the artboard and everything that is drawn, also what lies off the sheet (a part drawn far from the corner)
  await key('view.actual', 'Control+1');
  await menu('View', 'view.fitAll');
  check(near((await ed.state()).zoom, fitZoom, 1e-9), 'View > Fit All in Window, with everything on the sheet, is the same as Fit Artboard in Window');
  const [farId] = await ed.addRects([{ x: 120, y: 80, w: 4, h: 4, fill: '#222222' }]); // far off the sheet
  const farBox = (await ed.state()).layers[0].items.find((i) => i.id === farId).bounds;
  const sheet = (await ed.state()).artboard;
  const sheetBox = [sheet.x, sheet.y, sheet.x + sheet.w, sheet.y + sheet.h];
  const inView = async (b) => page.evaluate((box) => { const v = window.jdvector.app.view.visibleBounds(); return v[0] <= box[0] + 1e-9 && v[1] <= box[1] + 1e-9 && v[2] >= box[2] - 1e-9 && v[3] >= box[3] - 1e-9; }, b);
  await key('view.fitAll', 'Control+Alt+0');
  check((await inView(farBox)) && (await inView(sheetBox)), 'Ctrl+Alt+0 shows the sheet and the part drawn far off it, together');
  await key('view.fit', 'Control+0');
  check((await inView(sheetBox)) && !(await inView(farBox)), 'Fit Artboard in Window still shows the sheet alone');
  await ed.run('object.delete', { ids: [farId] });
  // Zoom to Selection: the selected object fills the window; with nothing selected it is Fit Artboard
  await key('view.fit', 'Control+0');
  await ed.click([2, 5.75]);
  const redBox = (await ed.state()).layers[0].items.find((i) => i.id === a).bounds;
  await key('view.zoomSelection', 'Control+Alt+1');
  check((await ed.state()).zoom > fitZoom * 2 && (await inView(redBox)) && !(await inView(sheetBox)), 'Ctrl+Alt+1 (View > Zoom to Selection) zooms in on the selected object');
  await key('view.fit', 'Control+0');
  await menu('View', 'view.zoomSelection');
  check((await ed.state()).zoom > fitZoom * 2 && (await inView(redBox)), 'View > Zoom to Selection does the same from the menu');
  await page.evaluate(() => window.jdvector.app.deselect());
  await menu('View', 'view.zoomSelection');
  check(near((await ed.state()).zoom, fitZoom, 1e-9), 'Zoom to Selection with nothing selected fits the artboard');
  await page.evaluate(() => window.jdvector.app.view.setZoom(64));
  check((await ed.menuItems('View')).find((i) => i.id === 'view.zoomIn').disabled, 'Zoom In is greyed out at 6400%');
  await page.evaluate(() => window.jdvector.app.view.setZoom(0.03));
  check((await ed.menuItems('View')).find((i) => i.id === 'view.zoomOut').disabled, 'Zoom Out is greyed out at 3%');
  await key('view.fit', 'Control+0');

  const rulersShown = () => page.evaluate(() => ({ cls: document.querySelector('.jdv-canvas').classList.contains('no-rulers'), h: getComputedStyle(document.querySelector('.jdv-ruler.h')).display, v: getComputedStyle(document.querySelector('.jdv-ruler.v')).display }));
  check((await rulersShown()).h !== 'none' && (await ed.menuItems('View')).find((i) => i.id === 'view.rulers').checked, 'rulers are on at the start (and View > Rulers is checked)');
  await menu('View', 'view.rulers');
  let r = await rulersShown();
  check(r.cls && r.h === 'none' && r.v === 'none' && (await ed.state()).rulers === false, 'View > Rulers hides both rulers');
  await key('view.rulers', 'Control+r');
  r = await rulersShown();
  check(!r.cls && r.h !== 'none' && (await ed.state()).rulers === true, 'Ctrl+R shows them again');

  check((await ed.state()).prefs.showGrid === false && same(await ed.pixel([9, 7]), [255, 255, 255, 255]), 'the grid is off at the start: the paper is plain white');
  await menu('View', 'view.grid');
  check((await ed.state()).prefs.showGrid === true && (await ed.menuItems('View')).find((i) => i.id === 'view.grid').checked, 'View > Grid: on, and the entry is checked');
  const onGrid = await ed.pixel([9, 7]);
  check(!same(onGrid, [255, 255, 255, 255]) && onGrid[2] >= onGrid[0], `a grid line crosses the paper at a whole inch (pixel ${onGrid})`);
  await key('view.grid', 'Control+Quote');
  check((await ed.state()).prefs.showGrid === false && same(await ed.pixel([9, 7]), [255, 255, 255, 255]), "Ctrl+' turns the grid off");

  // snapping: Smart Guides and Snap to Point are on at the start, Snap to Grid is off
  const prefs = async () => (await ed.state()).prefs;
  const checkedNow = async (id) => (await ed.menuItems('View')).find((i) => i.id === id).checked;
  check((await prefs()).smartGuides === true && (await prefs()).snapPoints === true && (await prefs()).snapGrid === false && (await checkedNow('view.smartGuides')) && (await checkedNow('view.snapPoint')) && !(await checkedNow('view.snapGrid')), 'Smart Guides and Snap to Point are on at the start (checked), Snap to Grid is off');
  await menu('View', 'view.smartGuides');
  check((await prefs()).smartGuides === false && !(await checkedNow('view.smartGuides')), 'View > Smart Guides switches them off');
  await key('view.smartGuides', 'Control+u');
  check((await prefs()).smartGuides === true && (await checkedNow('view.smartGuides')), 'Ctrl+U switches them on again');
  await menu('View', 'view.snapPoint');
  check((await prefs()).snapPoints === false && !(await checkedNow('view.snapPoint')), 'View > Snap to Point switches it off');
  await menu('View', 'view.snapPoint');
  check((await prefs()).snapPoints === true, 'and on again');
  await menu('View', 'view.snapGrid');
  check((await prefs()).snapGrid === true && (await checkedNow('view.snapGrid')), 'View > Snap to Grid switches it on');
  await key('view.snapGrid', 'Control+Shift+Quote');
  check((await prefs()).snapGrid === false && !(await checkedNow('view.snapGrid')), "Ctrl+Shift+' switches it off");

  // Snapping (F3) is the master switch: the other three keep their own state
  check((await prefs()).snapping === true && (await checkedNow('view.snapping')), 'Snapping is on at the start (checked)');
  await menu('View', 'view.snapping');
  check((await prefs()).snapping === false && !(await checkedNow('view.snapping')) && (await prefs()).snapPoints === true, 'View > Snapping switches all snapping off and leaves Snap to Point as it was');
  await key('view.snapping', 'F3');
  check((await prefs()).snapping === true && (await checkedNow('view.snapping')), 'F3 switches snapping on again');

  // Guides (pass 2, agent P2A): Hide / Show, Lock, Make and Clear, from the menu and with their keys (the drawing side is e2e/editor-pass2-guides.mjs)
  {
    const guidesSub = () => ed.menuItems('View', 'Guides');
    const labels = (await guidesSub()).map((i) => [i.label, i.keys]);
    check(same(labels, [['Hide Guides', 'Ctrl+;'], ['Lock Guides', 'Ctrl+Alt+;'], ['Make Guides', 'Ctrl+5'], ['Clear Guides', '']]), `View > Guides: ${JSON.stringify(labels)}`);
    const [r1] = await reset();
    const gstate = () => page.evaluate(() => ({ n: (window.jdvector.session.doc.guides || []).length, visible: window.jdvector.app.guidesUi?.visible !== false, locked: !!window.jdvector.app.guidesUi?.locked }));
    check((await guidesSub()).find((i) => i.id === 'view.guidesClear').disabled && (await guidesSub()).find((i) => i.id === 'view.guidesMake').disabled, 'Clear Guides (no guides) and Make Guides (nothing selected) are greyed out');
    await menu('View', 'view.guidesShow', 'Guides');
    check(!(await gstate()).visible && (await guidesSub())[0].label === 'Show Guides', 'View > Guides > Hide Guides: the guides are hidden and the entry reads Show Guides');
    await key('view.guidesShow', 'Control+Semicolon');
    check((await gstate()).visible && (await guidesSub())[0].label === 'Hide Guides', 'Ctrl+; shows them again');
    await menu('View', 'view.guidesLock', 'Guides');
    check((await gstate()).locked && (await guidesSub()).find((i) => i.id === 'view.guidesLock').checked, 'View > Guides > Lock Guides: locked, with a check mark');
    await key('view.guidesLock', 'Control+Alt+Semicolon');
    check(!(await gstate()).locked && !(await guidesSub()).find((i) => i.id === 'view.guidesLock').checked, 'Ctrl+Alt+; unlocks them');
    await ed.select([r1]);
    await menu('View', 'view.guidesMake', 'Guides');
    check((await gstate()).n === 4 && (await ed.state()).undo === 'Make guides' && (await ed.state()).layers[0].items.length === 2, 'View > Guides > Make Guides: the selected rectangle became four guides (undo text "Make guides")');
    await page.keyboard.press('Control+z');
    check((await gstate()).n === 0 && (await ed.state()).layers[0].items.length === 3, 'Undo brings the rectangle back and takes the guides away');
    await ed.select([r1]);
    await key('view.guidesMake', 'Control+5');
    check((await gstate()).n === 4, 'Ctrl+5 makes guides too');
    check(!(await guidesSub()).find((i) => i.id === 'view.guidesClear').disabled, 'Clear Guides can act now');
    await menu('View', 'view.guidesClear', 'Guides');
    check((await gstate()).n === 0 && (await ed.state()).undo === 'Clear guides', 'View > Guides > Clear Guides removes them all in one step ("Clear guides")');
    await page.keyboard.press('Control+z');
    check((await gstate()).n === 4, 'one Undo brings them all back');
    await ed.run('guide.clear', {});
    await reset();
  }

  // ═════════ Window ═════════
  for (const [id, name] of [['properties', 'Properties'], ['align', 'Align'], ['info', 'Info'], ['layers', 'Layers'], ['pathfinder', 'Pathfinder']]) {
    const shown = () => page.evaluate((i) => !document.querySelector(`.jdv-fpanel[data-panel="${i}"]`).hidden, id);
    check(await shown() && (await ed.menuItems('Window')).find((i) => i.id === `window.panel.${id}`).checked, `${name} panel is shown (Window > ${name} is checked)`);
    await menu('Window', `window.panel.${id}`);
    check(!(await shown()) && !(await ed.menuItems('Window')).find((i) => i.id === `window.panel.${id}`).checked, `Window > ${name} hides the panel`);
    await menu('Window', `window.panel.${id}`);
    check(await shown(), `and shows it again`);
  }

  // ═════════ Help ═════════
  await menu('Help', 'help.shortcuts');
  await ed.waitDialog('KEYBOARD SHORTCUTS');
  let dlg = await ed.dialog();
  const everyShortcut = Object.values(SHOWN).flat().filter(([, k]) => k).every(([, k]) => dlg.text.includes(k));
  check(everyShortcut, 'Help > Keyboard Shortcuts lists every shortcut the menus show');
  check(/Selection\s+V/.test(dlg.text) && /Hand\s+H/.test(dlg.text) && /Zoom\s+Z/.test(dlg.text) && /Mouse wheel/.test(dlg.text), 'and the tool letters and the mouse moves');
  check(['Shift+wheel', 'Alt+wheel', 'Ctrl+wheel', 'Two-finger swipe', 'Pinch', 'Hold Space', 'Double-click the Hand tool', 'Double-click the Zoom tool', 'Hold Ctrl and drag', 'Ctrl+click on empty space', 'Hold Alt over it'].every((t) => dlg.text.includes(t)), 'and the wheel, touchpad, Space, double-click and Pen gestures');
  check(dlg.buttonsInView && dlg.buttons.join() === 'OK', 'the dialog\'s OK button is in view');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  await menu('Help', 'help.about');
  await ed.waitDialog('ABOUT ALMOSTVECTOR');
  dlg = await ed.dialog();
  check(/Vector drawing for the sheet metal shop/.test(dlg.text) && dlg.text.includes('Version ' + JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version), 'Help > About AlmostVector says what the program is, with its version');
  check(/Built with open-source libraries\. The full list, with each license, is under Open-Source Licenses\./.test(dlg.text) && /Open-Source Licenses/.test(dlg.text), 'and points to the full list of libraries, above an "Open-Source Licenses" button');
  await shotBoth(page, 'jdvector-about');
  await page.locator('.jdv-shade').last().locator('.jdv-about button.jdv-btn', { hasText: 'Open-Source Licenses' }).click();
  await ed.waitDialog('OPEN-SOURCE LICENSES');
  dlg = await ed.dialog();
  check(/immer 11\.\d+\.\d+/.test(dlg.text) && /@cantoo\/pdf-lib/.test(dlg.text) && /Copyright \(c\)/.test(dlg.text) && dlg.buttonsInView, 'the button opens the license texts of the packages inside the program');
  await shotBoth(page, 'jdvector-licenses');
  await ed.pressButton('OK');
  await ed.pressButton('OK');
  await ed.waitNoDialog();

  // ═════════ Edit > Preferences ═════════
  await menu('Edit', 'edit.preferences');
  await ed.waitDialog('PREFERENCES');
  await page.locator('.jdv-dlg input[title="Nudge distance"]').fill('1/8');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(near((await ed.state()).prefs.nudge, 0.125), 'Edit > Preferences: the nudge distance typed as 1/8 is saved');
  await key('edit.preferences', 'Control+,');
  await ed.waitDialog('PREFERENCES');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check(near((await ed.state()).prefs.nudge, 0.125), 'Ctrl+, opens it; Escape closes it without a change');

  // ═════════ File ═════════
  [a, b, c] = await reset();
  await key('file.setup', 'Control+Alt+p');
  await ed.waitDialog('DOCUMENT SETUP');
  await page.locator('.jdv-dlg input[title="Width"]').fill('17');
  await page.locator('.jdv-dlg input[title="Height"]').fill('11');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.artboard.w === 17 && st.artboard.h === 11 && st.dirty, 'Ctrl+Alt+P: Document Setup changes the artboard to 17 x 11 (one undo step)');
  await page.keyboard.press('Control+z');
  check((await ed.state()).artboard.w === 11, 'Ctrl+Z gives the old size back');
  await menu('File', 'file.setup');
  await ed.waitDialog('DOCUMENT SETUP');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();

  // Save As, Save
  await ed.host.next({ save: [BRACKET] });
  await menu('File', 'file.saveAs');
  await page.waitForFunction(() => document.title.startsWith('bracket.jdv'));
  st = await ed.state();
  check(st.file.path === BRACKET && !st.dirty && st.title === 'bracket.jdv - AlmostVector', `File > Save As… writes the drawing: "${st.title}", not unsaved`);
  check((await ed.host.files())[BRACKET]?.includes('"format"'), 'the file is on the "disk"');
  check((await ed.toasts()).some((t) => t.text === `Drawing saved: ${BRACKET}`), 'a message says "Drawing saved: C:\\Jobs\\bracket.jdv"');
  await ed.click([2, 5.75]);
  await page.keyboard.press('ArrowRight');
  check((await ed.state()).dirty && (await ed.state()).title.startsWith('• '), 'a change makes the drawing unsaved (• in the title)');
  await ed.host.clearLog();
  await key('file.save', 'Control+s');
  await page.waitForFunction(() => !window.jdvector.isDirty());
  check((await ed.host.log()).some((l) => l.call === 'writeFile' && l.path === BRACKET) && !(await ed.host.log()).some((l) => l.call === 'exportFile'), 'Ctrl+S saves in place (no file dialog)');
  await ed.host.next({ save: [] });
  await key('file.saveAs', 'Control+Shift+s');
  await page.waitForFunction(() => window.__hostLog.some((l) => l.call === 'exportFile'));
  check((await ed.state()).file.path === BRACKET, 'Ctrl+Shift+S asks for a file; cancelling it changes nothing');
  await ed.click([2, 5.75]);
  await page.keyboard.press('ArrowRight');
  await ed.host.clearLog();
  await menu('File', 'file.save');
  await page.waitForFunction(() => !window.jdvector.isDirty());
  check((await ed.host.log()).some((l) => l.call === 'writeFile'), 'File > Save saves in place');

  // New
  await ed.click([2, 5.75]);
  await page.keyboard.press('ArrowRight');
  await menu('File', 'file.new');
  await ed.waitDialog('NEW DOCUMENT');
  dlg = await ed.dialog();
  check(dlg.buttons.join() === 'Create,Cancel' && dlg.primary === 'Create', 'File > New… asks for a name and size (Create / Cancel)');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check((await ed.state()).file.name === 'bracket.jdv' && (await ed.state()).layers[0].items.length === 3, 'Cancel leaves the drawing alone');
  await key('file.new', 'Control+n');
  await ed.waitDialog('NEW DOCUMENT');
  await page.locator('.jdv-dlg input[aria-label="Name"]').fill('Hanger');
  await ed.pressButton('Create');
  await ed.waitNoDialog(); // New asks nothing: the drawing with unsaved changes keeps its tab (the question comes when it is closed)
  st = await ed.state();
  check(st.layers[0].items.length === 0 && st.file.name === 'Hanger' && st.title === 'Hanger - AlmostVector' && !st.dirty, 'a new empty drawing named Hanger in a tab of its own (bracket.jdv keeps its unsaved changes in its tab)');

  // Open, Open Recent
  await ed.host.next({ open: [OTHER] });
  await key('file.open', 'Control+o');
  await page.waitForFunction(() => document.title.startsWith('other.jdv'));
  st = await ed.state();
  check(st.artboard.w === 17 && st.artboard.name === 'Sheet B' && st.layers[0].items.length === 1 && st.layers[0].items[0].name === 'Plate', 'Ctrl+O opens a drawing from disk');
  check((await ed.host.log()).some((l) => l.call === 'importFile' && ['jdv', 'svg', 'dxf'].every((x) => l.filters[0].extensions.includes(x))), 'the open dialog is offered .jdv, .svg and .dxf files');
  items = await ed.menuItems('File');
  check(!items.find((i) => i.id === 'file.openRecent').disabled, 'Open Recent is available now');
  await menu('File', 'bracket.jdv', 'Open Recent');
  viaMenu.add('file.openRecent');
  await page.waitForFunction(() => document.title.includes('bracket.jdv'));
  st = await ed.state();
  check(st.file.path === BRACKET && st.layers[0].items.length === 3 && st.artboard.w === 11, 'File > Open Recent > bracket.jdv opens what was saved');
  await ed.host.next({ open: [OTHER] });
  await menu('File', 'file.open');
  await page.waitForFunction(() => document.title.startsWith('other.jdv'));
  check((await ed.state()).file.name === 'other.jdv', 'File > Open…');
  const recentLabels = await page.evaluate(async () => { const r = await window.jdvectorHost.getRecent(); return r.map((x) => x.name); });
  check(same(recentLabels, ['other.jdv', 'bracket.jdv']), 'the recent list has both, newest first');
  await menu('File', 'Clear Recent Files', 'Open Recent');
  await page.waitForFunction(() => window.jdvector.app.recent.length === 0);
  check((await ed.menuItems('File')).find((i) => i.id === 'file.openRecent').disabled, 'Clear Recent Files empties the list (Open Recent is greyed out again)');

  // Place… and Export: each opens a dialog (the host's file dialog at the least); every one is cancelled here, so nothing is written
  // (e2e/editor-import.mjs and e2e/editor-export.mjs do the real work)
  await ed.host.clearLog();
  const hostCalls = async (name) => (await ed.host.log()).filter((l) => l.call === name);
  await menu('File', 'file.place');
  await page.waitForFunction(() => window.__hostLog.some((l) => l.call === 'importFile'));
  let first = (await hostCalls('importFile'))[0];
  check(/^Drawings to place/.test(first.filters[0].name) && same(first.filters[0].extensions, ['svg', 'dxf']), 'File > Place… asks the host for an SVG or DXF file (cancelled: nothing happens)');
  await key('file.place', 'Control+Shift+p');
  await page.waitForFunction(() => window.__hostLog.filter((l) => l.call === 'importFile').length === 2);
  check(true, 'Ctrl+Shift+P asks for it too');
  await menu('File', 'file.exportSvg', 'Export');
  await page.waitForFunction(() => window.__hostLog.some((l) => l.call === 'exportFile' && /\.svg$/.test(l.defaultName)));
  check(true, 'File > Export > Export SVG…: with one artboard the Save dialog comes at once');
  await menu('File', 'file.exportPdf', 'Export');
  await page.waitForFunction(() => window.__hostLog.some((l) => l.call === 'exportFile' && /\.pdf$/.test(l.defaultName)));
  check(true, 'File > Export > Export PDF…: the same');
  await menu('File', 'file.exportDxf', 'Export');
  await ed.waitDialog('EXPORT DXF');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check(true, 'File > Export > Export DXF… opens EXPORT DXF');
  await menu('File', 'file.exportPng', 'Export');
  await ed.waitDialog('EXPORT PNG');
  await ed.pressButton('Cancel');
  await ed.waitNoDialog();
  check(true, 'File > Export > Export PNG… opens EXPORT PNG');
  check((await hostCalls('writeFile')).length === 0 && Object.keys(await ed.host.files()).length === 2, 'nothing was written by any of them');

  // ═════════ icons ═════════
  // the menus draw their icons in the left column (a switch shows its check mark there instead), and nowhere in the window is the
  // dashed "missing icon" square (the strip, the panels, the status bar, every menu and its submenus are looked at)
  await reset(); // three rectangles
  await page.keyboard.press('Control+a'); // all selected: every submenu can open
  const ICONS_SHOWN = {
    File: ['New…', 'Open…', 'Save', 'Save As…', 'Close', 'Document Setup…'],
    Edit: ['Undo', 'Redo', 'Copy', 'Paste', 'Delete', 'Preferences…'],
    Object: ['Group', 'Ungroup', 'Lock', 'Unlock All', 'Hide', 'Show All'],
    View: ['Zoom In', 'Zoom Out', 'Fit Artboard in Window', 'Fit All in Window', 'Zoom to Selection', 'Actual Size'],
    Help: ['Keyboard Shortcuts…', 'About AlmostVector'],
  };
  for (const [name, want] of Object.entries(ICONS_SHOWN)) {
    const got = (await ed.menuItems(name)).filter((i) => i.icon).map((i) => i.label.replace(/^(Undo|Redo) .*/, '$1')); // "Undo Move" is Undo
    check(same(got, want), `${name} menu draws icons for ${want.join(', ')}${same(got, want) ? '' : ` (got ${got.join(', ')})`}`);
  }
  const arrange = (await ed.menuItems('Object', 'Arrange')).filter((i) => i.icon).map((i) => i.label);
  check(same(arrange, ['Bring to Front', 'Send to Back']), 'Object > Arrange draws icons for Bring to Front and Send to Back');
  for (const [name, ids] of [['View', ['view.outline', 'view.rulers', 'view.grid', 'view.snapping', 'view.smartGuides', 'view.snapPoint', 'view.snapGrid']], ['Window', ['window.panel.properties', 'window.panel.align', 'window.panel.layers', 'window.panel.pathfinder']]]) {
    const items = await ed.menuItems(name);
    check(ids.every((id) => { const i = items.find((x) => x.id === id); return i && !i.icon && typeof i.checked === 'boolean'; }), `${name}: the switches have a check mark as their state and no icon`);
  }
  const missingIcons = () => page.evaluate(() => document.querySelectorAll('svg:has(circle[r="2"]):has(rect[rx="3"][stroke-dasharray])').length);
  check((await missingIcons()) === 0, 'no missing-icon square in the window (strip, panels, status bar)');
  for (const name of ['File', 'Edit', 'Object', 'Select', 'View', 'Window', 'Help']) {
    await ed.openMenu(name);
    for (const sub of await page.locator('.jdv-menu:not(.sub) .jdv-menu-item.has-sub:not(.disabled)').all()) {
      await sub.hover();
      if ((await missingIcons()) !== 0) throw new Error(`FAIL: a missing-icon square in a submenu of ${name}`);
    }
    if ((await missingIcons()) !== 0) throw new Error(`FAIL: a missing-icon square in the ${name} menu`);
    await page.keyboard.press('Escape');
  }
  check(true, 'no missing-icon square in any menu or submenu');

  // ═════════ the drawing tabs' entries (e2e/editor-tabs.mjs checks what they do) ═════════
  const tabCount = () => page.evaluate(() => document.querySelectorAll('.jdv-doctab').length);
  const answerQuestions = async (button) => {
    for (let i = 0; i < 25; i++) {
      if (await ed.dialogCount()) {
        await ed.pressButton(button);
        await ed.waitNoDialog();
      } else await page.waitForTimeout(40);
    }
  };
  check((await tabCount()) >= 3, 'several drawings are open by now, a tab each');
  const title0 = await page.evaluate(() => document.title);
  await key('window.nextDrawing', 'Control+PageDown');
  await page.waitForFunction((t) => document.title !== t, title0);
  await key('window.prevDrawing', 'Control+PageUp');
  await page.waitForFunction((t) => document.title === t, title0);
  await menu('Window', 'window.nextDrawing');
  await page.waitForFunction((t) => document.title !== t, title0);
  await menu('Window', 'window.prevDrawing');
  await page.waitForFunction((t) => document.title === t, title0);
  check(true, 'Window > Next Drawing / Previous Drawing and Ctrl+PageDown / Ctrl+PageUp move between the tabs');
  await menu('File', 'file.saveAll');
  await page.waitForTimeout(200);
  const n0 = await tabCount();
  await menu('File', 'file.close');
  await answerQuestions("Don't Save");
  await key('file.close', 'Control+w');
  await answerQuestions("Don't Save");
  check((await tabCount()) === n0 - 2, 'File > Close and Ctrl+W each close the drawing that is up');
  await menu('File', 'file.closeAll');
  await answerQuestions("Don't Save");
  check((await tabCount()) === 1 && (await ed.state()).title === 'Untitled - AlmostVector', 'File > Close All leaves one fresh Untitled');

  // ═════════ nothing left out ═════════
  const all = await page.evaluate(() => [...window.jdvector.app.catalog.entries.values()].map((e) => ({ id: e.id, key: !!e.shortcut })));
  const missingMenu = all.filter((e) => !viaMenu.has(e.id)).map((e) => e.id);
  const missingKey = all.filter((e) => e.key && !viaKey.has(e.id)).map((e) => e.id);
  check(missingMenu.length === 0, `every one of the ${all.length} menu entries was chosen from its menu${missingMenu.length ? ` (missing: ${missingMenu.join(', ')})` : ''}`);
  check(missingKey.length === 0, `every entry with a shortcut was run with its key${missingKey.length ? ` (missing: ${missingKey.join(', ')})` : ''}`);

  noErrors(errors);
} finally {
  await ed.close();
}
