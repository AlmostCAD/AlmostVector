// What part B needs from part A, proved from OUTSIDE the workspace: e2e/helpers/probe-extension.mjs is bundled with esbuild into the
// page and adds a tool, a panel, a menu (a new one and an entry in an existing one), a preferences section, an icon and a reader,
// each with the one registration the documentation names. This flow then drives all of it with the real mouse and keyboard: the
// menu bar, the strip, the key letter, the status bar words, the cursor, the options bar, pointer events in inches with their
// modifiers, the overlay on the canvas, the panel and its Window entry, Help > Keyboard Shortcuts, a dialog built with the dialog
// helper, a failing entry (error message, no crash), the preferences section (also in a short window), File > Open of a new kind,
// the saved panel state after a restart, and what destroy() hands back to the tool and the panel.
import { createRequire } from 'node:module';
import path from 'node:path';
import { startEditor, check, noErrors, shot, setTheme, near, nearBox } from './helpers/editor.mjs';
import { ROOT } from './lib.mjs';

const esbuild = createRequire(import.meta.url)('esbuild');

const PROBE_FILE = 'C:\\Jobs\\thing.probe';
const ed = await startEditor({ fakeHost: { files: { [PROBE_FILE]: 'Thing from a probe' } } });
const { page, errors, host } = ed;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/**
 * The strip (one button per tool group since pass 2, D160): the button of each group shows its first tool until another is picked: Selection,
 * Direct Selection, Pen, Pencil, Line, Rectangle, Rotate, Scale, Shape Builder, Scissors, Eyedropper, then the probe tool (a tool in no group, order
 * 500), the separator, Hand (900) and Zoom (910).
 */
