// Pass 2, agent P2A: guides and the ruler origin, with the real mouse and keyboard (ids RUL-04 .. RUL-08, RUL-10, SG-09; D156 colour, D150 snapping). Drag a guide out of each ruler, snap a rectangle and a moved
// part to it, move it, select it and delete it, drop it back on the ruler, lock it, hide it, clear it, make guides from a part, save and
// reopen, and move the ruler origin (drag from the corner square, double-click to reset). Set-up uses the command boundary; every
// gesture under test is a real mouse or key event. The ids are in the check messages.
import { startEditor, check, noErrors, shot, near } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PATH = 'C:\\Jobs\\guides.jdv';

async function main() {
  const ed = await startEditor({ width: 1500, height: 940, fakeHost: { files: {}, recent: [] } });
  const { page, errors } = ed;
  const guides = () => page.evaluate(() => JSON.parse(JSON.stringify(window.jdvector.session.doc.guides || [])));
  const ui = () => page.evaluate(() => {
    const u = window.jdvector.app.guidesUi || {};
    return { visible: u.visible !== false, locked: !!u.locked, selected: u.selected || null, drag: u.drag ? { kind: u.drag.kind, axis: u.drag.axis, at: u.drag.at, onRuler: u.drag.onRuler } : null };
  });
  const box = (sel) => page.locator(sel).boundingBox();
  const cursor = () => page.evaluate(() => document.querySelector('.jdv-view').style.cursor);
  const isGreen = ([r, g, b]) => g > r + 40 && g > b + 25;
  const steps = async () => (await ed.state()).steps;

  /** Presses on a ruler and moves to a document point (Shift held for the whole drag when asked). `hold` leaves the button down. */
  async function dragFromRuler(axis, doc, { shift = false, hold = false } = {}) {
    const [tx, ty] = await ed.point(doc);
    const rb = await box(`canvas.jdv-ruler.${axis}`);
    const sx = axis === 'h' ? tx : rb.x + rb.width / 2;
    const sy = axis === 'h' ? rb.y + rb.height / 2 : ty;
    await page.mouse.move(sx, sy);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(sx + ((tx - sx) * i) / 8, sy + ((ty - sy) * i) / 8);
    await ed.frames();
    if (hold) return;
    await page.mouse.up();
    if (shift) await page.keyboard.up('Shift');
    await ed.frames();
  }

  try {
    await ed.settle();
    const ab = (await ed.state()).artboard;
    check(ab.w === 11 && ab.h === 8.5, 'the start: an 11 x 8.5 sheet');

    // ═════════ RUL-04: a drag from the top ruler makes a horizontal guide ═════════
    let n0 = await steps();
    await dragFromRuler('h', [5, 4.5], { hold: true });
    let u = await ui();
    check(u.drag?.kind === 'new' && u.drag.axis === 'h' && Math.abs(u.drag.at - 4.5) < 0.03 && !u.drag.onRuler, `RUL-04: while the button is down the guide is being made at about 4 1/2": ${u.drag?.at}`);
    check((await guides()).length === 0 && (await steps()) === n0, 'RUL-04: ... and nothing is in the drawing yet (the drag is a preview)');
    check(isGreen(await ed.pixel([9.5, u.drag.at])), 'D156: the guide being dragged is drawn in the theme green across the drawing');
    const rulerCursor = await page.evaluate(() => document.querySelector('canvas.jdv-ruler.h').style.cursor);
    check(rulerCursor === 'ns-resize', `the pointer is the up-down arrow while a horizontal guide is dragged (${rulerCursor})`);
    await shot(page, 'p2a-guide-drag');
    await page.mouse.up();
    await ed.frames();
    let gs = await guides();
    check(gs.length === 1 && gs[0].axis === 'h' && Math.abs(gs[0].at - 4.5) < 0.03 && /^gd\d+$/.test(gs[0].id), `RUL-04: on release the horizontal guide stays at ${gs[0]?.at}`);
    check((await steps()) === n0 + 1 && (await ed.state()).undo === 'Add guide', 'RUL-04: one undo step, "Add guide"');
    check(isGreen(await ed.pixel([9.5, gs[0].at])), 'RUL-04 / D156: it is drawn in green');
    const hA = gs[0].id;

    // ═════════ RUL-04: from the left ruler, a vertical guide ═════════
    await dragFromRuler('v', [6.5, 3]);
    gs = await guides();
    check(gs.length === 2 && gs[1].axis === 'v' && Math.abs(gs[1].at - 6.5) < 0.03, `RUL-04: a drag from the left ruler makes a vertical guide at ${gs[1]?.at}`);
    check(isGreen(await ed.pixel([gs[1].at, 7.8])), 'the vertical guide is green too');
    const vB = gs[1].id;

    // ═════════ RUL-05: Shift snaps the guide to the ruler ticks ═════════
    await dragFromRuler('h', [9.5, 2.03], { shift: true });
    gs = await guides();
    const c = gs.find((g) => g.id !== hA && g.axis === 'h');
    check(!!c && Math.abs(c.at - 2.03) < 0.1 && Math.abs(c.at * 16 - Math.round(c.at * 16)) < 1e-6, `RUL-05: with Shift the guide lands on a ruler tick (${c?.at} is a multiple of 1/16")`);
    const hC = c.id;

    // ═════════ Esc drops the drag; a guide let go over the ruler is not made ═════════
    n0 = await steps();
    await dragFromRuler('v', [3, 6], { hold: true });
    check((await ui()).drag?.kind === 'new', 'a guide is being dragged');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await ed.frames();
    check((await guides()).length === 3 && (await steps()) === n0 && (await ui()).drag === null, 'Esc drops the guide being made: nothing added');
    {
      const rb = await box('canvas.jdv-ruler.v');
      await page.mouse.move(rb.x + 9, rb.y + 200);
      await page.mouse.down();
      await page.mouse.move(rb.x + 9, rb.y + 260, { steps: 4 });
      await page.mouse.up();
      await ed.frames();
      check((await guides()).length === 3 && (await steps()) === n0, 'RUL-04: a guide let go while still on the ruler is not made');
    }

    // ═════════ RUL-06: the Selection tool moves a guide ═════════
    await page.keyboard.press('v');
    const startAt = (await guides()).find((g) => g.id === hA).at;
    const [gx, gy] = await ed.point([9.5, startAt]);
    await page.mouse.move(gx, gy);
    await ed.frames();
    check((await cursor()) === 'ns-resize', `RUL-06: over a guide the Selection tool's pointer is the arrow that says it can be moved (${await cursor()})`);
    n0 = await steps();
    await page.mouse.down();
    await page.mouse.move(gx, gy - 10, { steps: 4 });
    check((await ui()).drag?.kind === 'move', 'RUL-06: a press on a guide picks it up');
    await page.mouse.move(gx, gy - 80, { steps: 8 });
    await page.mouse.up();
    await ed.frames();
    const moved = (await guides()).find((g) => g.id === hA);
    const pxIn = await page.evaluate(() => window.jdvector.app.view.s);
    const wantAt = startAt + 80 / pxIn;
    check(moved && Math.abs(moved.at - startAt) > 0.5 && Math.abs(moved.at - wantAt) < 0.02, `RUL-06: dragging a guide 80 px up moves it that far (${startAt} -> ${moved?.at}, wanted ${wantAt})`);
    check((await steps()) === n0 + 1 && (await ed.state()).undo === 'Move guide', 'RUL-06: one undo step, "Move guide"');
    check((await ui()).selected === hA, 'RUL-06: the guide is selected after the move');
    await page.keyboard.press('Control+z');
    check(Math.abs((await guides()).find((g) => g.id === hA).at - startAt) < 1e-9, 'Undo puts it back');
    await page.keyboard.press('Control+Shift+z');
    check(Math.abs((await guides()).find((g) => g.id === hA).at - moved.at) < 1e-9, 'Redo moves it again');
    const hAat = (await guides()).find((g) => g.id === hA).at;

    // ═════════ SG-09: a rectangle drawn near guides lands on them ═════════
    await page.keyboard.press('m');
    const vBat = (await guides()).find((g) => g.id === vB).at;
    {
      const [x0, y0] = await ed.point([1, 1]);
      const [ex, ey] = await ed.point([vBat, hAat]);
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move((x0 + ex) / 2, (y0 + ey) / 2, { steps: 4 });
      await page.mouse.move(ex + 2, ey - 2, { steps: 4 });
      await page.mouse.up();
    }
    await ed.frames();
    const st1 = await ed.state();
    const r1 = st1.layers[0].items.at(-1);
    check(r1 && near(r1.bounds[2], vBat, 1e-9) && near(r1.bounds[3], hAat, 1e-9), `SG-09: the rectangle's corner, 2 px off both guides, landed on them exactly: [${r1?.bounds}] vs ${vBat}, ${hAat}`);
    check(st1.undo === 'Rectangle' || /ectangle/i.test(st1.undo), `... as one undo step (${st1.undo})`);

    // ═════════ SG-09: a part moved with the Selection tool snaps its edge to a guide ═════════
    await ed.run('guide.add', { axis: 'v', at: 9 });
    await page.keyboard.press('v');
    {
      const b = r1.bounds;
      const [cx, cy] = await ed.point([(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]);
      const dx = (9 - b[2]) * (await page.evaluate(() => window.jdvector.app.view.s)) + 2;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx + dx / 2, cy, { steps: 4 });
      await page.mouse.move(cx + dx, cy, { steps: 4 });
      await page.mouse.up();
    }
    await ed.frames();
    const mv = (await ed.state()).layers[0].items.at(-1);
    check(mv && near(mv.bounds[2], 9, 1e-9), `SG-09: a part dragged until its right edge is 2 px from a guide has its edge ON the guide: ${mv?.bounds[2]}`);
    await page.keyboard.press('Control+z');

    // ═════════ RUL-06: select a guide, Delete removes only the guide ═════════
    {
      const [x, y] = await ed.point([9.9, (await guides()).find((g) => g.id === hC).at]);
      await page.mouse.click(x, y);
      await ed.frames();
      check((await ui()).selected === hC && (await ed.state()).selection.length === 0, 'RUL-06: a click on a guide selects it (and nothing else stays selected)');
      const partsBefore = (await ed.state()).layers[0].items.length;
      n0 = await steps();
      await page.keyboard.press('Delete');
      await ed.frames();
      check(!(await guides()).some((g) => g.id === hC) && (await ed.state()).layers[0].items.length === partsBefore, 'RUL-06: Delete removes the selected guide and leaves the parts alone');
      check((await steps()) === n0 + 1 && (await ed.state()).undo === 'Delete guide', 'RUL-06: one undo step, "Delete guide"');
      await page.keyboard.press('Control+z');
      check((await guides()).some((g) => g.id === hC), 'Undo brings it back');
    }

    // ═════════ RUL-06: dragged back onto the ruler it is removed ═════════
    {
      const at = (await guides()).find((g) => g.id === hC).at;
      const [x, y] = await ed.point([9.9, at]);
      const rb = await box('canvas.jdv-ruler.h');
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 30, { steps: 4 });
      await page.mouse.move(x, rb.y + rb.height / 2, { steps: 8 });
      await ed.frames();
      check((await ui()).drag?.onRuler === true, 'while it is over the ruler the guide is not drawn (it is about to go)');
      await page.mouse.up();
      await ed.frames();
      check(!(await guides()).some((g) => g.id === hC) && (await ed.state()).undo === 'Delete guide', 'RUL-06: let go on the ruler, the guide is removed ("Delete guide")');
      await page.keyboard.press('Control+z');
      check((await guides()).some((g) => g.id === hC), 'Undo brings it back');
    }

    // ═════════ RUL-07: Lock Guides ═════════
    await page.keyboard.press('Control+Alt+Semicolon');
    check((await ui()).locked === true, 'RUL-07: Ctrl+Alt+; locks the guides');
    {
      const before = JSON.stringify(await guides());
      const [x, y] = await ed.point([9.9, hAat]);
      n0 = await steps();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + 60, { steps: 6 });
      await page.mouse.up();
      await ed.frames();
      check(JSON.stringify(await guides()) === before && (await steps()) === n0, 'RUL-07: a locked guide cannot be moved');
      await page.mouse.click(x, y);
      check((await ui()).selected === null, 'RUL-07: ... or selected');
      check((await cursor()) !== 'ns-resize', 'RUL-07: ... and the pointer does not offer to move it');
      check(isGreen(await ed.pixel([9.9, hAat])), 'D156: a locked guide is drawn in the same green');
    }
    await page.keyboard.press('Control+Alt+Semicolon');
    check((await ui()).locked === false, 'Ctrl+Alt+; unlocks them');

    // ═════════ RUL-07: Hide Guides ═════════
    n0 = await steps();
    await page.keyboard.press('Control+Semicolon');
    await ed.frames();
    check((await ui()).visible === false && !isGreen(await ed.pixel([9.9, hAat])), 'RUL-07: Ctrl+; hides the guides (nothing green is drawn where one was)');
    check((await guides()).length === 4 && (await steps()) === n0, 'RUL-07: hiding is a view setting: the guides are still in the drawing and it is no undo step');
    await page.keyboard.press('Control+Semicolon');
    await ed.frames();
    check((await ui()).visible === true && isGreen(await ed.pixel([9.9, hAat])), 'RUL-07: Ctrl+; shows them again');
    // the choice is kept with the program's settings
    await page.keyboard.press('Control+Semicolon');
    await sleep(300);
    const diskPrefs = await ed.host.prefs();
    check(diskPrefs.jdvector?.memo?.guides?.visible === false, 'RUL-07: the Hide choice is written with the settings');
    await page.keyboard.press('Control+Semicolon');

    // ═════════ RUL-07: Clear Guides, one undo step ═════════
    n0 = await steps();
    await ed.menu('View', 'view.guidesClear', 'Guides');
    check((await guides()).length === 0 && (await steps()) === n0 + 1 && (await ed.state()).undo === 'Clear guides', 'RUL-07: View > Guides > Clear Guides removes every guide in one step ("Clear guides")');
    await page.keyboard.press('Control+z');
    check((await guides()).length === 4, 'RUL-07: one Undo brings all four back');

    // ═════════ Make Guides (Ctrl+5) ═════════
    await ed.run('guide.clear', {});
    const [pid] = await ed.addRects([{ x: 2, y: 5.5, w: 3, h: 2, fill: '#4a90e2' }]);
    await ed.select([pid]);
    await page.keyboard.press('Control+5');
    gs = await guides();
    check(gs.length === 4 && (await ed.state()).undo === 'Make guides' && !(await ed.item(pid)), 'Make Guides (Ctrl+5): the selected part became four guides and is gone');
    check(gs.filter((g) => g.axis === 'v').map((g) => g.at).sort().join() === '2,5' && gs.filter((g) => g.axis === 'h').map((g) => g.at).sort().join() === '5.5,7.5', 'Make Guides: at its left, right, bottom and top edges');
    await ed.run('guide.add', { axis: 'v', at: 3.0625 });

    // ═════════ RUL-10: saved with the drawing, back exactly ═════════
    const saved = JSON.stringify(await guides());
    await ed.host.next({ save: [PATH] });
    await page.keyboard.press('Control+s');
    const t0 = Date.now();
    let text = null;
    while (Date.now() - t0 < 6000) {
      text = await ed.host.file(PATH);
      if (text) break;
      await sleep(50);
    }
    check(!!text && JSON.parse(text.toString()).doc.guides.length === 5, 'RUL-10: the file has the five guides in it');
    await ed.reload();
    check((await guides()).length === 0, 'the program was started again with an empty drawing');
    await page.evaluate((p) => window.jdvector.openPath(p), PATH);
    await sleep(300);
    check(JSON.stringify(await guides()) === saved, 'RUL-10: reopened, the guides are back, positions exact');
    check(isGreen(await ed.pixel([3.0625, 8.2])), 'RUL-10: and drawn');
    check((await ed.state()).dirty === false, 'RUL-10: opening them is no change to the drawing');
    check((await ed.state()).artboard.w === 11, 'the file is the drawing that was saved');

    // ═════════ RUL-08: the ruler origin ═════════
    await ed.run('guide.clear', {});
    await ed.run('guide.clear', {}).catch(() => {});
    await page.evaluate(() => window.jdvector.app.setPrefs({ units: 'dec' }));
    const [rid] = await ed.addRects([{ x: 4, y: 3, w: 2, h: 1.5, fill: '#e2574a' }]);
    await ed.select([rid]);
    await sleep(150);
    const xBefore = parseFloat(await ed.propText('X'));
    check(near(xBefore, 5, 0.002), `before: the X field of the selected part reads 5 (${xBefore})`);
    n0 = await steps();
    {
      const cb = await box('.jdv-ruler-corner');
      const [tx, ty] = await ed.point([3.37, 2.21]);
      await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
      await page.mouse.down();
      await page.mouse.move(tx, ty, { steps: 8 });
      await ed.frames();
      check((await ui()).drag?.kind === 'origin' && (await steps()) === n0, 'RUL-08: dragging from the corner square previews the new zero point (nothing changed yet)');
      let accent = false;
      for (let x = 3.3; x <= 3.45; x += 0.005) {
        const px = await ed.pixel([x, 6]);
        if (px[2] > px[0] + 30 && px[2] > px[1]) accent = true;
      }
      check(accent, 'RUL-08: a line in the accent colour follows the pointer');
      await page.mouse.up();
      await ed.frames();
    }
    const org = await page.evaluate(() => window.jdvector.session.doc.origin);
    check(org && Math.abs(org[0] - 3.37) < 0.02 && Math.abs(org[1] - 2.21) < 0.02, `RUL-08: let go on the drawing, the point is the new zero: ${org}`);
    check((await ed.state()).undo === 'Set ruler origin' && (await steps()) === n0 + 1, 'RUL-08: one undo step, "Set ruler origin"');
    await sleep(150);
    check(near(parseFloat(await ed.propText('X')), 5 - org[0], 0.002), `RUL-08: the X field counts from it now: ${await ed.propText('X')} (was 5)`);
    {
      const [x, y] = await ed.point(org);
      await page.mouse.move(x, y);
      await sleep(100);
      const t = await ed.statusText();
      const nums = (txt) => [/X:\s*(-?[\d.]+)/.exec(txt)?.[1], /Y:\s*(-?[\d.]+)/.exec(txt)?.[1]].map(Number);
      check(nums(t.coords).every((v) => Math.abs(v) < 0.02), `RUL-08: the status bar reads 0, 0 with the pointer on the new zero: "${t.coords}"`);
      await page.evaluate(() => window.jdvector.app.setPrefs({ coords: 'down' }));
      await page.mouse.move(x + 1, y + 1);
      await page.mouse.move(x, y);
      await sleep(100);
      check(nums((await ed.statusText()).coords).every((v) => Math.abs(v) < 0.02), 'RUL-08: counting down from the top-left style, the same point is still 0, 0');
      await page.evaluate(() => window.jdvector.app.setPrefs({ coords: 'cad' }));
    }
    check(near((await ed.state()).artboard.x, 0) && near((await ed.state()).artboard.y, 0), 'RUL-08: the artboard itself did not move');
    // a drag that ends on a ruler changes nothing
    {
      const cb = await box('.jdv-ruler-corner');
      const rb = await box('canvas.jdv-ruler.h');
      n0 = await steps();
      await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
      await page.mouse.down();
      await page.mouse.move(rb.x + 200, rb.y + 8, { steps: 6 });
      await page.mouse.up();
      check((await steps()) === n0, 'a drag from the corner that ends on a ruler changes nothing');
    }
    // double-click on the corner puts it back
    await page.locator('.jdv-ruler-corner').dblclick();
    await ed.frames();
    check((await page.evaluate(() => window.jdvector.session.doc.origin)) === undefined && (await ed.state()).undo === 'Reset ruler origin', 'RUL-08: a double-click on the corner puts the zero back at the artboard corner ("Reset ruler origin")');
    await sleep(150);
    check(near(parseFloat(await ed.propText('X')), 5, 0.002), 'RUL-08: and the X field reads 5 again');
    await page.keyboard.press('Control+z');
    check(!!(await page.evaluate(() => window.jdvector.session.doc.origin)), 'Undo brings the origin back');

    // the origin is saved too
    await ed.host.next({ save: [PATH] });
    await page.keyboard.press('Control+s');
    await sleep(400);
    const t2 = JSON.parse((await ed.host.file(PATH)).toString());
    check(Array.isArray(t2.doc.origin) && Math.abs(t2.doc.origin[0] - 3.37) < 0.02, 'RUL-08 / RUL-10: the origin is in the file');

    noErrors(errors);
  } finally {
    await ed.close();
  }
}

await main();
