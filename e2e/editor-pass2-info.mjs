// Pass 2, the INFO panel, the Measure tool, the Add and Delete Anchor Point tools, the typed zoom, Ctrl+Space zoom and the size dialog's
// label copy, with the real mouse and keyboard (window.jdvector.run only sets the drawing up). The check messages carry the acceptance-test
// ids (INFO-xx, NAV-xx, ANC-x) so the coverage can be counted.
import { startEditor, check, noErrors, near, rect, pickInStrip } from './helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
const { page, errors } = ed;
const key = (k) => page.keyboard.press(k);
const tool = () => page.evaluate(() => window.jdvector.app.tool.id);
const zoom = () => page.evaluate(() => window.jdvector.app.view.zoom);
const view = () => page.evaluate(() => { const v = window.jdvector.app.view; return { zoom: v.zoom, ox: v.ox, oy: v.oy }; });
/** The four rows of the INFO panel as the user reads them: ["dX 1\"", ...] (a blank row is left out). */
const info = () => page.evaluate(() => [...document.querySelectorAll('[data-panel="info"] .jdv-prow')]
  .filter((r) => r.querySelector('.jdv-pval').textContent !== '')
  .map((r) => `${r.querySelector('.jdv-plabel').textContent} ${r.querySelector('.jdv-pval').textContent}`));
const panel = () => page.evaluate(() => window.jdvector.app.panelInfo('info'));
const picks = (id) => pickInStrip(page, id); // a tool of a group is picked from the group's flyout (Q14)
const steps = async () => (await ed.state()).steps;
const anchorsOf = async (id) => (await ed.state()).layers[0].items.find((i) => i.id === id).anchors;
const toasts = () => page.evaluate(() => [...document.querySelectorAll('.jdv-toast')].map((t) => t.textContent));

