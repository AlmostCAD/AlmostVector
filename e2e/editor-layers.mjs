// The Layers panel with the real mouse and keyboard: what it lists (top layer first), a click selects, Shift / Ctrl add, a double-click
// renames, the eye hides, the lock locks, drag moves a layer among layers and an object onto a layer, a group or beside another object,
// New Layer / Delete Layer, the right-click menu, the colour chip, folding. Every change is ONE undo step with a sentence-case label.
import { startEditor, check, noErrors, shotBoth } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const steps = async () => (await ed.state()).steps;
const sel = async () => (await ed.state()).selection;
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);

/** The rows of the panel as they stand: [{ kind, id, name, count, cls }] from the top. */
const rows = () => page.evaluate(() => [...document.querySelectorAll('.jdv-layers .jdv-lrow')].map((r) => ({
  kind: r.dataset.kind,
  id: r.dataset.id,
  name: (r.querySelector('.jdv-lname') || r.querySelector('.jdv-lname-edit'))?.textContent || r.querySelector('.jdv-lname-edit')?.value || '',
  count: r.querySelector('.jdv-lcount')?.textContent || '',
  cls: ['active', 'selected', 'off', 'islocked'].filter((c) => r.classList.contains(c)),
})));
const rowOf = (id) => page.locator(`.jdv-layers .jdv-lrow[data-id="${id}"]`);
const layerBy = (st, name) => st.layers.find((l) => l.name === name);
const footBtn = (label) => page.locator(`.jdv-layerspanel button[aria-label="${label}"]`);
const rowBtn = (id, label) => rowOf(id).locator(`button[aria-label="${label}"]`);
const white = (px) => px[0] > 245 && px[1] > 245 && px[2] > 245;
const names = (st) => st.layers.map((l) => l.name);
const idsOf = (layer) => layer.items.map((i) => i.id);

/** Drags one row onto another with the real mouse; `where` is the part of the target row: 'top', 'mid' or 'bottom'. */
async function dragRow(fromId, toId, where = 'mid', { release = true } = {}) {
  const a = await rowOf(fromId).boundingBox();
  const b = await rowOf(toId).boundingBox();
  const x0 = a.x + a.width * 0.6;
  const y0 = a.y + a.height / 2;
  const x1 = b.x + b.width * 0.6;
  const y1 = b.y + b.height * (where === 'top' ? 0.12 : where === 'bottom' ? 0.88 : 0.5);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 8, y0 + ((y1 - y0) * i) / 8);
  if (release) await page.mouse.up();
}