const STRIP = ['select', 'direct', 'pen', 'pencil', 'line', 'rect', 'rotate', 'scale', 'shapebuilder', 'scissors', 'eyedropper', 'probe', '-', 'hand', 'zoom'];
const probeLog = () => page.evaluate(() => window.__probe.slice());
const clearProbe = () => page.evaluate(() => { window.__probe.length = 0; });
const items = async () => (await ed.state()).layers[0].items;
const count = async () => (await items()).length;
/** Polls until fn resolves something true (the page saves and redraws a moment after the mouse or the keys). */
async function until(fn, what, ms = 5000) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: timed out waiting for ${what}`);
    await page.waitForTimeout(40);
  }
}
const cursor = () => page.evaluate(() => document.querySelector('canvas.jdv-view').style.cursor);
const stripOrder = async () => (await page.evaluate(() => [...document.querySelectorAll('.jdv-strip > *')].map((e) => (e.classList.contains('jdv-strip-sep') ? '-' : e.dataset.tool))));
const panelOrder = () => page.evaluate(() => [...document.querySelectorAll('.jdv-fpanel')].map((p) => p.dataset.panel));
const optionsBar = () => page.evaluate(() => {
  const o = document.querySelector('.jdv-toolopts');
  const r = o.getBoundingClientRect();
  return { hidden: o.hidden, shown: !o.hidden && r.height > 0, text: o.innerText, kids: [...o.children].map((c) => c.tagName.toLowerCase() + (c.title ? `[${c.title}]` : '')), top: r.top, height: r.height };
});
const countText = () => page.locator('.jdv-probe-count').textContent();

try {
  // ═════════ everything is added from outside, then the workspace is mounted ═════════
  const bundle = await esbuild.build({ entryPoints: [path.join(ROOT, 'e2e/helpers/probe-extension.mjs')], bundle: true, format: 'iife', globalName: 'Probe', write: false, logLevel: 'silent' });
  await page.evaluate(bundle.outputFiles[0].text); // evaluate, not a script tag: the page's Content-Security-Policy refuses inline scripts
  await page.evaluate(async () => {
    window.jdvector.destroy(); // the standalone page's own workspace makes room
    Probe.install();
    window.jdvector = await Probe.createVectorWorkspace({ root: document.getElementById('app'), host: window.jdvectorHost });
    Probe.addReader(window.jdvector.app);
    window.addEventListener('keydown', (e) => { window.__prevented = e.defaultPrevented; });
  });
  await page.waitForSelector('.jdv-root canvas.jdv-view');
  await page.waitForFunction(() => window.jdvector.app.view.w > 100);
  check((await page.evaluate(() => document.querySelectorAll('.jdv-root').length)) === 1, 'one workspace is mounted, the one with the additions');
  await shot(page, 'jdvector-extend-start');

  // ═════════ menus: a new menu, an entry in an existing one ═════════
  check(same(await ed.menuTitles(), ['File', 'Edit', 'Object', 'Select', 'Probe', 'View', 'Window', 'Help']), 'a menu registered with menuOrder 45 sits between Select (40) and View (50)');
  await ed.openMenu('Probe');
  const probeShape = await page.evaluate(() => [...document.querySelector('.jdv-menu').children].map((c) => (c.classList.contains('jdv-menu-sep') ? '-' : c.dataset.id)));
  check(same(probeShape, ['probe.dialog', 'probe.fail', '-', 'probe.later']), `its entries come in order, a separator where the group changes (${probeShape.join(', ')})`);
  await page.keyboard.press('Escape');
  const probeItems = await ed.menuItems('Probe');
  check(same(probeItems.map((i) => [i.label, i.disabled, i.keys]), [['Probe Dialog…', false, ''], ['Probe Failure', false, ''], ['Probe Later', true, '']]), 'labels as written, the entry whose enabled() says no is greyed out');
  await ed.openMenu('Probe');
  await clearProbe();
  await page.click('.jdv-menu-item.disabled', { force: true }); // a real click on the row (the page marks it aria-disabled, which Playwright would wait on)
  check((await ed.dialogCount()) === 0 && (await probeLog()).length === 0 && (await page.locator('.jdv-menu').count()) === 1, 'choosing a greyed-out entry does nothing (the menu stays)');
  await page.keyboard.press('Escape');

  const objectItems = await ed.menuItems('Object');
  const added = objectItems.at(-1);
  check(added.id === 'probe.addRect' && added.label === 'Add Probe Rectangle' && added.keys === 'Ctrl+Alt+Q' && added.icon && !added.disabled, 'an entry added to the Object menu lands after the existing ones, with its shortcut text and its own icon');
  const original = ['Group', 'Ungroup', 'Arrange', 'Lock', 'Unlock All', 'Hide', 'Show All', 'Transform', 'Expand Shape', 'Path', 'Compound Path', 'Pathfinder'];
  const labelsBefore = objectItems.slice(0, -1).map((i) => i.label);
  check(labelsBefore.filter((l) => original.includes(l)).join() === original.join() && objectItems.slice(0, -1).every((i) => i.id !== 'probe.addRect'), 'and the 12 entries that were there are still there, in their places (later passes add entries between them: Expand…, Isolate Selected Group)');

  // ═════════ the tool strip ═════════
  check(same(await stripOrder(), STRIP), 'the strip: one button per group in the groups\' order, the new tool (order 500, in no group) after the last of them, the separator, then Hand and Zoom');
  const btn = await page.evaluate(() => {
    const b = document.querySelector('.jdv-tool[data-tool="probe"]');
    return { title: b.title, label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'), svg: b.innerHTML.includes('16,3 20,12 29,12'), box: [b.getBoundingClientRect().width, b.getBoundingClientRect().height] };
  });
  check(btn.title === 'Probe (Q)' && btn.label === 'Probe' && btn.pressed === 'false' && btn.svg, `its button: tooltip "Probe (Q)", a name for a screen reader, the registered icon (${btn.box.join(' x ')})`);
  const selBox = await page.evaluate(() => { const r = document.querySelector('.jdv-tool[data-tool="select"]').getBoundingClientRect(); return [r.width, r.height]; });
  check(same(btn.box, selBox), 'the same size as the other buttons');

  // ═════════ the panel ═════════
  check(same(await panelOrder(), ['properties', 'probe', 'align', 'pathfinder', 'info', 'layers']), 'the right column: Properties, the new panel by its order (15), Align and Pathfinder scrolling, then Info and Layers pinned at the bottom (bug 21: Info is docked above Layers)');
  check((await page.locator('[data-panel="probe"] .jdv-panel-title').textContent()) === 'PROBE', 'its title is in capitals, as written');
  check((await countText()) === '0 objects', 'its content was built once and shows the drawing: "0 objects"');
  await page.click('[data-panel="probe"] button:text-is("Add Rectangle")');
  check((await countText()) === '1 object' && (await count()) === 1 && (await ed.state()).undo === 'Add probe rectangle', 'its button runs a command (undo says "Add probe rectangle"), and the panel followed the change: "1 object"');
  await page.keyboard.press('Control+z');
  check((await countText()) === '0 objects' && (await count()) === 0, 'Undo changes the panel again (it listens to the app\'s events)');
  const winItems = await ed.menuItems('Window');
  check(same(winItems.filter((i) => i.id.startsWith('window.panel.')).map((i) => [i.id, i.label, i.checked]), [['window.panel.properties', 'Properties', true], ['window.panel.probe', 'Probe', true], ['window.panel.align', 'Align', true], ['window.panel.info', 'Info', true], ['window.panel.layers', 'Layers', true], ['window.panel.pathfinder', 'Pathfinder', true]]), 'the Window menu got a checked entry for it, in the panels\' order (the dock does not matter there), without any other panel entry (the Window menu also holds Next / Previous Drawing since the tabs)');
  await ed.menu('Window', 'window.panel.probe');
  check(await page.locator('[data-panel="probe"]').isHidden(), 'unchecking it hides the panel');
  check(!(await ed.menuItems('Window')).find((i) => i.id === 'window.panel.probe').checked, 'and the entry shows it unchecked');
  await ed.menu('Window', 'window.panel.probe');
  check(await page.locator('[data-panel="probe"]').isVisible(), 'checking it shows the panel again');
  const body = page.locator('[data-panel="probe"] .jdv-panel-body');
  await page.click('[data-panel="probe"] .jdv-chev');
  check((await body.isHidden()) && (await page.getAttribute('[data-panel="probe"] .jdv-chev', 'aria-expanded')) === 'false', 'the chevron folds the panel up');
  await page.click('[data-panel="probe"] .jdv-chev');
  check(await body.isVisible(), 'and opens it again');

  // ═════════ the tool ═════════
  check((await ed.state()).tool === 'select' && (await optionsBar()).hidden, 'Selection is the tool at the start, and the options bar is not shown');
  await clearProbe();
  await page.keyboard.press('q');
  let st = await ed.state();
  check(st.tool === 'probe', 'the key letter Q picks the new tool');
  check(same(await probeLog(), [{ what: 'activate', app: true }]), 'activate() ran once, and the tool\'s this.app is the workspace\'s app object');
  check((await page.getAttribute('.jdv-tool[data-tool="probe"]', 'aria-pressed')) === 'true' && (await page.getAttribute('.jdv-tool[data-tool="select"]', 'aria-pressed')) === 'false', 'the strip marks it as the active tool (and not Selection)');
  check((await ed.statusText()).hint === 'Click to probe. Shift keeps a straight line. F9 writes the key down.', 'the status bar shows the words of the tool');
  check((await cursor()) === 'copy', 'the cursor is the one the tool\'s cursor() answers');
  let bar = await optionsBar();
  check(bar.shown && same(bar.kids, ['span', 'input[Probe size]', 'button']) && /Probe size/.test(bar.text) && /Probe Button/.test(bar.text), `the options bar shows what build(app) returned, a list side by side (${bar.kids.join(', ')})`);
  check(bar.top > 40 && bar.height >= 28 && bar.height < 40, `above the drawing, one line high (${bar.height}px)`);
  const sizeField = page.locator('.jdv-toolopts [title="Probe size"]');
  check((await sizeField.inputValue()) === '1"', `the length field shows its value in the display units: ${await sizeField.inputValue()}`);
  await sizeField.click();
  await sizeField.fill('3/4');
  await sizeField.press('Enter');
  check(same((await probeLog()).filter((e) => e.what === 'size'), [{ what: 'size', v: 0.75 }]) && (await sizeField.inputValue()) === '3/4"', 'typing 3/4 and Enter commits 0.75 (inches) and the field writes it back as 3/4"');
  await sizeField.click();
  await page.keyboard.type('h');
  check((await ed.state()).tool === 'probe' && (await sizeField.inputValue()) === 'h', 'a letter typed in a field of the bar goes into the field, not to the key letters');
  await page.keyboard.press('Escape');
  check((await sizeField.inputValue()) === '3/4"' && (await ed.state()).tool === 'probe', 'Escape puts the old text back');
  await page.click('.jdv-toolopts button:text-is("Probe Button")');
  check((await probeLog()).filter((e) => e.what === 'options-button').length === 1, 'a button of the bar works');

  // pointer events: document inches (Y up), the modifier keys, the overlay
  await clearProbe();
  await ed.moveTo([3, 3]);
  await ed.click([3, 3], { shift: true });
  let log = await probeLog();
  const down = log.find((e) => e.what === 'down');
  const up = log.find((e) => e.what === 'up');
  check(down && near(down.pt[0], 3, 0.05) && near(down.pt[1], 3, 0.05) && down.shift === true && down.alt === false && down.button === 0, `onPointerDown gets the point in inches, Y up (${down?.pt.map((v) => Math.round(v * 1000) / 1000).join(', ')}), the event with Shift held, button 0`);
  check(up && near(up.pt[0], 3, 0.05) && near(up.pt[1], 3, 0.05), 'and onPointerUp the same point on release');
  check(log.some((e) => e.what === 'move' && e.shift === true), 'onPointerMove ran as the mouse moved');
  st = await ed.state();
  const sq = st.layers[0].items.at(-1);
  check(st.layers[0].items.length === 1 && nearBox(sq.bounds, [2.5, 2.5, 3.5, 3.5], 0.05) && st.undo === 'Add probe rectangle' && st.dirty, 'releasing ran ONE command: a 1" square about the point, one undo step named "Add probe rectangle"');
  const [cx, cy] = await ed.point([3, 3]);
  const edge = await ed.docAt(cx - 12, cy);
  check(same(await ed.pixel(edge), [255, 0, 255, 255]), 'drawOverlay() painted on the canvas (a magenta frame 12 px from the pointer)');
  await ed.moveTo([6, 2]);
  const [px, py] = await ed.point([6, 2]);
  check(same(await ed.pixel(await ed.docAt(px - 12, py)), [255, 0, 255, 255]) && !same(await ed.pixel(edge), [255, 0, 255, 255]), 'and it follows the pointer: requestRender() redraws, the old frame is gone');

  // a gesture in progress: the cursor, Escape, and a key the tool does not use
  const before = await count();
  await clearProbe();
  await ed.drag([3, 5], [6, 6], { hold: true });
  check((await cursor()) === 'crosshair', 'while the button is down the cursor() function answers another cursor');
  await page.keyboard.press('Escape');
  check((await probeLog()).some((e) => e.what === 'cancel'), 'Escape reached the tool\'s onKeyDown, which dropped the gesture');
  await page.mouse.up();
  check((await count()) === before && (await cursor()) === 'copy', 'releasing the button afterwards adds nothing, and the cursor is back');
  await clearProbe();
  await page.keyboard.press('F9');
  check(same(await probeLog(), [{ what: 'key', key: 'F9' }]) && (await page.evaluate(() => window.__prevented)) === true, 'onKeyDown(e) gets keys; returning true keeps the key from the page (F9 is not scrolled or opened by the browser)');
  await page.keyboard.press('Control+z');
  check((await count()) === 0, 'Ctrl+Z works while the tool is active: the square is gone');
  await page.keyboard.press('Control+Shift+z');
  check((await count()) === 1, 'and Ctrl+Shift+Z brings it back');

  // picking tools: the strip button, the other key letters
  await shot(page, 'jdvector-extend-dark');
  await setTheme(page, 'light');
  await ed.frames();
  await shot(page, 'jdvector-extend-light');
  await setTheme(page, 'dark');
  await clearProbe();
  await page.keyboard.press('h');
  st = await ed.state();
  const bar2 = await optionsBar();
  check(st.tool === 'hand' && same((await probeLog()).map((e) => e.what), ['cancel', 'deactivate']) && bar2.hidden, 'another key letter: cancel(), then deactivate() on the old tool, and its options bar goes away');
  check((await ed.statusText()).hint.startsWith('Drag to move the drawing around') && (await cursor()) === 'grab', 'the status bar and the cursor are the new tool\'s');
  await page.click('.jdv-tool[data-tool="probe"]');
  check((await ed.state()).tool === 'probe' && (await optionsBar()).shown && (await sizeField.inputValue()) === '1"', 'the strip button picks the tool as well; the options bar is built again each time (a fresh field: 1")');
  await page.keyboard.press('v');
  check((await ed.state()).tool === 'select', 'V is Selection again');

  // ═════════ the new entries run ═════════
  const n0 = await count();
  await ed.menu('Object', 'probe.addRect');
  st = await ed.state();
  check(st.layers[0].items.length === n0 + 1 && nearBox(st.layers[0].items.at(-1).bounds, [5.5, 5.5, 6.5, 6.5], 1e-6) && st.undo === 'Add probe rectangle', 'Object > Add Probe Rectangle runs its function: a 1" square at 6, 6 (one undo step)');
  await page.keyboard.press('Control+Alt+q');
  st = await ed.state();
  check(st.layers[0].items.length === n0 + 2, 'and its shortcut Ctrl+Alt+Q does the same, though Q alone is a tool letter');
  check(st.tool === 'select', 'without changing the tool');

  // ═════════ Help > Keyboard Shortcuts lists it all ═════════
  await ed.menu('Help', 'help.shortcuts');
  await ed.waitDialog('KEYBOARD SHORTCUTS');
  const groups = await page.evaluate(() => [...document.querySelectorAll('.jdv-keygroup')].map((g) => ({ title: g.querySelector('.jdv-psec').textContent, rows: [...g.querySelectorAll('.jdv-linerow')].map((r) => [r.children[0].textContent, r.children[1].textContent]) })));
  check(groups.find((g) => g.title === 'Object')?.rows.some((r) => r[0] === 'Add Probe Rectangle' && r[1] === 'Ctrl+Alt+Q'), 'the shortcut list has the new entry under Object: "Add Probe Rectangle  Ctrl+Alt+Q"');
  check(groups.find((g) => g.title === 'Tools')?.rows.some((r) => r[0] === 'Probe' && r[1] === 'Q'), 'and the new tool under Tools: "Probe  Q"');
  check(!groups.some((g) => g.title === 'Probe'), 'a menu without shortcuts adds no empty group');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // ═════════ a dialog built with the dialog helper ═════════
  let steps = (await ed.state()).steps;
  await ed.menu('Probe', 'probe.dialog');
  await ed.waitDialog('PROBE DIALOG');
  let dlg = await ed.dialog();
  check(same(dlg.buttons, ['OK', 'Cancel']) && dlg.primary === 'OK' && dlg.buttonsInView && dlg.focus === 'jdv-input', 'the dialog: OK and Cancel, OK is the main button, the keyboard is in the field');
  const dsize = ed.dialogField('Size');
  check((await dsize.inputValue()) === '1"', 'the length field shows 1"');
  await dsize.fill('0');
  await page.keyboard.press('Enter');
  dlg = await ed.dialog();
  check(dlg && dlg.error === 'The size must be above zero.', `Enter on a bad entry keeps the dialog open and says why: "${dlg?.error}"`);
  await dsize.fill('2');
  check((await ed.dialog()).error === '', 'typing again clears the old complaint');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.steps === steps + 1 && nearBox(st.layers[0].items.at(-1).bounds, [7, 7, 9, 9], 1e-6), 'a good entry and Enter: the dialog closes and its command ran once (a 2" square at 8, 8)');
  steps = st.steps;
  await ed.menu('Probe', 'probe.dialog');
  await ed.waitDialog('PROBE DIALOG');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps, 'Escape cancels the dialog: nothing was done');

  // ═════════ an entry that fails: a message, not a crash ═════════
  await ed.menu('Probe', 'probe.fail');
  const toast = await until(async () => (await ed.toasts()).find((t) => t.kind.includes('error')), 'the error message');
  check(toast.text === 'The probe failed on purpose', `the failure is shown as an error message with the words of the error: "${toast.text}"`);
  const thrown = errors.filter((e) => e.includes('The probe failed on purpose.'));
  check(thrown.length === 1, 'and it was written to the console once (the one console error this flow expects)');
  errors.splice(0, errors.length, ...errors.filter((e) => !e.includes('The probe failed on purpose.')));
  check((await ed.state()).tool === 'select' && (await page.locator('.jdv-menu').count()) === 0, 'the window carries on: no dialog, no menu left open');
  await page.keyboard.press('Control+a');
  check((await ed.state()).selection.length === (await count()), 'and the keys still work (Ctrl+A selected everything)');

  // ═════════ an export through the shared helper ═════════
  const fileItems = await ed.menuItems('File');
  check(fileItems.at(-1).label === 'Export Probe…' && fileItems.at(-1).id === 'probe.export' && (() => { const at = (l) => fileItems.findIndex((i) => i.label === l); return at('Document Setup…') >= 0 && at('Place…') === at('Document Setup…') + 1 && at('Export') === at('Place…') + 1 && fileItems[at('Export')].sub && at('Export Probe…') === fileItems.length - 1; })(), 'an entry added to the File menu lands by its order: after Document Setup, Place… and the Export submenu of part B (orders 300 to 340), as "Export Probe…" at 400');
  const settleToasts = () => until(async () => (await ed.toasts()).length === 0, 'the messages to go', 9000);
  await settleToasts();
  await host.clearLog();
  await host.next({ save: ['C:\\Jobs\\probe.txt'] });
  await ed.menu('File', 'probe.export');
  const saved1 = await until(async () => (await ed.toasts()).find((t) => t.text.includes('saved')), 'the export message');
  check(saved1.text === 'Probe file saved: C:\\Jobs\\probe.txt' && !saved1.kind.includes('error'), `app.files.exportData says what it did in the family's words: "${saved1.text}"`);
  check((await host.files())['C:\\Jobs\\probe.txt'] === 'hello from the probe', 'and the file holds the data');
  const exportCall = (await host.log()).find((c) => c.call === 'exportFile');
  check(exportCall.defaultName === 'Untitled.txt' && same(exportCall.filters.map((f) => f.extensions), [['txt']]), 'the Save dialog was asked for the drawing\'s name with the new extension, and the filter given');
  st = await ed.state();
  check(st.title.startsWith('• Untitled') && st.dirty && st.file.path === null, 'an export is not a Save: the drawing is still unsaved and has no file');
  await settleToasts();
  await host.fail('Disk full');
  await host.next({ save: ['C:\\Jobs\\probe2.txt'] });
  await ed.menu('File', 'probe.export');
  const failed1 = await until(async () => (await ed.toasts()).find((t) => t.kind.includes('error')), 'the export failure');
  check(failed1.text === 'Export failed: Disk full', `a failing write is "${failed1.text}", shown as an error`);
  await host.fail(null);
  await settleToasts();
  await ed.menu('File', 'probe.export'); // nobody answers the Save dialog: Cancel
  await page.waitForTimeout(400);
  check((await ed.toasts()).length === 0 && (await ed.dialogCount()) === 0, 'Cancel in the Save dialog says nothing and writes nothing');

  // ═════════ a preferences section ═════════
  await ed.menu('Edit', 'edit.preferences');
  await ed.waitDialog('PREFERENCES');
  dlg = await ed.dialog();
  check(/PROBE\s*Draw probe guides\s*Word$/.test(dlg.text) && dlg.text.indexOf('PROBE') > dlg.text.indexOf('Autosave'), `the dialog shows the new section below the existing ones, its head in capitals like theirs: "PROBE", Draw probe guides, Word (${JSON.stringify(dlg.text.slice(-60))})`);
  const guides = page.locator('.jdv-shade').last().getByLabel('Draw probe guides');
  const word = ed.dialogField('Probe word');
  check(await guides.isChecked(), 'its checkbox starts from the current preference (smart guides are on)');
  await shot(page, 'jdvector-extend-prefs');
  await guides.uncheck();
  await word.fill('bad');
  await ed.pressButton('OK');
  dlg = await ed.dialog();
  check(dlg && dlg.title === 'PREFERENCES' && dlg.error === 'The probe word must not be "bad".', `its read() can refuse: the dialog stays open and shows "${dlg?.error}"`);
  check((await ed.state()).prefs.smartGuides === true, 'and nothing was changed');
  await word.fill('fine');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).prefs.smartGuides === false, 'a good entry: its patch changed the preference');
  const saved = await until(async () => (await host.prefs()).jdvector?.prefs?.smartGuides === false, 'the preference to be written');
  check(saved, 'and it was saved with the other preferences');
  await ed.menu('Edit', 'edit.preferences');
  await ed.waitDialog('PREFERENCES');
  check(!(await guides.isChecked()), 'opened again, the section shows the new value');
  await guides.check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).prefs.smartGuides === true, 'put back');
  // the section makes the dialog taller: in a short window the buttons must still be reachable
  await page.setViewportSize({ width: 1000, height: 480 });
  await ed.frames();
  await ed.menu('Edit', 'edit.preferences');
  await ed.waitDialog('PREFERENCES');
  dlg = await ed.dialog();
  check(dlg.buttonsInView && dlg.height <= 480, `in a window 480 px high the dialog (${dlg.height} px) still shows its OK button`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  await page.setViewportSize({ width: 1500, height: 940 });
  await ed.frames();

  // ═════════ File > Open of a kind a reader was added for ═════════
  await clearProbe();
  await host.clearLog();
  await host.next({ open: [PROBE_FILE] });
  await ed.menu('File', 'file.open');
  // (drawing tabs: the file opens as a tab beside the unsaved drawing, nothing is asked)
  await ed.waitDialog('Opened with warnings');
  dlg = await ed.dialog();
  check(/thing\.probe was opened, but:/.test(dlg.text) && /Warning: The probe file has no units; inches assumed\./.test(dlg.text) && /Note: Two curves were simplified\./.test(dlg.text) && /Warning: A plain sentence counts as a warning\./.test(dlg.text), 'the reader\'s warnings are listed, each with its word (a plain sentence is a Warning)');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(st.title === '• thing - AlmostVector' && st.artboard.w === 5 && st.artboard.h === 5 && st.artboard.name === 'Thing from a probe' && st.file.path === null, 'the drawing the reader made is open as a new unsaved drawing called "thing" (5" x 5", no file)');
  const asked = (await host.log()).find((c) => c.call === 'importFile');
  check(asked && same(asked.filters.map((f) => f.extensions), [['jdv', 'svg', 'dxf'], ['jdv'], ['svg'], ['dxf']]), 'the Open dialog offers the kinds in OPEN_FILTERS (.jdv, .svg, .dxf, as part B left them) and not .probe: a new kind is offered once it is added to OPEN_FILTERS in src/host.js (the documented step)');
  await host.next({ save: ['C:\\Jobs\\thing.jdv'] });
  await page.keyboard.press('Control+s');
  await until(async () => (await ed.state()).title === 'thing.jdv - AlmostVector', 'Save As of the imported drawing');
  check(JSON.parse((await host.files())['C:\\Jobs\\thing.jdv']).doc.artboards[0].name === 'Thing from a probe', 'Save asked where (it has no file) and wrote a .jdv');

  // ═════════ the panel state is kept with the other preferences, and the next workspace finds it ═════════
  await ed.menu('Window', 'window.panel.probe');
  await until(async () => (await host.prefs()).jdvector?.ui?.panels?.probe?.shown === false, 'the hidden panel to be saved');
  await page.evaluate(() => window.jdvector.destroy());
  await page.evaluate(async () => {
    window.jdvector = await Probe.createVectorWorkspace({ root: document.getElementById('app'), host: window.jdvectorHost });
  });
  await page.waitForSelector('.jdv-root canvas.jdv-view');
  check(await page.locator('[data-panel="probe"]').isHidden() && await page.locator('[data-panel="align"]').isVisible(), 'a workspace mounted afterwards finds the panel hidden, as it was left (and the others shown)');
  check(same(await stripOrder(), STRIP) && same(await ed.menuTitles(), ['File', 'Edit', 'Object', 'Select', 'Probe', 'View', 'Window', 'Help']), 'with the same menus and tools');
  await ed.menu('Window', 'window.panel.probe');
  check(await page.locator('[data-panel="probe"]').isVisible() && (await countText()) === '0 objects', 'shown again from the Window menu');

  // ═════════ taking the workspace down: the tool and the panel are told ═════════
  await page.keyboard.press('q');
  await clearProbe();
  await page.evaluate(() => window.jdvector.destroy());
  log = await probeLog();
  check(same(log.map((e) => e.what), ['cancel', 'deactivate', 'panel-destroyed']), `destroy() stops the active tool (cancel, deactivate) and lets the panel clean up (${log.map((e) => e.what).join(', ')})`);
  check((await page.evaluate(() => document.querySelectorAll('.jdv-root').length)) === 0, 'and nothing of the workspace is left in the page');

  noErrors(errors);
} finally {
  await ed.close();
}