try {
  await page.evaluate(() => {
    window.jdvector.app.view.setZoom(0.65);
    window.jdvector.app.view.centerOn([7, 5]);
  });
  await ed.frames();

  // ------------------------------------------------------------------ the panel and the selection (INFO-01)
  const [box] = await ed.addRects([{ x: 2, y: 2, w: 3, h: 4 }]);
  await ed.settle();
  const p0 = await panel();
  check(p0.shown && p0.open, 'INFO-01: the INFO panel is in the right column, open');
  check((await page.locator('[data-panel="info"] .jdv-panel-title').innerText()) === 'INFO', 'INFO-01: its title reads INFO');
  await ed.moveTo([9, 3]);
  await ed.frames();
  let rows = await info();
  check(rows.length === 2 && /^X 9/.test(rows[0]) && /^Y 3/.test(rows[1]), `INFO-01: nothing selected, the pointer over the sheet: X and Y of the pointer in the display unit (${rows.join(', ')})`);
  await ed.select([box]);
  await ed.frames();
  rows = await info();
  check(rows.length === 4 && rows[2] === 'W 3"' && rows[3] === 'H 4"' && rows[0].startsWith('X ') && rows[1].startsWith('Y '), `INFO-01: with a selection X, Y, W and H show (${rows.join(', ')})`);
  const win = await ed.menuItems('Window');
  check(win.some((i) => i.label === 'Info' && i.checked), 'INFO-01: Window > Info is in the menu and ticked');

  // ------------------------------------------------------------------ a move (INFO-02)
  await picks('select');
  const n0 = await steps();
  await ed.drag([3.5, 4], [4.5, 4], { steps: 12, hold: true });
  await ed.frames();
  rows = await info();
  check(rows[0] === 'dX 1"' && rows[1] === 'dY 0"', `INFO-02: dragging the rectangle 1" to the right shows dX 1" and dY 0" while dragging (${rows.join(', ')})`);
  await page.mouse.up();
  await ed.frames();
  check((await steps()) === n0 + 1, 'INFO-02: the move is one undo step');
  await key('Control+z');
  await ed.frames();
  rows = await info();
  check(rows.length === 4 && rows[2] === 'W 3"', `INFO-01: after the drag the panel reads the selection again (${rows.join(', ')})`);

  // ------------------------------------------------------------------ a rotation
  await key('r');
  check((await tool()) === 'rotate', 'INFO-02: R picks the Rotate tool');
  await ed.drag([5.5, 4], [3.5, 6], { steps: 12, hold: true });
  await ed.frames();
  rows = await info();
  check(rows.some((r) => /^Angle /.test(r)), `INFO-02: rotating shows the Angle (${rows.join(', ')})`);
  await page.mouse.up();
  await key('Control+z');
  await picks('select');
  await ed.settle();

  // ------------------------------------------------------------------ Measure (INFO-03 .. INFO-05)
  await page.evaluate(() => window.jdvector.app.setPanel('info', { shown: false }));
  await ed.frames();
  check(!(await panel()).shown, 'INFO-03: set-up, the INFO panel is hidden');
  await picks('measure');
  check((await tool()) === 'measure', 'INFO-03: the Measure tool is in the tool strip and can be picked');
  const hint = await page.evaluate(() => window.jdvector.app.hint);
  check(hint.length <= 91 && !/[.]$/.test(hint), `INFO-03: its hint is short, with no final stop ("${hint}")`);
  const stepsBefore = await steps();
  const undoBefore = (await ed.state()).undo;
  // press and release a little off the lower left and the upper right corners: both ends must snap
  const [x0, y0] = await ed.point([2.02, 2.03]);
  const [x1, y1] = await ed.point([4.98, 6.02]);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 10, y0 + ((y1 - y0) * i) / 10);
  await ed.frames();
  check((await panel()).shown, 'INFO-03: the panel was hidden and the Measure tool shows it');
  rows = await info();
  check(rows.join('|') === 'D 5"|Angle 53.13°|dX 3"|dY 4"', `INFO-03: from corner to corner of a 3" x 4" rectangle: D 5", Angle 53.13°, dX 3", dY 4" (${rows.join(', ')})`);
  await page.mouse.up();
  await ed.frames();
  rows = await info();
  check(rows.join('|') === 'D 5"|Angle 53.13°|dX 3"|dY 4"', 'INFO-03: the numbers stay after the button is released');
  const st = await ed.state();
  check(st.steps === stepsBefore && st.undo === undoBefore && !st.dirty, `INFO-04: nothing is added to the drawing and the undo list is unchanged ("${st.undo}")`);
  // click a number: it is copied as text in the display unit
  await page.locator('[data-panel="info"] .jdv-prow[data-key="d"] .jdv-pval').click();
  await ed.frames();
  const clip = await ed.host.clipboard();
  check(clip.text === '5"', `INFO-05: a click on the distance copies it as text in the display unit (${JSON.stringify(clip.text)})`);
  check((await toasts()).some((t) => /D copied: 5"/.test(t)), 'INFO-05: a toast says what was copied');
  await page.locator('[data-panel="info"] .jdv-prow[data-key="angle"] .jdv-pval').click();
  await ed.frames();
  check((await ed.host.clipboard()).text === '53.13°', 'INFO-05: the angle copies as 53.13°');
  // Escape clears the line
  await page.mouse.move(x1 + 30, y1 + 30);
  await key('Escape');
  await ed.frames();
  check((await info()).every((r) => !/^D /.test(r)), `INFO-04: Escape clears the measurement (${(await info()).join(', ')})`);
  // Shift: 45 degree steps
  await ed.drag([8, 3], [10, 4.4], { shift: true, steps: 10, hold: true });
  await page.keyboard.down('Shift');
  await ed.frames();
  rows = await info();
  check(rows.some((r) => r === 'Angle 45°'), `INFO-03: with Shift the line goes in 45 degree steps (${rows.join(', ')})`);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await key('Escape');
  // a different unit: the numbers follow the display unit (CAD-07)
  await page.evaluate(() => window.jdvector.app.setPrefs({ units: 'mm' }));
  await ed.drag([2.02, 2.03], [4.98, 6.02], { steps: 10 });
  await ed.frames();
  rows = await info();
  check(rows.join('|') === 'D 127 mm|Angle 53.13°|dX 76.2 mm|dY 101.6 mm', `CAD-07: in millimeters the readouts are in millimeters (${rows.join(', ')})`);
  await key('Escape');
  await page.evaluate(() => window.jdvector.app.setPrefs({ units: 'frac' }));
  await picks('select');
  check((await info()).every((r) => !/^D /.test(r)), 'INFO-04: picking another tool leaves no measurement behind');

  // ------------------------------------------------------------------ Add and Delete Anchor Point (ANC-1 .. ANC-4, ANC-13)
  const [curve] = await ed.addItems([{
    type: 'path',
    subpaths: [{ closed: false, start: [8, 2], segs: [{ k: 'C', c1: [9, 5], c2: [11, 5], p: [12, 2] }] }],
    style: { fill: null, stroke: { color: '#222222', width: 1 / 72 } },
  }]);
  await ed.settle();
  check((await anchorsOf(curve)) === 2, 'set-up: a curve with two points');
  await key('+');
  check((await tool()) === 'add-anchor', 'ANC-1: the + key picks the Add Anchor Point tool');
  const strip = await page.evaluate(() => window.jdvector.app.toolList().map((t) => t.id));
  check(strip.includes('add-anchor') && strip.includes('delete-anchor'), 'ANC-1: both tools are in the strip');
  await ed.moveTo([10, 4.25]);
  await ed.frames();
  const tl = await ed.tool();
  check(tl.id === 'add-anchor' && tl.hint.startsWith('Click a line or curve to add a point') && tl.hint.length <= 91 && tl.cursor !== '', `ANC-13: over a curve the hint and the cursor are the Add tool's (${tl.hint}; ${tl.cursor.slice(0, 30)})`);
  const before = await steps();
  await ed.click([10, 4.25]); // the top of the curve: (2 + 15 + 15 + 2) / 8 + ... = y 4.25 at x = 10
  await ed.frames();
  let s = await ed.state();
  check((await anchorsOf(curve)) === 3 && s.steps === before + 1 && s.undo === 'Add anchor point', `ANC-1: a click on the curve adds one point, one undo step ("${s.undo}")`);
  const it = await ed.item(curve);
  const m = it.subpaths[0].segs[0].p;
  check(near(m[0], 10, 0.02) && near(m[1], 4.25, 0.02), `ANC-1: the new point is on the curve where the pointer was (${m.map((v) => v.toFixed(3))})`);
  await key('-');
  check((await tool()) === 'delete-anchor', 'ANC-3: the - key picks the Delete Anchor Point tool');
  await ed.moveTo([10, 4.25]);
  await ed.frames();
  const td = await ed.tool();
  check(td.hint.startsWith('Click a point to delete it') && td.hint.length <= 91, `ANC-13: over the point the hint is the Delete tool's (${td.hint})`);
  await ed.click([10, 4.25]);
  await ed.frames();
  s = await ed.state();
  check((await anchorsOf(curve)) === 2 && s.undo === 'Delete points' && s.steps === before + 2, `ANC-3: a click on the point deletes it and the path closes over the gap, one undo step ("${s.undo}")`);
  const back = (await ed.item(curve)).subpaths[0];
  check(back.segs.length === 1 && back.segs[0].k === 'C', 'ANC-3: what is left is one curve between the two ends');
  await key('Control+z');
  check((await anchorsOf(curve)) === 3, 'ANC-3: Undo brings the point back');
  // Alt turns Add into Delete (ANC-4)
  await key('+');
  await ed.moveTo([10, 4.25]);
  await page.keyboard.down('Alt');
  await ed.frames();
  const ta = await ed.tool();
  check(ta.id === 'add-anchor' && ta.hint.startsWith('Click a point to delete it'), `ANC-4: holding Alt in the Add tool shows the Delete tool's hint (${ta.hint})`);
  await page.mouse.click(...(await ed.point([10, 4.25])));
  await page.keyboard.up('Alt');
  await ed.frames();
  s = await ed.state();
  check((await anchorsOf(curve)) === 2 && s.undo === 'Delete points', 'ANC-4: Alt+click with the Add tool deletes the point');
  // the Delete key is different: it leaves a gap (a button on the path, not this tool)
  await picks('select');
  await ed.settle();

  // ------------------------------------------------------------------ the typed zoom (NAV-17)
  const field = page.locator('.jdv-st-zoom input');
  check((await field.count()) === 1, 'NAV-17: the zoom readout in the status bar is a text field');
  await field.click();
  await key('Control+a');
  await page.keyboard.type('200');
  await key('Enter');
  await ed.frames();
  check(near(await zoom(), 2, 1e-9), `NAV-17: typing 200 and Enter zooms to 200 % (${await zoom()})`);
  check((await field.inputValue()).replace(/\s/g, '') === '200%', `NAV-17: and the field reads 200 % (${await field.inputValue()})`);
  await field.click();
  await key('Control+a');
  await page.keyboard.type('abc');
  await key('Enter');
  await ed.frames();
  check(near(await zoom(), 2, 1e-9) && (await toasts()).some((t) => /not a percentage/.test(t)), 'NAV-17: "abc" is refused in words and the zoom stays');
  await field.click();
  await key('Control+a');
  await page.keyboard.type('7000');
  await key('Enter');
  await ed.frames();
  check(near(await zoom(), 2, 1e-9) && (await toasts()).some((t) => /between 3% and 6400%/.test(t)), `NAV-17: 7000 is outside the range, said in words, the zoom stays (${await zoom()}; ${(await toasts()).join(' | ')})`);
  await key('Escape');
  await page.evaluate(() => { document.activeElement.blur(); window.jdvector.app.view.setZoom(0.65); window.jdvector.app.view.centerOn([7, 5]); });
  await ed.frames();

  // ------------------------------------------------------------------ Ctrl+Space (NAV-10)
  await key('m');
  check((await tool()) === 'rect', 'NAV-10: set-up, the Rectangle tool is picked');
  const [cx, cy] = await ed.point([7, 5]);
  await page.mouse.move(cx, cy);
  const v0 = await view();
  await page.keyboard.down('Control');
  await page.keyboard.down('Space');
  await ed.frames();
  await page.mouse.click(cx, cy);
  await ed.frames();
  const during = await tool();
  await page.keyboard.up('Space');
  await page.keyboard.up('Control');
  await ed.frames();
  const v1 = await view();
  check(during === 'zoom' && v1.zoom > v0.zoom, `NAV-10: Ctrl+Space and a click zooms in (zoom ${v0.zoom} -> ${v1.zoom}; tool while held: ${during})`);
  check((await tool()) === 'rect', 'NAV-10: the tool you had comes back when the keys are let go');
  const before2 = (await ed.state()).layers[0].items.length;
  await page.keyboard.down('Control');
  await page.keyboard.down('Alt');
  await page.keyboard.down('Space');
  await ed.frames();
  await page.mouse.click(cx, cy);
  await page.keyboard.up('Space');
  await page.keyboard.up('Alt');
  await page.keyboard.up('Control');
  await ed.frames();
  const v2 = await view();
  check(v2.zoom < v1.zoom && (await ed.state()).layers[0].items.length === before2, `NAV-10: Ctrl+Alt+Space and a click zooms out and draws nothing (zoom ${v1.zoom} -> ${v2.zoom})`);

  // ------------------------------------------------------------------ the size dialog's labels (bug 16, AT-13, C12)
  await page.evaluate(() => { window.jdvector.app.view.setZoom(0.65); window.jdvector.app.view.centerOn([7, 5]); });
  await ed.frames();
  await ed.click([9, 8]);
  await ed.waitDialog('RECTANGLE');
  await ed.dialogInput('Height').fill('7');
  await page.locator('.jdv-shade').last().locator('label.jdv-field > span:text-is("Width")').click();
  const w = await ed.dialogInput('Width').inputValue();
  check(w.replace(/[^0-9./]/g, '') === '7', `AT-13: a click on the word Width copies the Height into it (${w})`);
  await ed.dialogInput('Width').fill('3');
  await page.locator('.jdv-shade').last().locator('label.jdv-field > span:text-is("Height")').click();
  const h = await ed.dialogInput('Height').inputValue();
  check(h.replace(/[^0-9./]/g, '') === '3', `AT-13: and a click on the word Height copies the Width into it (${h})`);
  await key('Escape');
  await ed.frames();

  noErrors(errors);
} finally {
  await ed.close();
}