try {
  const [a, b, c] = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 3, y: 1.5, w: 2, h: 1, fill: '#4a90e2' },
  ]);
  await ed.settle();
  let st = await ed.state();
  const L1 = st.layers[0].id;
  const start = st.steps;

  // ═════════ what the panel lists ═════════
  const title = await page.locator('.jdv-fpanel[data-panel="layers"] .jdv-panel-title').innerText();
  check(title === 'LAYERS', `the panel is called LAYERS ("${title}")`);
  let list = await rows();
  check(same(list.map((r) => r.kind), ['layer', 'path', 'path', 'path']), `one layer and its three objects: ${list.map((r) => r.kind)}`);
  check(list[0].name === 'Layer 1' && list[0].count === '3' && list[0].cls.includes('active'), 'the layer row says Layer 1, 3 objects, and is the active layer');
  check(same(list.slice(1).map((r) => r.id), [c, b, a]), 'the objects are listed top first: the last one drawn is the first row');
  check(list.slice(1).every((r) => r.name === 'Rectangle'), 'an unnamed rectangle is called Rectangle');
  check(await footBtn('Delete Layer').isDisabled(), 'with one layer the Delete Layer button is switched off (a drawing needs a layer)');
  check(await footBtn('New Layer').isEnabled(), 'New Layer is on');

  // ═════════ a click on a row selects ═════════
  await rowOf(a).click();
  check(same(await sel(), [a]) && (await rows()).find((r) => r.id === a).cls.includes('selected'), 'a click on an object row selects it, and the row shows it');
  check((await ed.statusText()).sel === '1 path', 'the status bar follows');
  await rowOf(b).click({ modifiers: ['Control'] });
  check(same(await sel(), [a, b]), 'Ctrl + click adds the next object');
  await rowOf(c).click({ modifiers: ['Shift'] });
  check(same(await sel(), [a, b, c]), 'Shift + click adds too');
  await rowOf(b).click({ modifiers: ['Control'] });
  check(same(await sel(), [a, c]), 'Ctrl + click on a selected one takes it out');
  await rowOf(b).click();
  check(same(await sel(), [b]) && (await steps()) === start, 'a plain click selects only that one; selecting is no undo step');
  // the canvas drives the rows
  await ed.click([2, 5.75]);
  list = await rows();
  check(same(list.filter((r) => r.cls.includes('selected')).map((r) => r.id), [a]), 'a click on the drawing shows that object in the list');
  await ed.click([9.5, 1]);
  check((await rows()).every((r) => !r.cls.includes('selected')), 'a click on empty paper clears the highlight');

  // ═════════ rename ═════════
  const s0 = await steps();
  await rowOf(a).locator('.jdv-lname').dblclick();
  check(await page.locator('.jdv-lname-edit').isVisible() && (await page.locator('.jdv-lname-edit').inputValue()) === 'Rectangle', 'a double-click on a name opens it for typing, the old name in the box');
  await page.keyboard.type('Supply duct');
  await page.keyboard.press('Enter');
  list = await rows();
  st = await ed.state();
  check(list.find((r) => r.id === a).name === 'Supply duct' && st.undo === 'Rename' && (await steps()) === s0 + 1, 'Enter keeps the new name: one undo step named Rename');
  await rowOf(a).locator('.jdv-lname').dblclick();
  await page.keyboard.type('Nope');
  await page.keyboard.press('Escape');
  check((await rows()).find((r) => r.id === a).name === 'Supply duct' && (await steps()) === s0 + 1, 'Escape keeps the old name: nothing changes');
  await rowOf(a).locator('.jdv-lname').dblclick();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await page.keyboard.press('Enter');
  check((await rows()).find((r) => r.id === a).name === 'Supply duct' && (await steps()) === s0 + 1, 'an empty name is not accepted: the old one stays');
  await page.keyboard.press('Control+z');
  check((await rows()).find((r) => r.id === a).name === 'Rectangle', 'Ctrl+Z puts the old name back');
  // a layer, and leaving the box with the mouse keeps the typing
  await rowOf(L1).locator('.jdv-lname').dblclick();
  await page.keyboard.type('Ducts');
  await page.mouse.click(700, 500); // a click on the drawing area: the box loses the focus
  st = await ed.state();
  check(st.layers[0].name === 'Ducts' && st.undo === 'Rename layer', 'a layer is renamed the same way (leaving the box keeps it): Rename layer');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].name === 'Layer 1', 'undone: Layer 1');
  await ed.settle();

  // ═════════ the eye and the lock of an object ═════════
  const centreA = [2, 5.75];
  check(!white(await ed.pixel(centreA)), 'the red rectangle is drawn');
  await ed.click(centreA);
  const h0 = await steps();
  await rowBtn(a, 'Hide').click();
  st = await ed.state();
  check(white(await ed.pixel(centreA)), 'Hide: the rectangle is not drawn any more');
  check(st.layers[0].items.find((i) => i.id === a).hidden && st.undo === 'Hide' && (await steps()) === h0 + 1, 'one undo step named Hide');
  check((await sel()).length === 0, 'a hidden object leaves the selection');
  check((await rows()).find((r) => r.id === a).cls.includes('off'), 'its row is dimmed');
  await ed.click(centreA);
  check((await sel()).length === 0, 'a click where it was does not find it');
  await rowOf(a).click();
  check((await sel()).length === 0, 'a click on its row does not select it either');
  await rowBtn(a, 'Show').click();
  check(!white(await ed.pixel(centreA)) && (await ed.state()).undo === 'Show', 'Show: it is back, one undo step named Show');
  await rowBtn(a, 'Lock').click();
  st = await ed.state();
  check(st.layers[0].items.find((i) => i.id === a).locked && st.undo === 'Lock', 'Lock: one undo step named Lock');
  check((await rows()).find((r) => r.id === a).cls.includes('islocked'), 'its row says it is locked');
  await ed.click(centreA);
  check((await sel()).length === 0, 'a locked object cannot be picked on the drawing');
  await ed.drag([0.5, 4.5], [3.5, 7.2]);
  check((await sel()).length === 0, 'nor with a box');
  await rowOf(a).click();
  check((await sel()).length === 0, 'nor from the list');
  await rowBtn(a, 'Unlock').click();
  check((await ed.state()).undo === 'Unlock', 'Unlock: one undo step named Unlock');
  await ed.click(centreA);
  check(same(await sel(), [a]), 'and it can be picked again');
  await ed.click([9.5, 1]);

  // ═════════ the eye and the lock of a layer ═════════
  const e0 = await steps();
  await rowBtn(L1, 'Hide Layer').click();
  st = await ed.state();
  check(!st.layers[0].visible && st.undo === 'Hide layer' && (await steps()) === e0 + 1, 'Hide Layer: one undo step named Hide layer');
  check(white(await ed.pixel(centreA)) && white(await ed.pixel([6, 5.75])) && white(await ed.pixel([4, 2])), 'nothing of the layer is drawn');
  check((await rows())[0].cls.includes('off') && (await rows()).slice(1).every((r) => r.cls.includes('off')), 'the layer row and its object rows are dimmed');
  await ed.click(centreA);
  check((await sel()).length === 0, 'nothing on a hidden layer can be picked');
  await rowBtn(L1, 'Show Layer').click();
  check(!white(await ed.pixel(centreA)) && (await ed.state()).undo === 'Show layer', 'Show Layer: back, one undo step named Show layer');
  await ed.click(centreA);
  await rowBtn(L1, 'Lock Layer').click();
  st = await ed.state();
  check(st.layers[0].locked && st.undo === 'Lock layer', 'Lock Layer: one undo step named Lock layer');
  check((await sel()).length === 0, 'locking the layer takes its objects out of the selection');
  await ed.click(centreA);
  check((await sel()).length === 0, 'nothing on a locked layer can be picked');
  await rowOf(b).click();
  check((await sel()).length === 0, 'nor from the list');
  await rowBtn(L1, 'Unlock Layer').click();
  check((await ed.state()).undo === 'Unlock layer', 'Unlock Layer: one undo step named Unlock layer');
  await ed.click(centreA);
  check(same(await sel(), [a]), 'picked again');
  await ed.click([9.5, 1]);

  // ═════════ New Layer ═════════
  const n0 = await steps();
  await footBtn('New Layer').click();
  st = await ed.state();
  check(st.layers.length === 2 && st.undo === 'New layer' && (await steps()) === n0 + 1, 'New Layer adds a layer: one undo step named New layer');
  const L2 = st.layers[1].id;
  check(st.layers[1].name === 'Layer 2' && st.layers[1].color !== st.layers[0].color, `it is called Layer 2 and has its own colour (${st.layers[0].color} / ${st.layers[1].color})`);
  list = await rows();
  check(list[0].id === L2 && list[0].cls.includes('active') && !list.find((r) => r.id === L1).cls.includes('active'), 'it is on top of the list and is the active layer');
  check(await footBtn('Delete Layer').isEnabled(), 'with two layers Delete Layer is on');
  const added = await ed.addRects([{ x: 8, y: 1, w: 1.5, h: 1, fill: '#d6a21e' }]);
  st = await ed.state();
  check(idsOf(st.layers[1]).join() === added.join(), 'new drawing goes on the active layer');
  await ed.click([9.5, 7.8]);
  await rowOf(L1).click();
  check((await rows()).find((r) => r.id === L1).cls.includes('active') && (await sel()).length === 0, 'a click on a layer row makes it the active layer, and selects nothing');
  await rowOf(added[0]).click();
  check((await rows()).find((r) => r.id === L2).cls.includes('active') && same(await sel(), added), 'a click on an object makes its layer the active one');
  await ed.click([9.5, 7.8]);

  // INFO sits above Layers in the docked 30 % of the column (bug 21), so the list is shorter than it was: pull the splitter up to see all the rows, as a person does
  const sbox = await page.locator('.jdv-hsplit').boundingBox();
  await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + 2);
  await page.mouse.down();
  await page.mouse.move(sbox.x + sbox.width / 2, sbox.y - 150, { steps: 6 });
  await page.mouse.up();
  await ed.frames();

  // ═════════ drag: a layer among the layers ═════════
  const m0 = await steps();
  await dragRow(L1, L2, 'top'); // Layer 1 above Layer 2
  st = await ed.state();
  check(same(names(st), ['Layer 2', 'Layer 1']) && st.undo === 'Move layer' && (await steps()) === m0 + 1, `dragging Layer 1 above Layer 2 restacks the layers: one undo step named Move layer (${names(st)})`);
  check((await rows())[0].id === L1, 'and the list shows it');
  await page.keyboard.press('Control+z');
  check(same(names(await ed.state()), ['Layer 1', 'Layer 2']), 'undone');
  await dragRow(L2, L1, 'bottom'); // Layer 2 below Layer 1
  check(same(names(await ed.state()), ['Layer 2', 'Layer 1']), 'dropping on the lower half of a row puts the layer below it');
  await page.keyboard.press('Control+z');
  const mm = await steps();
  await dragRow(L1, L1, 'mid');
  check((await steps()) === mm, 'dropping a layer on itself changes nothing');
  await ed.settle();

  // ═════════ drag: an object onto a layer, beside another object ═════════
  const d0 = await steps();
  await dragRow(c, L2, 'mid'); // c (on Layer 1) onto Layer 2
  st = await ed.state();
  check(idsOf(st.layers[1]).includes(c) && !idsOf(st.layers[0]).includes(c) && st.undo === 'Reorder' && (await steps()) === d0 + 1, 'dragging an object onto another layer moves it there (on top): one undo step named Reorder');
  check(same(await sel(), []), 'and it does not select anything (a drag is not a click)');
  await page.keyboard.press('Control+z');
  check(idsOf((await ed.state()).layers[0]).join() === [a, b, c].join(), 'undone: a, b, c');
  // in the same layer: a (bottom) up above c (top)
  await dragRow(a, c, 'top');
  st = await ed.state();
  check(idsOf(st.layers[0]).join() === [b, c, a].join(), `dropping on the upper half of c's row puts a above c: paint order b, c, a (${idsOf(st.layers[0]).map((i) => ({ [a]: 'a', [b]: 'b', [c]: 'c' }[i]))})`);
  await page.keyboard.press('Control+z');
  await dragRow(c, a, 'bottom'); // c (top) below a (bottom)
  check(idsOf((await ed.state()).layers[0]).join() === [c, a, b].join(), 'dropping on the lower half of a row puts it below that one: paint order c, a, b');
  await page.keyboard.press('Control+z');
  check(idsOf((await ed.state()).layers[0]).join() === [a, b, c].join(), 'undone');
  // a drop on nothing, and a drag that is only a click-and-wiggle
  const dd = await steps();
  const rb = await rowOf(a).boundingBox();
  await page.mouse.move(rb.x + rb.width * 0.6, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(700, 400, { steps: 6 });
  await page.mouse.up();
  check((await steps()) === dd, 'letting go over the drawing (not on a row) changes nothing');
  await page.mouse.move(rb.x + rb.width * 0.6, rb.y + rb.height / 2);
  await page.mouse.down();
  await page.mouse.move(rb.x + rb.width * 0.6 + 2, rb.y + rb.height / 2 + 1);
  await page.mouse.up();
  check((await steps()) === dd && same(await sel(), [a]), 'a tiny wobble is still a click: it selects');
  await ed.click([9.5, 1]);

  // ═════════ groups ═════════
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  await page.keyboard.press('Control+g');
  st = await ed.state();
  const grp = st.layers[0].items.find((i) => i.type === 'group');
  check(!!grp && grp.items.length === 2, 'Ctrl+G groups the two rectangles');
  list = await rows();
  const grow = list.find((r) => r.id === grp.id);
  check(grow.kind === 'group' && grow.name === 'Group' && grow.count === '2', 'the list shows a Group row with its 2 objects');
  const rowsBefore = list.length;
  check(!list.some((r) => r.id === a || r.id === b), 'folded: the group hides its two objects');
  await rowBtn(grp.id, 'Show Contents').click();
  list = await rows();
  const gi = list.findIndex((r) => r.id === grp.id);
  check(list.length === rowsBefore + 2 && same(list.slice(gi + 1, gi + 3).map((r) => r.id).sort(), [a, b].sort()), 'the arrow unfolds it: the two objects appear below the group');
  await rowBtn(grp.id, 'Hide Contents').click();
  check((await rows()).length === rowsBefore, 'and folds it again');
  const g0 = await steps();
  await dragRow(c, grp.id, 'mid'); // c into the group
  st = await ed.state();
  const grp2 = st.layers[0].items.find((i) => i.type === 'group');
  check(grp2.items.length === 3 && st.layers[0].items.length === 1 && st.undo === 'Reorder' && (await steps()) === g0 + 1, 'dragging an object onto the middle of a group puts it in the group: one undo step named Reorder');
  await page.keyboard.press('Control+z');
  check((await ed.state()).layers[0].items.find((i) => i.type === 'group').items.length === 2, 'undone: the group has two again');
  const gs = await steps();
  await dragRow(grp.id, grp.id, 'mid');
  check((await steps()) === gs, 'a group dropped on itself changes nothing');
  await ed.click([9.5, 1]);
  await ed.click([2, 5.75]);
  check(same(await sel(), [grp.id]), 'a click on a grouped rectangle selects the group');
  // what a direct-select tool will do: select an object inside the folded group -> the list unfolds the group to show it
  await ed.select([a]);
  await ed.frames();
  list = await rows();
  check(list.find((r) => r.id === a)?.cls.includes('selected') && list.length === rowsBefore + 2, 'selecting an object inside a folded group unfolds the group in the list');
  await ed.select([grp.id]);
  await page.keyboard.press('Control+Shift+g');
  check((await ed.state()).layers[0].items.every((i) => i.type !== 'group'), 'Ctrl+Shift+G ungroups: no group row any more');
  check((await rows()).every((r) => r.kind !== 'group'), 'and the list agrees');
  await ed.click([9.5, 1]);

  // ═════════ the right-click menu ═════════
  await rowOf(L2).click({ button: 'right' });
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  let menu = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu .jdv-menu-item')].map((i) => ({ label: i.querySelector('.jdv-menu-label').textContent, disabled: i.classList.contains('disabled') })));
  check(same(menu.map((m) => m.label), ['Rename', 'Hide', 'Lock', 'Delete']) && menu.every((m) => !m.disabled), `a layer's menu: ${menu.map((m) => m.label)}`);
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Hide"))');
  st = await ed.state();
  check(!layerBy(st, 'Layer 2').visible && st.undo === 'Hide layer', 'Hide from the menu hides the layer (Hide layer)');
  await rowOf(L2).click({ button: 'right' });
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  menu = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu .jdv-menu-item')].map((i) => i.querySelector('.jdv-menu-label').textContent));
  check(menu[1] === 'Show', 'the menu now says Show');
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Show"))');
  await rowOf(L2).click({ button: 'right' });
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Rename"))');
  check(await page.locator('.jdv-lname-edit').isVisible(), 'Rename from the menu opens the name for typing');
  await page.keyboard.type('Returns');
  await page.keyboard.press('Enter');
  check(layerBy(await ed.state(), 'Returns') !== undefined, 'typed and kept');
  await rowOf(b).click({ button: 'right' });
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  menu = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu .jdv-menu-item')].map((i) => i.querySelector('.jdv-menu-label').textContent));
  check(same(menu, ['Rename', 'Hide', 'Lock', 'Delete']), `an object's menu: ${menu}`);
  const cnt = (await ed.state()).layers[0].items.length;
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Delete"))');
  st = await ed.state();
  check(st.layers[0].items.length === cnt - 1 && st.undo === 'Delete', 'Delete from the menu removes the object (Delete)');
  await page.keyboard.press('Control+z');

  // ═════════ Delete Layer ═════════
  await rowOf(L2).click();
  const x0 = await steps();
  await footBtn('Delete Layer').click();
  st = await ed.state();
  check(st.layers.length === 1 && st.undo === 'Delete layer' && (await steps()) === x0 + 1, 'Delete Layer removes the active layer: one undo step named Delete layer');
  check(await footBtn('Delete Layer').isDisabled() && (await rows())[0].cls.includes('active'), 'the last layer cannot be deleted (the button is off), and the one left is active');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.layers.length === 2 && st.layers[1].items.length === added.length, 'Ctrl+Z brings the layer back with its objects');
  await rowOf(L2).click({ button: 'right' });
  await page.waitForSelector('.jdv-menu');
  await ed.settleUi();
  await page.click('.jdv-menu .jdv-menu-item:has(.jdv-menu-label:text-is("Delete"))');
  check((await ed.state()).layers.length === 1, 'Delete in the layer menu does the same');
  await page.keyboard.press('Control+z');

  // ═════════ the colour chip ═════════
  const c0 = await steps();
  await rowOf(L1).locator('.jdv-chip').click();
  await page.waitForSelector('.jdv-picker');
  await page.locator('.jdv-picker-hex').fill('#336699');
  await page.locator('.jdv-picker-hex').press('Enter');
  st = await ed.state();
  check(layerBy(st, 'Layer 1').color === '#336699' && st.undo === 'Change layer color' && (await steps()) === c0 + 1, 'a colour typed in the chip\'s picker recolours the layer: one undo step named Change layer colour');
  check((await rowOf(L1).locator('.jdv-chip').getAttribute('data-color')) === '#336699', 'the chip shows it');
  await page.keyboard.press('Escape');
  check((await page.locator('.jdv-picker').count()) === 0, 'Escape closes the picker');
  await page.keyboard.press('Control+z');
  check(layerBy(await ed.state(), 'Layer 1').color !== '#336699', 'one Ctrl+Z gives the layer its colour back');

  // ═════════ folding a layer ═════════
  const full = (await rows()).length;
  await rowBtn(L1, 'Hide Contents').click();
  list = await rows();
  check(list.filter((r) => r.kind !== 'layer').every((r) => r.id === added[0]) && list.length < full, 'the arrow on a layer folds its objects away');
  await ed.click([2, 5.75]);
  check((await rows()).length === full && same(await sel(), [a]), 'picking one of them on the drawing opens the layer again, and shows it');
  await ed.click([9.5, 1]);

  // the whole thing on a screen shot
  await page.evaluate(() => { document.querySelector('.jdv-right-main').scrollTop = 0; });
  await ed.click([2, 5.75]);
  console.log('shots', await shotBoth(page, 'jdvector-editor-layers'));

  // ═════════ many objects: the list scrolls by itself, the rest of the panels stay ═════════
  const many = [];
  for (let i = 0; i < 60; i++) many.push({ x: 0.2 + (i % 20) * 0.5, y: 0.2 + Math.floor(i / 20) * 0.5, w: 0.3, h: 0.3, fill: '#888888' });
  await ed.addRects(many);
  const right = await page.evaluate(() => ({ list: document.querySelector('.jdv-layers').scrollHeight > document.querySelector('.jdv-layers').clientHeight, col: document.querySelector('.jdv-right').scrollHeight <= document.querySelector('.jdv-right').clientHeight + 1 }));
  check(right.list && right.col, 'with sixty more objects the list gets a scroll bar of its own, and the column around it does not grow');
  noErrors(errors);
} finally {
  await ed.close();
}
