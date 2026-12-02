// Pass 2, the fixes after the independent tester (P2G), with the real mouse and keyboard. Bug files e2e/qa/bug_21 .. bug_27 are the tester's
// own repro scripts (they are in run_all.sh); this flow proves the same and the ODDs of its findings, with ids in the messages:
//   BUG-21 INFO on screen with a part selected (1500 x 940 and 1280 x 720, and while the column is scrolled)
//   BUG-22 Group Selection: quick clicks widen, no isolation        BUG-23 the menu bar's keys (Left / Right, Alt+letter, F10)
//   BUG-24 double-click on a transform tool's button                BUG-25 INFO: D and Angle while moving
//   BUG-26 Shear: the drag follows its axis, Shift constrains       BUG-27 the right-click row says Make Compound Path
//   ODD-ctx no browser menu in the window except in a text field    ODD-sb Shape Builder drag over empty paper
//   ODD-guide a guide with the ruler origin moved                   ODD-ta Transform Again after New    ODD-iso status while isolated
import { startEditor, check, noErrors, shotBoth, rect, near, pickInStrip } from './helpers/editor.mjs';

async function main() {
  const ed = await startEditor({ width: 1500, height: 940, fakeHost: {} });
  const { page, errors } = ed;
  const sel = async () => (await ed.state()).selection;
  const isoBar = async () => (await page.locator('.jdv-isolation').count()) > 0;
  const openMenus = () => page.evaluate(() => [...document.querySelectorAll('.jdv-menubtn.open')].map((b) => b.textContent));
  const activeMenus = () => page.evaluate(() => [...document.querySelectorAll('.jdv-menubtn.active')].map((b) => b.textContent));
  const hotRow = () => page.evaluate(() => document.querySelector('.jdv-menu:not(.sub) .jdv-menu-item.hot .jdv-menu-label')?.textContent ?? null);
  const settle = () => ed.settleUi();
  const press = async (k) => { await page.keyboard.press(k); await settle(); };
  const closeAll = async () => { for (let i = 0; i < 4 && ((await page.locator('.jdv-menu').count()) || (await activeMenus()).length); i++) await press('Escape'); };
  const infoRows = () => page.locator('.jdv-info .jdv-prow').evaluateAll((rs) => Object.fromEntries(rs.map((r) => [r.querySelector('.jdv-plabel')?.textContent ?? '', (r.querySelector('.jdv-pval')?.style.visibility === 'hidden' ? '' : r.querySelector('.jdv-pval')?.textContent) ?? '']).filter((x) => x[1])));
  const tryBlock = async (fn) => { try { await fn(); } catch (e) { check(false, `script error: ${e.message}`); } };

  try {
    await ed.settle();

    // ═════════ BUG-21: INFO is on screen ═════════
    const [a] = await ed.addItems([rect(3, 3, 3, 2)]);
    await ed.settle(); await ed.select([a]); await ed.frames();
    const infoBox = () => page.evaluate(() => {
      const el = document.querySelector('.jdv-info');
      const frame = document.querySelector('.jdv-fpanel[data-panel="info"]');
      const q = frame.getBoundingClientRect();
      const lay = document.querySelector('.jdv-fpanel[data-panel="layers"]').getBoundingClientRect();
      // every row can be hit at its middle: nothing covers it and no scrolling part has it out of view
      const rows = [...el.querySelectorAll('.jdv-prow')].map((r) => { const b = r.getBoundingClientRect(); const at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2); return !!at && r.contains(at) && b.bottom <= innerHeight; });
      return { top: q.top, bottom: q.bottom, vh: innerHeight, allRows: rows.every(Boolean), n: rows.length, parent: frame.parentElement.className, layersH: lay.height, layersTop: lay.top, infoBottom: q.bottom };
    });
    let ib = await infoBox();
    check(ib.allRows && ib.n === 4, `BUG-21: at 1500 x 940 all four INFO rows are on screen with a part selected (panel y ${Math.round(ib.top)}-${Math.round(ib.bottom)} of ${ib.vh})`);
    check(/jdv-right-dock/.test(ib.parent) && Math.abs(ib.infoBottom - ib.layersTop) <= 1, 'BUG-21: INFO is docked right above Layers, outside the part of the column that scrolls');
    check((await infoRows()).X === '4 1/2"' && (await infoRows()).W === '3"', `BUG-21: and it reads the selection (${JSON.stringify(await infoRows())})`);
    const before = ib.top;
    await page.evaluate(() => { const m = document.querySelector('.jdv-right-main'); m.scrollTop = m.scrollHeight; });
    await ed.frames();
    ib = await infoBox();
    check(ib.allRows && Math.abs(ib.top - before) <= 1, `BUG-21: scrolling the upper panels to their end does not move INFO (y ${Math.round(before)} -> ${Math.round(ib.top)})`);
    check(ib.layersH >= 120, `BUG-21: Layers keeps its 120 px beside INFO (${Math.round(ib.layersH)} px)`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await ed.frames(); await ed.frames();
    ib = await infoBox();
    check(ib.allRows && ib.bottom <= ib.vh && ib.layersH >= 118, `BUG-21: at 1280 x 720 INFO is on screen too (panel y ${Math.round(ib.top)}-${Math.round(ib.bottom)} of ${ib.vh}) and Layers has ${Math.round(ib.layersH)} px`);
    await shotBoth(page, 'p2g-info-1280x720');
    await page.setViewportSize({ width: 1500, height: 940 });
    await ed.frames(); await ed.frames();
    await page.evaluate(() => { document.querySelector('.jdv-right-main').scrollTop = 0; });
    // the splitter still works with INFO in the dock: drag it up, Layers and INFO grow together, INFO keeps its height
    const split = await page.locator('.jdv-hsplit').boundingBox();
    const h0 = (await infoBox()).bottom - (await infoBox()).top;
    await page.mouse.move(split.x + split.width / 2, split.y + 2);
    await page.mouse.down();
    await page.mouse.move(split.x + split.width / 2, split.y - 120, { steps: 6 });
    await page.mouse.up();
    await ed.frames();
    ib = await infoBox();
    check(ib.allRows && near(ib.bottom - ib.top, h0, 1) && ib.layersH > 200, `BUG-21: the splitter still moves the docked part (Layers ${Math.round(ib.layersH)} px, INFO ${Math.round(ib.bottom - ib.top)} px as before)`);
    await page.locator('.jdv-hsplit').dblclick();
    await ed.frames();

    // ═════════ BUG-25: INFO shows D and Angle while moving ═════════
    await tryBlock(async () => {
      await page.keyboard.press('v');
      await ed.drag([4.5, 4], [6.5, 3], { steps: 10, hold: true });
      await ed.frames();
      const rows = await infoRows();
      await page.mouse.up();
      await ed.frames();
      check(rows.dX === '2"' && rows.dY === '-1"' && /^2\.236/.test(rows.D || '') && /^-26\.57/.test(rows.Angle || ''), `BUG-25: while moving by (2, -1) INFO reads dX, dY, D and Angle ${JSON.stringify(rows)}`);
      await page.keyboard.press('Control+z');
      await ed.frames();
    });

    // ═════════ BUG-24: double-click on a transform tool's button ═════════
    await tryBlock(async () => {
      await ed.select([a]);
      await ed.frames();
      for (const [id, title] of [['rotate', 'ROTATE'], ['reflect', 'REFLECT'], ['scale', 'SCALE'], ['shear', 'SHEAR']]) {
        await pickInStrip(page, id); // Reflect and Shear live in the flyouts of Rotate and Scale: pick the tool, then double-click its button
        await page.locator(`.jdv-strip .jdv-tool[data-tools~="${id}"]`).first().dblclick();
        await ed.waitDialog(title);
        const d = await ed.dialog();
        check(d.title === title && /Reference point/.test(d.text) && !/About the point you clicked/.test(d.text), `BUG-24: double-click on the ${id} button opens ${title} about the reference point of the selection`);
        if (id === 'rotate') {
          const angle = ed.dialogInput('Angle');
          await angle.fill('90');
          await ed.pressButton('OK');
        } else await ed.pressButton('Cancel');
        await ed.waitNoDialog();
        await page.keyboard.press('v');
        await ed.frames();
      }
      const b = await ed.bounds(a);
      check(near(b[0], 3.5, 1e-6) && near(b[1], 2.5, 1e-6) && near(b[2], 5.5, 1e-6) && near(b[3], 5.5, 1e-6), `BUG-24: the 90 degree turn from the dialog went about the middle of the part ([${b.map((v) => Math.round(v * 1e4) / 1e4)}])`);
      await page.keyboard.press('Control+z');
      await ed.frames();
      await ed.select([]);
      await pickInStrip(page, 'rotate');
      await page.locator('.jdv-strip .jdv-tool[data-tools~="rotate"]').first().dblclick();
      await ed.frames();
      check((await ed.dialogCount()) === 0 && (await ed.toasts()).some((t) => /Select what to rotate first/.test(t.text)), 'BUG-24: with nothing selected the double-click says "Select what to rotate first" and opens nothing');
      await page.keyboard.press('v');
      await ed.select([a]);
    });

    // ═════════ BUG-26: Shear ═════════
    await tryBlock(async () => {
      await ed.run('object.delete', { ids: [a] });
      const [s] = await ed.addItems([rect(6, 6, 3, 2)]);
      await ed.settle(); await ed.select([s]); await ed.frames();
      await pickInStrip(page, 'shear'); await ed.frames();
      const corners = async () => { const p = (await ed.paths())[0].subpaths[0]; return [p.start, ...p.segs.map((q) => q.p)].slice(0, 4); };
      const ys = (c) => c.map((q) => q[1].toFixed(3)).join(',');
      const xs = (c) => c.map((q) => q[0].toFixed(3)).join(',');
      await ed.click([6, 6]);
      await ed.drag([7.5, 8], [8.5, 8], { steps: 8 });
      let c = await corners();
      check(c.filter((q) => Math.abs(q[1] - 6) < 1e-3).length === 2 && c.filter((q) => Math.abs(q[1] - 8) < 1e-3).length === 2 && Math.max(...c.map((q) => q[0])) > 9.5, `BUG-26: a plain horizontal drag is a horizontal shear: heights 6 and 8 stay (y ${ys(c)})`);
      check((await ed.state()).undo === 'Shear', 'BUG-26: one step, "Shear"');
      await page.keyboard.press('Control+z'); await ed.frames();
      // a hand that is a few degrees off: still horizontal
      await ed.click([6, 6]);
      await ed.drag([7.5, 8], [8.5, 8.08], { steps: 8 });
      c = await corners();
      check(c.filter((q) => Math.abs(q[1] - 6) < 1e-3).length === 2 && c.filter((q) => Math.abs(q[1] - 8) < 1e-3).length === 2, `BUG-26: a drag 4.5 degrees off horizontal still shears horizontally (y ${ys(c)})`);
      await page.keyboard.press('Control+z'); await ed.frames();
      // vertical
      await ed.click([6, 6]);
      await ed.drag([9, 7], [9, 8], { steps: 8 });
      c = await corners();
      check(c.filter((q) => Math.abs(q[0] - 6) < 1e-3).length === 2 && c.filter((q) => Math.abs(q[0] - 9) < 1e-3).length === 2, `BUG-26: an up-and-down drag is a vertical shear: widths stay (x ${xs(c)})`);
      await page.keyboard.press('Control+z'); await ed.frames();
      // Shift: a slanted drag still gets the horizontal axis
      await ed.click([6, 6]);
      await ed.drag([7.5, 8], [8.5, 8.7], { steps: 8, shift: true });
      c = await corners();
      check(c.filter((q) => Math.abs(q[1] - 6) < 1e-3).length === 2 && c.filter((q) => Math.abs(q[1] - 8) < 1e-3).length === 2, `BUG-26: Shift keeps the height with a slanted drag (y ${ys(c)})`);
      await page.keyboard.press('Control+z'); await ed.frames();
      await page.keyboard.press('v');
      await ed.run('object.delete', { ids: [s] });
    });

    // ═════════ BUG-22: Group Selection, quick clicks ═════════
    await tryBlock(async () => {
      const [p, q, r] = await ed.addItems([rect(3, 4, 2, 2, '#e2574a'), rect(6, 4, 2, 2, '#4a90e2'), rect(10, 4, 2, 2, '#58b368')]);
      await ed.settle(); await ed.select([p, q]); await page.keyboard.press('Control+g'); await ed.frames();
      const inner = (await sel())[0];
      await ed.select([inner, r]); await page.keyboard.press('Control+g'); await ed.frames();
      const outer = (await sel())[0];
      await page.keyboard.press('Control+Shift+a'); await ed.frames();
      await pickInStrip(page, 'group-select'); await ed.frames();
      const got = [];
      for (let i = 0; i < 4; i++) { if (i) await new Promise((t) => setTimeout(t, 120)); await ed.click([4, 5]); got.push((await sel()).join()); }
      check(got[0] === p && got[1] === inner && got[2] === outer && got[3] === outer && !(await isoBar()), `BUG-22: four quick clicks (120 ms) give the part, its group, the outer group, and stay there; no isolation (${got.join(' ')})`);
      // the Selection tool's double-click still isolates, the status says so (ODD-iso)
      await page.keyboard.press('v'); await ed.frames();
      await page.keyboard.press('Control+Shift+a'); await ed.frames();
      await page.mouse.dblclick(...(await ed.point([4, 5])));
      await ed.frames();
      const st = await ed.statusText();
      check((await isoBar()) && /Isolation/.test(JSON.stringify(st)) && /Esc/.test(JSON.stringify(st)), `ODD-iso: while a group is isolated the status bar says "Isolation" and how to leave (${JSON.stringify(st).slice(0, 160)})`);
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await ed.frames();
      const st2 = await ed.statusText();
      check(!(await isoBar()) && !/Isolation/.test(JSON.stringify(st2)), 'ODD-iso: and the words are gone when it is left');
      await ed.run('object.delete', { ids: [outer] });
    });

    // ═════════ BUG-27: the right-click menu ═════════
    await tryBlock(async () => {
      const ids = await ed.addItems([rect(3, 4, 2, 2), rect(7, 4, 2, 2, '#4a90e2')]);
      await ed.settle(); await page.keyboard.press('v'); await ed.select(ids); await ed.frames();
      const labels = async () => page.evaluate(() => [...document.querySelectorAll('.jdv-menu:not(.sub) > .jdv-menu-item .jdv-menu-label')].map((l) => l.textContent));
      const [x, y] = await ed.point([4, 5]);
      await page.mouse.click(x, y, { button: 'right' }); await settle();
      let l = await labels();
      await page.keyboard.press('Escape');
      check(l.includes('Make Compound Path') && !l.includes('Make') && !l.includes('Release Compound Path'), `BUG-27: the row says "Make Compound Path" (${l.join(' | ')})`);
      await ed.select(ids); await page.keyboard.press('Control+8'); await ed.frames();
      await page.mouse.click(x, y, { button: 'right' }); await settle();
      l = await labels();
      await page.keyboard.press('Escape');
      check(l.includes('Release Compound Path') && !l.includes('Release'), `BUG-27: with a compound path selected there is "Release Compound Path" (${l.join(' | ')})`);
      await page.mouse.click(x, y, { button: 'right' }); await settle();
      await page.locator('.jdv-menu:not(.sub) > .jdv-menu-item', { hasText: /^Release Compound Path/ }).click();
      await ed.frames();
      check((await ed.state()).layers[0].items.length === 2, 'BUG-27: and choosing it releases the compound path into two paths');
      await ed.run('object.delete', { ids: (await ed.state()).layers[0].items.map((i) => i.id) });
    });

    // ═════════ BUG-23: the menu bar's keys ═════════
    await tryBlock(async () => {
      await ed.settle();
      await page.keyboard.press('Escape');
      await ed.openMenu('Select');
      check((await openMenus()).join() === 'Select', 'setup: Select is open');
      await press('ArrowRight');
      check((await openMenus()).join() === 'View', `BUG-23: Right opens the next menu (${await openMenus()})`);
      await press('ArrowLeft');
      check((await openMenus()).join() === 'Select', 'BUG-23: Left opens the previous one');
      await closeAll();
      await ed.openMenu('Help');
      await press('ArrowRight');
      check((await openMenus()).join() === 'File', `BUG-23: Right from the last menu wraps to the first (${await openMenus()})`);
      await press('ArrowLeft');
      check((await openMenus()).join() === 'Help', 'BUG-23: Left from the first wraps to the last');
      await closeAll();
      // the first row is marked when a menu is opened by the keyboard
      await press('ArrowDown'); // nothing open: the key goes to the drawing, nothing opens
      check(!(await page.locator('.jdv-menu').count()), 'a plain Down with no menu open opens nothing');
      for (const [letter, name] of [['f', 'File'], ['e', 'Edit'], ['o', 'Object'], ['s', 'Select'], ['v', 'View'], ['w', 'Window'], ['h', 'Help']]) {
        await page.keyboard.press(`Alt+${letter}`); await settle();
        const open = (await openMenus()).join();
        const hot = (await hotRow()) ?? ((await page.locator('.jdv-menu:not(.sub) > .jdv-menu-item:not(.disabled)').count()) ? null : '(every row is greyed out)');
        check(open === name && hot, `BUG-23: Alt+${letter.toUpperCase()} opens ${name} with its first row marked (open "${open}", marked "${hot}")`);
        await closeAll();
      }
      await page.keyboard.press('Alt+f'); await settle();
      await page.keyboard.press('Alt+v'); await settle();
      check((await openMenus()).join() === 'View', 'BUG-23: Alt+letter with a menu open switches to that menu');
      await closeAll();
      // F10: the keyboard is on the bar
      await page.keyboard.press('F10'); await settle();
      check((await activeMenus()).join() === 'File' && !(await page.locator('.jdv-menu').count()), `BUG-23: F10 marks the first name, File, without opening it (${await activeMenus()})`);
      await press('ArrowRight');
      check((await activeMenus()).join() === 'Edit', 'BUG-23: Right moves the mark to Edit');
      await press('ArrowLeft'); await press('ArrowLeft');
      check((await activeMenus()).join() === 'Help', 'BUG-23: Left from File wraps to Help');
      await press('ArrowRight'); await press('ArrowDown');
      check((await openMenus()).join() === 'File' && !(await activeMenus()).length && (await hotRow()), 'BUG-23: Down opens the marked menu with its first row marked');
      await press('ArrowRight');
      check((await openMenus()).join() === 'Edit', 'BUG-23: and Right moves on to the next one');
      await closeAll();
      await page.keyboard.press('F10'); await settle();
      await press('Escape');
      check(!(await activeMenus()).length && !(await page.locator('.jdv-menu').count()), 'BUG-23: Esc leaves the menu bar');
      await page.keyboard.press('F10'); await settle();
      await page.keyboard.press('o'); await settle();
      check((await openMenus()).join() === 'Object', 'BUG-23: after F10 the first letter of a menu opens it');
      await closeAll();
      await page.keyboard.press('F10'); await settle();
      await page.mouse.click(700, 500); await settle();
      check(!(await activeMenus()).length, 'BUG-23: a click on the drawing leaves the menu bar');
      await ed.openMenu('Edit');
      await page.keyboard.press('ArrowDown');
      const rowBefore = await hotRow();
      await press('ArrowDown');
      check(rowBefore !== (await hotRow()), 'BUG-23: Up and Down still move inside an open menu');
      await closeAll();
      const dlg = await page.evaluate(() => [...document.querySelectorAll('.jdv-menu')].length);
      check(dlg === 0 && (await ed.state()).tool === 'select', 'BUG-23: nothing was left open and the tool did not change');
      await shotBoth(page, 'p2g-menubar-keys');
    });

    // ═════════ ODD-ctx: the browser's own menu ═════════
    await tryBlock(async () => {
      const verdicts = await page.evaluate(() => {
        const out = {};
        const send = (name, el) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }); el.dispatchEvent(e); out[name] = e.defaultPrevented; };
        send('ruler corner', document.querySelector('.jdv-ruler-corner'));
        send('strip gap', document.querySelector('.jdv-strip'));
        send('status bar', document.querySelector('.jdv-status'));
        send('menu bar', document.querySelector('.jdv-menubar'));
        send('panel column', document.querySelector('.jdv-right'));
        send('zoom field', document.querySelector('.jdv-st-zoom input'));
        return out;
      });
      const must = ['ruler corner', 'strip gap', 'status bar', 'menu bar', 'panel column'];
      check(must.every((k) => verdicts[k]) && verdicts['zoom field'] === false, `ODD-ctx: the browser's menu is blocked on ${must.join(', ')} and kept in a text field (${JSON.stringify(verdicts)})`);
      const box = await page.locator('.jdv-ruler-corner').boundingBox();
      await page.mouse.click(box.x + 4, box.y + 4, { button: 'right' }); await settle();
      check(!(await page.locator('.jdv-menu').count()), 'ODD-ctx: a real right-click on the ruler corner opens no menu of ours either');
    });

    // ═════════ ODD-sb: Shape Builder, a drag over empty paper ═════════
    await tryBlock(async () => {
      const ids = await ed.addItems([rect(3, 3, 4, 3, '#e2574a'), rect(5, 4, 4, 3, '#4a90e2')]);
      await ed.settle(); await ed.select(ids); await page.keyboard.press('Shift+m'); await ed.frames();
      const steps = async () => (await ed.state()).steps;
      const n0 = await steps();
      await ed.drag([1, 3.5], [11, 3.5], { steps: 14 });
      await ed.frames();
      check((await steps()) === n0 && (await ed.paths()).length === 2, `ODD-sb: a drag that starts and ends on empty paper does nothing, however many regions it crosses (steps ${n0} -> ${await steps()})`);
      await ed.drag([3.5, 3.5], [6, 5], { steps: 10 });
      await ed.frames();
      check((await steps()) === n0 + 1 && (await ed.state()).undo === 'Shape builder', `ODD-sb: a drag from a region into another still merges (${(await ed.state()).undo})`);
      await page.keyboard.press('Control+z'); await ed.frames();
      await ed.drag([1, 8], [1.5, 8.5], { steps: 4, shift: true });
      await ed.frames();
      check((await steps()) === n0, 'ODD-sb: a Shift box over empty paper alone does nothing');
      await page.keyboard.press('v');
      await ed.run('object.delete', { ids: (await ed.state()).layers[0].items.map((i) => i.id) });
    });

    // ═════════ ODD-guide: a guide dragged out with the ruler origin moved ═════════
    await tryBlock(async () => {
      await ed.run('doc.setOrigin', { origin: [8, 6] });
      await page.evaluate(() => {
        window.__tags = [];
        const orig = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (t, ...rest) { window.__tags.push(String(t)); return orig.call(this, t, ...rest); };
      });
      const rh = await page.locator('.jdv-ruler.h').boundingBox();
      const [gx, gy] = await ed.point([11, 8]);
      await page.mouse.move(gx, rh.y + rh.height / 2);
      await page.mouse.down();
      await page.mouse.move(gx, rh.y + rh.height + 10, { steps: 4 });
      await page.mouse.move(gx, gy, { steps: 6 });
      await ed.frames();
      const tags = await page.evaluate(() => window.__tags.filter((t) => /"/.test(t)));
      await page.mouse.up();
      await ed.frames();
      const guides = await page.evaluate(() => window.jdvector.session.doc.guides || []);
      const g = guides.at(-1);
      check(g && g.axis === 'h' && near(g.at, 8, 0.02), `ODD-guide: the guide is stored where the pointer was, in document inches (y ${g && g.at}; the pointer at document y 8)`);
      check(tags.includes('2"'), `ODD-guide: its label counts from the ruler origin (2" = 8 - 6; tags ${JSON.stringify(tags.slice(-4))})`);
      await page.keyboard.press('Control+z'); await ed.frames();
      await ed.run('doc.setOrigin', { origin: null });
    });

    // ═════════ ODD-ta: Transform Again after New ═════════
    await tryBlock(async () => {
      const [m] = await ed.addItems([rect(3, 3, 2, 2)]);
      await ed.settle(); await ed.select([m]);
      await ed.run('object.move', { dx: 1, dy: 0 });
      const again = async () => (await ed.menuItems('Object', 'Transform')).find((i) => i.id === 'object.transformAgain');
      check(!(await again()).disabled, 'ODD-ta: after a move Transform Again is offered');
      await page.keyboard.press('Control+n');
      await ed.waitDialog('NEW DOCUMENT');
      await ed.pressButton('Create');
      await ed.waitDialog('Unsaved changes');
      await ed.pressButton("Don't Save");
      await ed.waitNoDialog();
      const [k] = await ed.addItems([rect(3, 3, 2, 2)]);
      await ed.settle(); await ed.select([k]);
      check((await again()).disabled, 'ODD-ta: in the new drawing there is nothing to repeat: Transform Again is greyed out');
    });

    noErrors(errors);
  } finally {
    await ed.close();
  }
}
await main();
