// Pass 2, agent P2A: the right-click menu of the drawing (D157; CTX-01 .. CTX-07, ST-96) with the real mouse and keyboard: empty canvas, an unselected object (it is selected first), two selected objects, a locked
// one, a guide, selected points, the Pen in the middle of a path, a ruler. Picking a row runs it; Esc and an outside click close the menu
// and leave the drawing alone; the browser's own menu is not shown. The ids are in the check messages.
import { startEditor, check, noErrors, shot } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const ed = await startEditor({ width: 1500, height: 940 });
  const { page, errors } = ed;
  const steps = async () => (await ed.state()).steps;
  /** The menu on top: { left, top, items: [{ id, label, disabled, checked, sub }] } or null. */
  const popup = () => page.evaluate(() => {
    const m = [...document.querySelectorAll('.jdv-menu')].find((x) => !x.classList.contains('sub'));
    if (!m) return null;
    const r = m.getBoundingClientRect();
    return {
      left: r.left, top: r.top,
      items: [...m.querySelectorAll(':scope > .jdv-menu-item')].map((i) => ({
        id: i.dataset.id || null, label: i.querySelector('.jdv-menu-label').textContent, keys: i.querySelector('.jdv-menu-keys').textContent,
        disabled: i.classList.contains('disabled'), checked: i.getAttribute('aria-checked') === 'true', sub: i.classList.contains('has-sub'),
      })),
    };
  });
  const labels = async () => (await popup())?.items.map((i) => i.label) ?? null;
  const item = async (label) => (await popup())?.items.find((i) => i.label === label);
  const rightClick = async (pt) => {
    const [x, y] = await ed.point(pt);
    await page.mouse.move(x, y);
    await page.mouse.click(x, y, { button: 'right' });
    await ed.settleUi();
    return [x, y];
  };
  const pick = async (label) => {
    await page.click(`.jdv-menu:not(.sub) .jdv-menu-item:has(.jdv-menu-label:text-is("${label}"))`);
    await ed.settleUi();
  };
  const pickSub = async (sub, label) => {
    await page.hover(`.jdv-menu:not(.sub) .jdv-menu-item:has(.jdv-menu-label:text-is("${sub}"))`);
    await page.click(`.jdv-menu.sub .jdv-menu-item:has(.jdv-menu-label:text-is("${label}"))`);
    await ed.settleUi();
  };
  const subLabels = async (sub) => {
    await page.hover(`.jdv-menu:not(.sub) .jdv-menu-item:has(.jdv-menu-label:text-is("${sub}"))`);
    return page.evaluate(() => [...document.querySelectorAll('.jdv-menu.sub > .jdv-menu-item .jdv-menu-label')].map((l) => l.textContent));
  };
  const closed = async () => (await popup()) === null;
  const has = (list, ...names) => names.every((n) => list.some((l) => l === n || (n === 'Undo' && l.startsWith('Undo'))));
  // was the browser's own menu prevented? (a listener on the document sees the event after the drawing's own handler)
  await page.evaluate(() => {
    window.__cm = [];
    document.addEventListener('contextmenu', (e) => window.__cm.push(e.defaultPrevented));
  });

  try {
    await ed.settle();

    // ═════════ CTX-01: empty canvas, nothing selected ═════════
    const n0 = await steps();
    const [cx, cy] = await rightClick([8, 7]);
    let p = await popup();
    check(!!p && has(p.items.map((i) => i.label), 'Undo', 'Redo', 'Paste', 'Paste in Place', 'Select All', 'Zoom In', 'Zoom Out', 'Fit Artboard in Window', 'Actual Size', 'Rulers', 'Grid', 'Hide Guides'),
      `CTX-01: right-click on empty canvas opens a menu with Paste, Select All and the zoom entries: ${p?.items.map((i) => i.label).join(', ')}`);
    check(Math.abs(p.left - cx) < 6 && Math.abs(p.top - cy) < 6, `CTX-01: it opens at the pointer (${Math.round(p.left)}, ${Math.round(p.top)} for ${Math.round(cx)}, ${Math.round(cy)})`);
    check((await page.evaluate(() => window.__cm)).every((x) => x === true) && (await page.evaluate(() => window.__cm.length)) === 1, 'CTX-01: the browser\'s own menu is not shown (the event is cancelled)');
    check((await item('Undo')).disabled && (await item('Select All')).disabled && !(await item('Paste')).disabled, 'CTX-01: greyed like the menu bar: nothing to undo, nothing to select');
    check((await item('Rulers')).checked && (await item('Zoom In')).keys === 'Ctrl++', 'CTX-01: check marks and shortcut texts are the menu bar\'s');
    await page.keyboard.press('Escape');
    check(await closed(), 'CTX-01 / CTX-05: Esc closes it');
    check((await steps()) === n0, 'CTX-05: no change to the drawing');

    // ═════════ CTX-05: an outside click closes it ═════════
    await rightClick([8, 7]);
    check(!(await closed()), 'a menu is open');
    const [ox, oy] = await ed.point([2, 7]);
    await page.mouse.click(ox, oy);
    check(await closed() && (await steps()) === n0, 'CTX-05: a click elsewhere closes it, and nothing changed');
    // a key closes it and does nothing else (popupMenu)
    await rightClick([8, 7]);
    await page.keyboard.press('r');
    check((await closed()) && (await ed.state()).tool === 'select', 'a key pressed with the menu open closes it and is not taken as a tool letter');

    // ═════════ canvas rows run ═════════
    const [a, b, c] = await ed.addRects([{ x: 1, y: 1, w: 2, h: 1.5, fill: '#e2574a' }, { x: 4, y: 1, w: 2, h: 1.5, fill: '#4ae27a' }, { x: 7, y: 1, w: 2, h: 1.5, fill: '#4a90e2' }]);
    await ed.settle();
    await rightClick([9.5, 7]);
    await pick('Select All');
    check((await ed.state()).selection.length === 3, 'CTX-01: choosing Select All from the menu selects all three parts');
    await page.keyboard.press('Control+Shift+a');

    // ═════════ CTX-02 / ST-96: an unselected object is selected first ═════════
    check((await ed.state()).selection.length === 0, 'nothing is selected');
    await rightClick([2, 1.75]);
    check(JSON.stringify((await ed.state()).selection) === JSON.stringify([a]), 'CTX-02: right-click on an unselected rectangle selects it (and only it)');
    p = await popup();
    const names = p.items.map((i) => i.label);
    check(has(names, 'Undo', 'Cut', 'Copy', 'Paste', 'Delete', 'Group', 'Transform', 'Arrange', 'Select', 'Pathfinder', 'Lock', 'Hide', 'Make Guides'),
      `CTX-02 / ST-96: the menu has Group, Arrange, Transform, Lock, Hide, Delete, Cut, Copy, Paste: ${names.join(', ')}`);
    check(!names.includes('Ungroup') && !names.includes('Join'), 'CTX-02: no Ungroup (not a group) and no Join (no points selected)');
    check((await item('Cut')).keys === 'Ctrl+X' && !(await item('Cut')).disabled, 'ST-96: Cut has its key and can act');
    const tr = await subLabels('Transform');
    check(has(tr, 'Move…', 'Rotate…', 'Reflect…', 'Scale…'), `ST-96: Transform has Move, Rotate, Reflect, Scale: ${tr.join(', ')}`);
    const ar = await subLabels('Arrange');
    check(ar.join() === 'Bring to Front,Bring Forward,Send Backward,Send to Back', `ST-96: Arrange has the four stacking entries: ${ar.join(', ')}`);
    const sl = await subLabels('Select');
    check(!sl.includes('Select All') && !sl.includes('Deselect') && sl.length >= 1, `ST-96: Select holds the Select menu's other entries: ${sl.join(', ')}`);
    await pickSub('Arrange', 'Bring to Front');
    check((await ed.state()).layers[0].items.at(-1).id === a && (await ed.state()).undo === 'Bring to front', 'CTX-02: choosing Arrange > Bring to Front runs it (it was the lowest, now the top)');
    await rightClick([2, 1.75]);
    await pick('Lock');
    check((await ed.item(a)).locked === true && (await ed.state()).undo.length > 0, 'CTX-02: choosing Lock locks the rectangle');

    // ═════════ CTX-07: a locked object is not selected by right-click ═════════
    await ed.settle();
    await rightClick([2, 1.75]);
    check((await ed.state()).selection.length === 0, 'CTX-07: right-click on a locked object does not select it');
    p = await popup();
    check(has(p.items.map((i) => i.label), 'Select All', 'Paste') && !p.items.some((i) => i.label === 'Group'), 'CTX-07: and gives the empty-canvas menu');
    await page.keyboard.press('Escape');
    await ed.run('object.unlockAll', {});
    await ed.run('object.setProps', { id: c, hidden: true });
    await rightClick([8, 1.75]);
    check((await ed.state()).selection.length === 0, 'CTX-07: nor a hidden one');
    await page.keyboard.press('Escape');
    await ed.run('object.showAll', {});

    // ═════════ CTX-03: two selected, right-click one of them ═════════
    await ed.select([a, b]);
    await rightClick([5, 1.75]);
    check(JSON.stringify([...(await ed.state()).selection].sort()) === JSON.stringify([a, b].sort()), 'CTX-03: the selection stays both');
    p = await popup();
    check(has(p.items.map((i) => i.label), 'Group', 'Pathfinder') && !(await item('Group')).disabled, 'CTX-03: the menu has Group and Pathfinder');
    await pick('Group');
    check((await ed.state()).undo === 'Group' && (await ed.state()).layers[0].items.some((i) => i.type === 'group'), 'CTX-03: choosing Group groups the two');
    await rightClick([5, 1.75]);
    p = await popup();
    check(has(p.items.map((i) => i.label), 'Ungroup'), 'ST-96: on a group the menu offers Ungroup');
    const iso = p.items.find((i) => /^Isolate Selected/.test(i.label));
    if (iso) check(!iso.disabled, 'ST-96: ... and Isolate Selected Group, which can act on a group');
    await pick('Ungroup');
    check((await ed.state()).layers[0].items.every((i) => i.type !== 'group'), 'choosing Ungroup releases them');

    // ═════════ a guide under the pointer ═════════
    await ed.run('guide.add', { axis: 'v', at: 10 });
    await ed.run('guide.add', { axis: 'h', at: 6 });
    await ed.settle();
    await rightClick([10, 7.5]);
    p = await popup();
    check(p.items.map((i) => i.label).join() === 'Delete Guide,Lock Guides,Clear Guides,Hide Guides', `right-click on a guide: ${p.items.map((i) => i.label).join(', ')}`);
    check((await page.evaluate(() => window.jdvector.app.guidesUi.selected)) !== null, 'the guide under the pointer is selected');
    await pick('Delete Guide');
    check((await page.evaluate(() => window.jdvector.session.doc.guides.length)) === 1 && (await ed.state()).undo === 'Delete guide', 'choosing Delete Guide removes that guide ("Delete guide")');
    await rightClick([9.5, 6]);
    await pick('Lock Guides');
    check((await page.evaluate(() => window.jdvector.app.guidesUi.locked)) === true, 'choosing Lock Guides locks them');
    await rightClick([9.5, 6]);
    p = await popup();
    check((await item('Lock Guides')).checked && (await item('Delete Guide')).disabled, 'on a locked guide Lock Guides is checked and Delete Guide is greyed out');
    await pick('Lock Guides');
    await rightClick([9.5, 6]);
    await pick('Clear Guides');
    check((await page.evaluate(() => (window.jdvector.session.doc.guides || []).length)) === 0 && (await ed.state()).undo === 'Clear guides', 'choosing Clear Guides removes them all');

    // ═════════ selected points: Join, Average ═════════
    const [pid] = await ed.addItems([{ type: 'path', subpaths: [{ closed: false, start: [2, 4], segs: [{ k: 'L', p: [4, 6] }, { k: 'L', p: [6, 4] }] }], style: { fill: null, stroke: { color: '#222222', width: 0.05 } } }]);
    await page.evaluate((id) => window.jdvector.session.setSelection({ items: [id], anchors: { [id]: [[0, 0], [0, 2]] } }), pid);
    await rightClick([3, 5]);
    p = await popup();
    check(has(p.items.map((i) => i.label), 'Join', 'Average…', 'Join and Average'), `with two points selected the menu offers Join and Average: ${p.items.map((i) => i.label).join(', ')}`);
    check(JSON.stringify(Object.keys((await page.evaluate(() => window.jdvector.session.selection.anchors)))) === JSON.stringify([pid]), 'the selected points stay selected');
    await pick('Join and Average');
    check((await ed.state()).undo.toLowerCase() === 'join and average' && (await ed.item(pid))?.subpaths[0].closed === true, 'choosing Join and Average joins the two ends of the line into a corner');
    await ed.run('object.delete', { ids: [pid] });

    // ═════════ CTX-04: the Pen in the middle of a path ═════════
    await page.keyboard.press('p');
    for (const pt of [[2, 4], [4, 6], [6, 4]]) await ed.click(pt);
    const penSteps = await steps();
    const anchorsBefore = (await ed.state()).layers[0].items.at(-1).anchors;
    await rightClick([7, 6.5]);
    p = await popup();
    check(p.items.map((i) => i.label).join() === 'Done,Undo Last Point', `CTX-04: the Pen mid-path: ${p.items.map((i) => i.label).join(', ')} and nothing else`);
    await page.keyboard.press('Escape');
    check((await steps()) === penSteps && (await ed.state()).layers[0].items.at(-1).anchors === anchorsBefore, 'CTX-04: nothing else changes');
    await rightClick([7, 6.5]);
    await pick('Undo Last Point');
    check((await ed.state()).layers[0].items.at(-1).anchors === anchorsBefore - 1, 'CTX-04: choosing Undo Last Point takes the last point back');
    await rightClick([7, 6.5]);
    await pick('Done');
    check((await ed.tool()).hint !== '' && (await ed.state()).tool === 'pen', 'CTX-04: choosing Done ends the path (the Pen stays the tool)');
    await rightClick([7, 6.5]);
    check((await labels()).includes('Paste') || (await labels()).includes('Cut'), 'CTX-04: and the next right-click is the ordinary menu again');
    await page.keyboard.press('Escape');
    await page.keyboard.press('v');

    // ═════════ CTX-06: a ruler ═════════
    {
      const rb = await page.locator('canvas.jdv-ruler.h').boundingBox();
      await page.mouse.click(rb.x + 300, rb.y + rb.height / 2, { button: 'right' });
      await ed.settleUi();
      p = await popup();
      check(p.items.map((i) => i.label).join() === 'Fractions of an inch,Decimal inches,Millimeters,Points,Rulers', `CTX-06: right-click on a ruler: ${p.items.map((i) => i.label).join(', ')}`);
      check((await item('Fractions of an inch')).checked && !(await item('Millimeters')).checked, 'CTX-06: the unit now in use is checked');
      await pick('Millimeters');
      check((await ed.state()).prefs.units === 'mm', 'CTX-06: choosing Millimeters changes the units');
      await page.mouse.click(rb.x + 300, rb.y + rb.height / 2, { button: 'right' });
      await ed.settleUi();
      await pick('Fractions of an inch');
      check((await ed.state()).prefs.units === 'frac', 'and back');
    }

    await shot(page, 'p2a-contextmenu');
    noErrors(errors);
  } finally {
    await ed.close();
  }
}

await main();
