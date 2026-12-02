// Pass 2 integration (P2F), with the real mouse and keyboard: the keyboard of every popup menu (CTX-05, Q15: Up / Down, Right / Left,
// Enter, Escape; the menu bar's menus, the right-click menu, the strip's flyout), Enter on a focused button presses the button and does
// not open Move (P2B's open item), the Pen takes a lone first point back cleanly while a group is isolated (P2D's open item), a moved
// ruler origin leaves Document Setup and the artboard alone (P2A's open item; Place / paste / export are test/pass2-integration.test.mjs).
import { startEditor, check, noErrors, shotBoth, openStripFlyout } from './helpers/editor.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const ed = await startEditor({ width: 1500, height: 940 });
  const { page, errors } = ed;
  const hot = () => page.evaluate(() => {
    const rows = [...document.querySelectorAll('.jdv-menu .jdv-menu-item.hot')];
    const r = rows.at(-1);
    return r ? { label: r.querySelector('.jdv-menu-label').textContent, disabled: r.classList.contains('disabled'), level: r.parentElement.classList.contains('sub') ? 'sub' : 'top', count: rows.length } : null;
  });
  const menuOpen = () => page.evaluate(() => !!document.querySelector('.jdv-menu'));
  const subOpen = () => page.evaluate(() => !!document.querySelector('.jdv-menu.sub'));
  const press = async (k, n = 1) => { for (let i = 0; i < n; i++) await page.keyboard.press(k); await ed.settleUi(); };
  /** Down until the marked row has this label (at most 60 presses); resolves whether it got there. */
  const goTo = async (label) => {
    for (let i = 0; i < 60; i++) {
      await press('ArrowDown');
      if ((await hot())?.label === label) return true;
    }
    return false;
  };
  const labels = () => page.evaluate(() => [...document.querySelector('.jdv-menu:not(.sub)').querySelectorAll(':scope > .jdv-menu-item')].map((r) => ({ label: r.querySelector('.jdv-menu-label').textContent, disabled: r.classList.contains('disabled') })));
  const dialogTitle = async () => (await ed.dialog())?.title || null;

  try {
    await ed.settle();

    // ═════════ CTX-05 / Q15: the menu bar's menus ═════════
    await ed.openMenu('Edit'); // nothing to undo yet: Undo and Redo are greyed out
    let ls = await labels();
    check(ls[0].label.startsWith('Undo') && ls[0].disabled, `setup: the Edit menu starts with a greyed-out Undo (${ls.slice(0, 3).map((l) => l.label)})`);
    check((await hot()) === null, 'CTX-05: nothing is marked until a key is pressed');
    await press('ArrowDown');
    let h1 = await hot();
    const firstEnabled = ls.find((l) => !l.disabled);
    check(h1 && !h1.disabled && h1.label === firstEnabled.label, `CTX-05: Down marks the first enabled row, skipping the greyed-out ones ("${h1?.label}", not "${ls[0].label}")`);
    check(await menuOpen(), 'CTX-05: the menu stays open after an arrow key');
    await shotBoth(page, 'p2f-menu-keyboard');
    await press('ArrowUp');
    h1 = await hot();
    const lastEnabled = [...ls].reverse().find((l) => !l.disabled);
    check(h1 && h1.label === lastEnabled.label && !h1.disabled, `CTX-05: Up from the first row wraps to the last enabled row ("${h1?.label}")`);
    await press('ArrowDown');
    check((await hot()).label === firstEnabled.label, 'CTX-05: Down from the last row wraps to the first');
    await press('End');
    check((await hot()).label === lastEnabled.label, 'End goes to the last enabled row');
    await press('Home');
    check((await hot()).label === firstEnabled.label, 'Home goes to the first enabled row');
    let seen = new Set();
    for (let i = 0; i < ls.length + 2; i++) {
      await press('ArrowDown');
      const hh = await hot();
      check(hh && !hh.disabled, `CTX-05: the mark never rests on a greyed-out row or a separator (${hh?.label})`);
      seen.add(hh.label);
    }
    check(seen.size === ls.filter((l) => !l.disabled).length, `CTX-05: Down visits every enabled row once (${seen.size} of ${ls.filter((l) => !l.disabled).length})`);
    await press('Escape');
    check(!(await menuOpen()) && (await ed.state()).tool === 'select', 'CTX-05: Esc closes the menu');
    const [a, b] = await ed.addRects([{ x: 2, y: 2, w: 2, h: 1.5, fill: '#e2574a' }, { x: 6, y: 2, w: 2, h: 1.5, fill: '#4a90e2' }]);
    await ed.settle();

    // a key that is no menu key closes it and does nothing else (the tool letter is not used)
    await ed.openMenu('Edit');
    await press('ArrowDown');
    await page.keyboard.press('p');
    await ed.settleUi();
    check(!(await menuOpen()) && (await ed.state()).tool === 'select', 'CTX-05: another key (P) closes the menu and does not pick the Pen');

    // Right opens a submenu, Left closes it, Enter chooses inside it
    await ed.select([a, b]);
    await ed.openMenu('Object');
    check(await goTo('Transform'), 'the Object menu is walked down to Transform');
    check(!(await subOpen()), 'a submenu does not open by itself under the keyboard');
    await press('ArrowRight');
    check((await subOpen()) && (await hot())?.level === 'sub' && (await hot()).count === 2, 'CTX-05: Right opens the submenu and marks its first row');
    const subRow = (await hot()).label;
    await press('ArrowDown');
    check((await hot()).label !== subRow && (await hot()).level === 'sub', 'Down moves inside the submenu');
    await press('ArrowLeft');
    check(!(await subOpen()) && (await hot())?.label === 'Transform' && (await hot()).level === 'top', 'CTX-05: Left closes the submenu and the mark is back on Transform');
    await press('ArrowRight');
    await press('Home');
    check((await hot()).label.startsWith('Move'), `Home in the submenu goes to Move… ("${(await hot()).label}")`);
    await press('Enter');
    await ed.frames();
    check(!(await menuOpen()) && (await dialogTitle()) === 'MOVE', `CTX-05: Enter chooses the marked row: Object > Transform > Move… opens MOVE (${await dialogTitle()})`);
    await page.keyboard.press('Escape');
    await ed.frames();

    // Enter on a top row runs it
    await ed.openMenu('Select');
    check(await goTo('Deselect'), 'the Select menu is walked down to Deselect');
    await press('Enter');
    check(!(await menuOpen()) && (await ed.state()).selection.length === 0, 'CTX-05: Enter on Select > Deselect runs it');
    // Enter with nothing marked closes the menu and runs nothing
    await ed.select([a]);
    await ed.openMenu('Object');
    await press('Enter');
    check(!(await menuOpen()) && !(await ed.dialog()), 'Enter with no row marked closes the menu and opens nothing (Move… is not run)');
    // the mouse and the keys share one mark
    await ed.openMenu('Select');
    await press('ArrowDown');
    const hovered = await page.evaluate(() => { const r = document.querySelectorAll('.jdv-menu:not(.sub) > .jdv-menu-item:not(.disabled)')[3]; r.dispatchEvent(new PointerEvent('pointerenter')); return r.querySelector('.jdv-menu-label').textContent; });
    check((await hot())?.label === hovered && (await page.evaluate(() => document.querySelectorAll('.jdv-menu .hot').length)) === 1, 'a pointer moving over a row moves the mark there (one marked row)');
    await press('Escape');

    // ═════════ the right-click menu ═════════
    await ed.select([]);
    const [rx, ry] = await ed.point([3, 2.75]);
    await page.mouse.click(rx, ry, { button: 'right' });
    await ed.settleUi();
    check(await menuOpen(), 'the right-click menu is open on a part');
    check(await goTo('Lock'), 'CTX-05: Down walks the right-click menu to Lock');
    await press('Enter');
    check(!(await menuOpen()) && (await ed.item(a)).locked === true, 'CTX-05: Enter on Lock in the right-click menu locks the part');
    await ed.run('object.unlockAll', {});
    await page.mouse.click(rx, ry, { button: 'right' });
    await ed.settleUi();
    await press('ArrowDown');
    await press('ArrowDown');
    await press('Escape');
    check(!(await menuOpen()), 'Esc closes the right-click menu');
    await ed.select([]);
    await page.mouse.click(...(await ed.point([10, 6])), { button: 'right' });
    await ed.settleUi();
    await press('ArrowDown');
    await press('ArrowUp');
    check((await hot())?.disabled === false, 'the empty-canvas right-click menu is walked too');
    await press('Escape');

    // ═════════ the strip's flyout ═════════
    await openStripFlyout(page, 'direct');
    await press('ArrowDown', 3);
    check((await hot())?.label === 'Lasso', 'CTX-05: Down x 3 in the Direct Selection flyout marks Lasso');
    await press('Enter');
    check(!(await menuOpen()) && (await ed.state()).tool === 'lasso', 'CTX-05: Enter in the flyout picks Lasso');
    await page.keyboard.press('v');
    await page.evaluate(() => document.querySelector('.jdv-strip .jdv-tool[data-tools~="pen"]').focus());
    await page.keyboard.press('ArrowRight');
    await ed.settleUi();
    check(await menuOpen(), 'a grouped strip button with the keyboard focus opens its flyout with Right');
    await press('ArrowDown', 2);
    await press('Enter');
    check((await ed.state()).tool === 'add-anchor', 'and Down, Down, Enter picks Add Anchor Point from it');
    await page.keyboard.press('v');

    // ═════════ Enter on a focused button presses the button ═════════
    await ed.select([a]);
    await page.evaluate(() => [...document.querySelectorAll('.jdv-panel button')].find((x) => x.textContent.trim() === 'New Layer').focus());
    const layersBefore = (await ed.state()).layers.length;
    await page.keyboard.press('Enter');
    await ed.frames();
    check((await ed.state()).layers.length === layersBefore + 1, 'Enter on the focused New Layer button adds a layer');
    check(!(await ed.dialog()), 'and Move… is not opened');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Enter');
    await ed.frames();
    check((await dialogTitle()) === 'MOVE', 'with no button focused Enter still opens Move… for the selected part (ST-24)');
    await page.keyboard.press('Escape');
    await ed.frames();
    await page.evaluate(() => document.querySelector('.jdv-menubtn[data-menu="file"]').focus());
    await page.keyboard.press('Enter');
    await ed.settleUi();
    check(await menuOpen(), 'Enter on a focused menu bar button opens its menu');
    await press('Escape');
    await page.evaluate(() => document.activeElement?.blur());
    await ed.select([]);

    // ═════════ the Pen in isolation: a lone first point is taken back cleanly ═════════
    await ed.run('object.delete', { ids: [a, b] });
    const [g1, g2] = await ed.addRects([{ x: 6, y: 1, w: 2, h: 1.5, fill: '#e2574a' }, { x: 9, y: 1, w: 2, h: 1.5, fill: '#4a90e2' }]);
    await ed.select([g1, g2]);
    await page.keyboard.press('Control+g');
    const grp = (await ed.state()).selection[0];
    await ed.menu('Object', 'Isolate Selected Group');
    await ed.frames();
    await ed.settle();
    const inner = async () => (await ed.item(grp)).items.length;
    const n0 = await inner();
    const base = await ed.state();
    await page.keyboard.press('p');
    await ed.click([7, 4]);
    check((await inner()) === n0 + 1, 'ISO-3: one Pen click while the group is isolated starts a path inside the group');
    const mid = await ed.state();
    check(mid.steps === base.steps + 1, 'it is one undo step');
    await page.keyboard.press('Backspace');
    await ed.frames();
    const after = await ed.state();
    check((await inner()) === n0, 'Backspace on the lone first point takes the path out of the group');
    check(after.steps === base.steps && after.undo === base.undo && after.redo === base.redo && after.dirty === false, `and it leaves no trace: no step in the history (${after.steps}), Undo says "${after.undo}", nothing to redo, not marked unsaved`);
    await ed.click([7, 4]);
    await page.keyboard.press('Escape');
    await ed.frames();
    const esc = await ed.state();
    check((await inner()) === n0 && esc.steps === base.steps && esc.dirty === false, `Esc with a lone point takes it back inside the group the same way (steps ${esc.steps})`);
    await page.keyboard.press('Escape'); // the group is left
    await ed.frames();
    check(await page.evaluate(() => !document.querySelector('.jdv-isolation') || document.querySelector('.jdv-isolation').offsetParent === null), 'a second Esc leaves the group');
    await page.keyboard.press('v');

    // ═════════ a moved ruler origin leaves the artboard alone (P2A) ═════════
    await ed.run('doc.setOrigin', { origin: [3, 2] });
    const ab0 = (await ed.state()).artboard;
    await ed.menu('File', 'file.setup');
    await ed.waitDialog('DOCUMENT SETUP');
    const vals = await page.locator('.jdv-dlg input').evaluateAll((els) => els.map((e) => e.value));
    check(vals.includes(ab0.name) && vals.some((v) => /^11"?$/.test(v)) && vals.some((v) => /^8[ -]1\/2"?$|^8\.5/.test(v)), `Document Setup shows the artboard as it is (${vals.join(' | ')}) with the ruler origin moved`);
    await page.keyboard.press('Enter'); // OK on what is there: no change
    await ed.frames();
    const ab1 = (await ed.state()).artboard;
    check(JSON.stringify(ab1) === JSON.stringify(ab0), 'OK on Document Setup leaves the artboard where it was');
    await ed.run('doc.setOrigin', { origin: null });

    noErrors(errors);
  } finally {
    await ed.close();
  }
}
await main();
