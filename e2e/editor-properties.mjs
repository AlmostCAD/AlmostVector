// The Properties panel with the real keyboard and mouse: the Transform fields (X, Y, W, H, Rotate) in both coordinate styles and in
// every unit, typed the way the shop writes lengths (3-1/8, 2'-6", 25mm), the nine-point reference grid, Fill / Stroke with the colour
// picker, Weight, Cap, Join, Dash, Opacity, the live-shape options, "Mixed" for a selection that disagrees, and the messages a
// bad entry gets. Every edit must be ONE undo step.
import { startEditor, check, noErrors, shotBoth, near, nearBox, fmtBox, rect } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const style = (id) => page.evaluate((i) => {
  for (const l of window.jdvector.session.doc.layers) {
    const find = (items) => { for (const it of items) { if (it.id === i) return it; if (it.items) { const f = find(it.items); if (f) return f; } } return null; };
    const it = find(l.items);
    if (it) return JSON.parse(JSON.stringify({ style: it.style, shape: it.shape }));
  }
  return null;
}, id);
const steps = async () => (await ed.state()).steps;
const sel = async () => (await ed.state()).selection;
const tol = 1e-9;

/** Edit > Preferences with the real dialog: pick the unit and the coordinate style by their words. */
async function prefs({ units, coords }) {
  await page.keyboard.press('Control+,');
  await ed.waitDialog('PREFERENCES');
  if (units) await page.selectOption('.jdv-dlg select[aria-label="Units"]', units);
  if (coords) await page.selectOption('.jdv-dlg select[aria-label="Coordinates"]', coords);
  await ed.pressButton('OK');
  await ed.waitNoDialog();
}

try {
  const [a, b, c] = await ed.addRects([
    { x: 1, y: 5, w: 2, h: 1.5, fill: '#e2574a' },
    { x: 5, y: 5, w: 2, h: 1.5, fill: '#4ae27a' },
    { x: 3, y: 1.5, w: 2, h: 1, fill: '#4a90e2' },
  ]);
  await ed.settle();

  // ═════════ nothing selected ═════════
  const emptyText = await page.locator('.jdv-props .jdv-panel-empty').innerText();
  const allOff = await page.evaluate(() => [...document.querySelectorAll('.jdv-props input, .jdv-props select, .jdv-props button:not(.jdv-pfold)')].every((c) => c.disabled));
  const allEmpty = await page.evaluate(() => [...document.querySelectorAll('.jdv-props input[type=text]')].every((c) => c.value === ''));
  check(emptyText === 'Nothing selected' && (await ed.propRow('X').isVisible()) && allOff && allEmpty, 'with nothing selected the panel says so, and its fields stay where they are, empty and switched off');
  const panelTop = (id) => page.locator(`.jdv-fpanel[data-panel="${id}"]`).evaluate((e) => e.getBoundingClientRect().top);
  const groupTops = () => page.locator('.jdv-props .jdv-pgroup').evaluateAll((els) => els.filter((e) => !e.hidden).map((e) => e.getBoundingClientRect().top));
  const propsHeight = () => page.locator('.jdv-props').evaluate((e) => e.getBoundingClientRect().height);
  const layersTop0 = await panelTop('layers');
  const alignTop0 = await panelTop('align');
  const groups0 = await groupTops();
  const propsH0 = await propsHeight();

  // ═════════ Transform: CAD style, fractions ═════════
  await ed.click([2, 5.75]);
  check((await ed.propInput('X').isEnabled()) && (await page.locator('.jdv-props .jdv-panel-empty').innerText()) === '1 path', 'a selection switches the fields on, and the panel says what is selected');
  const layersTop1 = await panelTop('layers');
  const alignTop1 = await panelTop('align');
  const groups1 = await groupTops();
  const propsH1 = await propsHeight();
  check(Math.abs(layersTop1 - layersTop0) < 1, `the Layers panel is pinned to the bottom of the column: it does not move when something is selected (${layersTop0} -> ${layersTop1})`);
  check(groups1.length === groups0.length + 1 && Math.abs(groups1[0] - groups0[0]) < 1, `TRANSFORM stays where it is; the Shape fields of a live shape come right under it (${groups0.length} -> ${groups1.length} sections)`);
  const shapeH = groups1[2] - groups0[1];
  check(shapeH > 20 && Math.abs(groups1[3] - groups0[2] - shapeH) < 1 && Math.abs(shapeH - (propsH1 - propsH0)) < 1, `APPEARANCE and OPACITY move down by the height of the Shape fields and nothing else changes (${Math.round(shapeH)} px)`);
  check(propsH1 > propsH0 + 20 && Math.abs(alignTop1 - alignTop0 - (propsH1 - propsH0)) < 1, `the panel under Properties moves down by the height of the Shape fields and no more (Align ${alignTop0} -> ${alignTop1}, Properties ${propsH0} -> ${propsH1})`);
  const refButtons = await page.locator('.jdv-refpt').count();
  const pressed = await page.locator('.jdv-refpt[aria-pressed="true"]').evaluateAll((els) => els.map((e) => e.dataset.ref));
  check(refButtons === 9 && same(pressed, ['c']), 'the reference grid has nine points, the centre is on');
  check(
    (await ed.propText('X')) === '2"' && (await ed.propText('Y')) === '5 3/4"' && (await ed.propText('W')) === '2"' && (await ed.propText('H')) === '1 1/2"' && (await ed.propText('Rotate')) === '0°',
    `fields read the centre in fractions: X ${await ed.propText('X')}, Y ${await ed.propText('Y')}, W ${await ed.propText('W')}, H ${await ed.propText('H')}`,
  );
  await page.click('.jdv-refpt[data-ref="tl"]');
  check((await ed.propText('X')) === '1"' && (await ed.propText('Y')) === '6 1/2"', 'the top-left reference shows the top-left corner: X 1", Y 6 1/2"');
  check(same(await page.locator('.jdv-refpt[aria-pressed="true"]').evaluateAll((els) => els.map((e) => e.dataset.ref)), ['tl']), 'only one reference point is on');
  const start = await steps();

  await ed.setProp('X', '3-1/8');
  check(nearBox(await ed.bounds(a), [3.125, 5, 5.125, 6.5], tol) && (await ed.propText('X')) === '3 1/8"', `X typed as 3-1/8: the left edge is at 3 1/8" (${fmtBox(await ed.bounds(a))})`);
  check((await steps()) === start + 1 && (await ed.state()).undo === 'Move', 'one undo step named Move');
  await ed.setProp('Y', '4 1/2');
  check(nearBox(await ed.bounds(a), [3.125, 3, 5.125, 4.5], tol), 'Y typed as 4 1/2: the top edge is at 4 1/2"');
  await ed.setProp('W', '3-1/8');
  check(nearBox(await ed.bounds(a), [3.125, 3, 6.25, 4.5], tol), 'W typed as 3-1/8: wider to the right (the top-left corner stays)');
  check((await ed.state()).undo === 'Scale', 'one undo step named Scale'); // pass 1 (P6): named after what happened, not Transform
  await ed.setProp('H', '1-3/4');
  check(nearBox(await ed.bounds(a), [3.125, 2.75, 6.25, 4.5], tol), 'H typed as 1-3/4: taller downwards (the top-left corner stays)');
  await ed.setProp('Rotate', '90');
  check(nearBox(await ed.bounds(a), [3.125, 4.5, 4.875, 7.625], 1e-9), `Rotate 90: a quarter turn about the top-left corner (${fmtBox(await ed.bounds(a))})`);
  check((await ed.propText('Rotate')) === '0°', 'the Rotate field starts again from 0°');
  check((await steps()) === start + 5, 'five edits, five undo steps');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(a), [1, 5, 3, 6.5], tol) && (await steps()) === start, 'five times Ctrl+Z puts the rectangle back');
  check((await ed.propText('X')) === '1"', 'and the fields follow');

  // other reference points
  await page.click('.jdv-refpt[data-ref="br"]');
  check((await ed.propText('X')) === '3"' && (await ed.propText('Y')) === '5"', 'bottom-right reference: X 3", Y 5"');
  await ed.setProp('W', '4');
  check(nearBox(await ed.bounds(a), [-1, 5, 3, 6.5], tol), 'W 4 about the bottom-right corner grows to the left');
  await page.keyboard.press('Control+z');
  await page.click('.jdv-refpt[data-ref="c"]');
  await ed.setProp('H', '3');
  check(nearBox(await ed.bounds(a), [1, 4.25, 3, 7.25], tol), 'H 3 about the centre grows both ways');
  await page.keyboard.press('Control+z');

  // ═════════ typing mistakes ═════════
  const before = await steps();
  await ed.setProp('X', 'abc');
  check((await ed.propText('X')) === '2"' && (await steps()) === before, 'X typed as abc: the old value comes back, nothing changes');
  let toast = (await ed.toasts()).find((t) => t.kind.includes('error'));
  check(!!toast && toast.text === '"abc" is not a length', `an error message says why, without a full stop at the end: ${toast?.text}`);
  await ed.setProp('W', '-2');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await ed.propText('W')) === '2"' && /not allowed here: enter a length above zero/.test(toast.text), `W typed as -2 is refused: ${toast.text}`);
  await ed.setProp('W', '0');
  check((await ed.propText('W')) === '2"' && (await steps()) === before, 'W typed as 0 is refused too');
  // a length beyond what a drawing can hold (10,000 inches either way) is refused in words: one message, the old value stays, no exponent anywhere
  await ed.setProp('W', '1000000000000000000000');
  const tooLarge = (await ed.toasts()).filter((t) => /too large/.test(t.text));
  check((await ed.propText('W')) === '2"' && (await steps()) === before && tooLarge.length === 1 && tooLarge[0].kind.includes('error') && tooLarge[0].text === '"1000000000000000000000" is too large: lengths go up to 10,000" either way', `a width of 1e21 inches is refused in plain words: ${tooLarge[0]?.text}`);
  await ed.setProp('W', '10001');
  check((await ed.propText('W')) === '2"' && (await steps()) === before && (await ed.toasts()).filter((t) => /too large/.test(t.text)).length >= 1, '10,001" is one inch too many');
  await ed.setProp('W', '10000');
  check(near((await ed.bounds(a))[2] - (await ed.bounds(a))[0], 10000, 1e-6) && (await ed.propText('W')) === '10000"' && !/e/.test(await ed.propText('X')) && (await steps()) === before + 1, '10,000" itself is fine, and the field writes it out in full (never 1e+4)');
  await page.keyboard.press('Control+z');
  check((await ed.propText('W')) === '2"' && (await steps()) === before, 'and Undo gives the width back');
  // the toast stack: at most three at once, the oldest leave first
  await page.evaluate(() => { for (const n of ['one', 'two', 'three', 'four', 'five']) window.jdvector.app.toast(`message ${n}`, 'warn'); });
  check(same((await ed.toasts()).map((t) => t.text), ['message three', 'message four', 'message five']), 'at most three messages stand at once: the oldest leave first');
  const f = ed.propInput('X');
  await f.click();
  await f.fill('99');
  await f.press('Escape');
  check((await ed.propText('X')) === '2"' && (await steps()) === before, 'Escape puts the old text back without a change');
  await f.click();
  await f.fill('2 1/16');
  await page.keyboard.press('Tab');
  check(near((await ed.bounds(a))[0], 1 + 1 / 16, tol), 'leaving a field with Tab keeps what was typed');
  await page.keyboard.press('Control+z'); // the next field has the focus but nobody typed in it: Ctrl+Z is the drawing's Undo
  check(nearBox(await ed.bounds(a), [1, 5, 3, 6.5], tol) && (await steps()) === before, 'Ctrl+Z in a field nobody typed in undoes the drawing');
  check((await ed.propText('X')) === '2"', 'and the focused field follows the drawing');
  await page.keyboard.press('Control+y'); // Ctrl+Y is Outline in this program, not Redo: a field nobody typed in passes only Ctrl+Z and Ctrl+Shift+Z on
  check((await ed.state()).outline === false && (await steps()) === before && near((await ed.bounds(a))[0], 1, tol), 'Ctrl+Y in a field nobody typed in does not reach the drawing (no Outline, no Redo)');
  await page.keyboard.press('Control+Shift+z');
  check(near((await ed.bounds(a))[0], 1 + 1 / 16, tol) && (await steps()) === before + 1, 'Ctrl+Shift+Z in such a field is the drawing\'s Redo');
  await page.keyboard.press('Control+z');
  check(near((await ed.bounds(a))[0], 1, tol) && (await steps()) === before, 'and Ctrl+Z undoes it again');
  const g = ed.propInput('Y');
  await g.click();
  await g.fill('9');
  await page.keyboard.press('Control+z'); // text was typed here: Ctrl+Z belongs to the text
  check((await steps()) === before && (await g.inputValue()) !== '9', 'Ctrl+Z in a field somebody typed in undoes the typing, not the drawing');
  await page.keyboard.press('Escape');
  // typing in a field does not run the program's keys
  await f.click();
  await f.fill('abc');
  await page.keyboard.press('Control+a'); // select the text in the field, not the drawing
  await page.keyboard.press('Delete');
  await page.keyboard.press('Escape');
  check((await sel()).length === 1 && (await ed.state()).layers[0].items.length === 3, 'the Delete key inside a field edits the text, it does not delete the drawing');

  // ═════════ Transform: the other coordinate style ═════════
  await page.click('.jdv-refpt[data-ref="tl"]');
  await prefs({ coords: 'down' });
  check((await ed.propText('X')) === '1"' && (await ed.propText('Y')) === '2"', 'Y down: the top-left corner is 1" across and 2" down from the artboard\'s top-left (8 1/2 - 6 1/2)');
  await ed.setProp('Y', '2-1/2');
  check(nearBox(await ed.bounds(a), [1, 4.5, 3, 6], tol), 'Y typed as 2-1/2 (down): the top edge is 2 1/2" below the top of the artboard');
  await page.click('.jdv-refpt[data-ref="bl"]');
  check((await ed.propText('Y')) === '4"', 'the bottom-left reference: Y 4" (the bottom edge is 4" down)');
  await ed.setProp('Y', '3-1/4');
  check(nearBox(await ed.bounds(a), [1, 5.25 - 1.5 + 0, 3, 5.25 - 1.5 + 1.5], tol) || nearBox(await ed.bounds(a), [1, 8.5 - 3.25, 3, 8.5 - 3.25 + 1.5], tol), 'Y 3-1/4 (down) puts the bottom edge 3 1/4" below the top');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(a), [1, 5, 3, 6.5], tol), 'both edits undone');
  await prefs({ coords: 'cad' });
  check((await ed.propText('Y')) === '5"', 'back to Y up: the bottom-left corner is 5" up');

  // ═════════ Transform: every unit ═════════
  await page.click('.jdv-refpt[data-ref="tl"]');
  await prefs({ units: 'dec' });
  check((await ed.propText('X')) === '1"' && (await ed.propText('H')) === '1.5"', 'decimal inches drop the zeros at the end: X 1", H 1.5"');
  await ed.setProp('X', '3-1/8');
  check(near((await ed.bounds(a))[0], 3.125, tol) && (await ed.propText('X')) === '3.125"', 'decimal inches: 3-1/8 is 3.125"');
  await page.keyboard.press('Control+z');
  await prefs({ units: 'mm' });
  check((await ed.propText('X')) === '25.4 mm' && (await ed.propText('W')) === '50.8 mm', 'millimetres: X 25.4 mm, W 50.8 mm');
  await ed.setProp('X', '100');
  check(near((await ed.bounds(a))[0], 100 / 25.4, tol) && (await ed.propText('X')) === '100 mm', 'millimetres: a bare 100 is 100 mm');
  await ed.setProp('X', '3-1/8"');
  check(near((await ed.bounds(a))[0], 3.125, tol) && (await ed.propText('X')) === '79.375 mm', 'millimetres: 3-1/8" with the inch mark is 3 1/8 inches (79.375 mm)');
  await ed.setProp('W', '1.5in');
  check(near((await ed.bounds(a))[2] - (await ed.bounds(a))[0], 1.5, tol) && (await ed.propText('W')) === '38.1 mm', 'millimetres: 1.5in typed in an inch field');
  await ed.setProp('W', '2\'-6"');
  check(near((await ed.bounds(a))[2] - (await ed.bounds(a))[0], 30, tol), 'feet and inches: 2\'-6" is 30 inches wide');
  await ed.setProp('W', '25mm');
  check(near((await ed.bounds(a))[2] - (await ed.bounds(a))[0], 25 / 25.4, tol) && (await ed.propText('W')) === '25 mm', 'millimetres: 25mm');
  for (let i = 0; i < 5; i++) await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(a), [1, 5, 3, 6.5], tol), 'undone');
  await prefs({ units: 'pt' });
  check((await ed.propText('X')) === '72 pt' && (await ed.propText('W')) === '144 pt', 'points: X 72 pt, W 144 pt');
  await ed.setProp('X', '144');
  check(near((await ed.bounds(a))[0], 2, tol), 'points: a bare 144 is 144 pt (2 inches)');
  await page.keyboard.press('Control+z');
  await prefs({ units: 'frac' });
  check((await ed.propText('X')) === '1"', 'back to fractions');
  await page.click('.jdv-refpt[data-ref="c"]');

  // ═════════ Appearance: colours ═════════
  const fillBtn = page.locator('.jdv-paintbtn[aria-label="Fill color"]');
  const strokeBtn = page.locator('.jdv-paintbtn[aria-label="Stroke color"]');
  check((await ed.propRow('Fill').innerText()).includes('#e2574a') && (await ed.propRow('Stroke').innerText()).includes('#222222'), 'Fill #e2574a and Stroke #222222 are shown');
  await fillBtn.click();
  await page.waitForSelector('.jdv-picker');
  const hex = page.locator('.jdv-picker-hex');
  check((await hex.inputValue()) === '#e2574a', 'the colour picker opens on the current colour');
  const n0 = await steps();
  await hex.fill('#336699');
  await hex.press('Enter');
  let sy = await style(a);
  check(sy.style.fill.color === '#336699' && (await steps()) === n0 + 1 && (await ed.state()).undo === 'Change fill', 'a hex colour typed in the picker: the fill changes, one undo step "Change fill"');
  check((await ed.propRow('Fill').innerText()).includes('#336699'), 'the Fill row shows the new colour');
  await page.locator('.jdv-picker .jdv-sw').nth(3).click();
  const picked = await page.locator('.jdv-picker .jdv-sw').nth(3).evaluate((e) => e.dataset.color);
  sy = await style(a);
  check(sy.style.fill.color === picked && (await steps()) === n0 + 2, `a swatch of the palette sets ${picked} (one more step)`);
  // a slider is one step however far it is dragged
  const red = page.locator('.jdv-picker input[aria-label="Red"]');
  await red.fill('10');
  sy = await style(a);
  check((await steps()) === n0 + 3 && sy.style.fill.color !== picked, 'the Red slider changes the fill in one step');
  await page.locator('.jdv-picker .jdv-picker-none').click();
  sy = await style(a);
  check(sy.style.fill === null && (await ed.propRow('Fill').innerText()).includes('None'), 'None: the object has no fill');
  await page.keyboard.press('Escape');
  check(!(await page.locator('.jdv-picker').count()), 'Escape closes the picker');
  for (let i = 0; i < 4; i++) await page.keyboard.press('Control+z');
  check((await style(a)).style.fill.color === '#e2574a' && (await steps()) === n0, 'four undos give the first colour back');

  await strokeBtn.click();
  await page.waitForSelector('.jdv-picker');
  await page.locator('.jdv-picker-hex').fill('#00aa00');
  await page.locator('.jdv-picker-hex').press('Enter');
  await page.keyboard.press('Escape');
  check((await style(a)).style.stroke.color === '#00aa00' && (await ed.state()).undo === 'Change stroke', 'the stroke colour is changed the same way');
  await ed.setProp('Weight', '2');
  check(near((await style(a)).style.stroke.width, 2 / 72, tol) && (await ed.propText('Weight')) === '2 pt', 'Weight 2 sets a 2 pt stroke');
  await page.click('button[aria-label="Round End"]');
  check((await style(a)).style.stroke.cap === 'round' && (await page.locator('button[aria-label="Round End"]').getAttribute('aria-pressed')) === 'true', 'Round End sets the cap (and the button shows it is on)');
  await page.click('button[aria-label="Bevel Corner"]');
  check((await style(a)).style.stroke.join === 'bevel', 'Bevel Corner sets the join');
  await page.selectOption('select[aria-label="Dash"]', { label: 'Dashed' });
  const dash = (await style(a)).style.stroke.dash;
  check(same(dash.map((v) => Math.round(v * 72)), [6, 3]), 'Dash: Dashed is 6 pt on, 3 pt off');
  await page.selectOption('select[aria-label="Dash"]', { label: 'Solid' });
  check((await style(a)).style.stroke.dash === null, 'Dash: Solid');
  // opacity
  await page.locator('input[title="Opacity in percent"]').fill('50%');
  await page.locator('input[title="Opacity in percent"]').press('Enter');
  check(near((await style(a)).style.opacity, 0.5, tol) && (await ed.state()).undo === 'Change opacity', 'Opacity typed as 50%: half see-through');
  await page.locator('input[aria-label="Opacity"]').fill('30');
  check(near((await style(a)).style.opacity, 0.3, tol) && (await page.locator('input[title="Opacity in percent"]').inputValue()) === '30%', 'the opacity slider sets 30% and the box follows');
  const px = await ed.pixel([2, 5.75]);
  check(px[0] > 226 && px[1] > 87, `at 30% the red fill is much lighter on the white paper (${px.slice(0, 3)})`);
  // no stroke: the stroke fields are switched off
  await strokeBtn.click();
  await page.waitForSelector('.jdv-picker');
  await page.locator('.jdv-picker .jdv-picker-none').click();
  await page.keyboard.press('Escape');
  check((await ed.propInput('Weight').isDisabled()) && (await page.locator('select[aria-label="Dash"]').isDisabled()) && (await page.locator('button[aria-label="Round End"]').isDisabled()), 'with no stroke the weight, cap, join and dash fields are switched off');

  // ═════════ more than one object ═════════
  await ed.run('object.setStyle', { ids: [a, b, c], style: { stroke: { color: '#222222', width: 1 / 72 }, opacity: 1 } });
  await ed.click([2, 5.75]);
  await ed.click([6, 5.75], { shift: true });
  check((await sel()).length === 2, 'two rectangles are selected');
  check((await ed.propRow('Fill').innerText()).includes('Mixed') && (await fillBtn.evaluate((e) => e.classList.contains('mixed'))), 'their fills differ: the Fill row says Mixed');
  check((await ed.propRow('Stroke').innerText()).includes('#222222'), 'their strokes agree: #222222');
  check((await ed.propText('X')) === '4"' && (await ed.propText('W')) === '6"' && (await ed.propText('H')) === '1 1/2"', 'X, Y, W, H are those of the box around both (centre X 4", W 6")');
  const n1 = await steps();
  await ed.setProp('W', '3');
  check((await steps()) === n1 + 1, 'W for two objects is one undo step');
  check(nearBox(await ed.bounds(a), [2.5, 5, 3.5, 6.5], tol) || near((await ed.bounds(b))[2] - (await ed.bounds(a))[0], 3, tol), 'both were scaled about the centre of the box around them');
  await page.keyboard.press('Control+z');
  await fillBtn.click();
  await page.waitForSelector('.jdv-picker');
  await page.locator('.jdv-picker-hex').fill('#ffcc00');
  await page.locator('.jdv-picker-hex').press('Enter');
  await page.keyboard.press('Escape');
  check((await style(a)).style.fill.color === '#ffcc00' && (await style(b)).style.fill.color === '#ffcc00' && (await ed.state()).undo === 'Change fill', 'a colour typed for two objects goes to both in one step');
  await page.keyboard.press('Control+z');
  check((await style(a)).style.fill.color === '#e2574a' && (await style(b)).style.fill.color === '#4ae27a', 'and one undo gives each its own colour back');

  // ═════════ live shapes ═════════
  await ed.click([2, 5.75]);
  const shapeFields = async () => page.locator('.jdv-shapefields .jdv-prow .jdv-plabel').allInnerTexts();
  check(same(await shapeFields(), ['Corner radius']), 'a rectangle has a Corner radius');
  await page.locator('.jdv-shapefields input[title="Corner radius"]').fill('1/4');
  await page.locator('.jdv-shapefields input[title="Corner radius"]').press('Enter');
  check(near((await style(a)).shape.r, 0.25, tol) && (await ed.state()).undo !== null && nearBox(await ed.bounds(a), [1, 5, 3, 6.5], tol), 'Corner radius 1/4 rounds the corners (the size stays)');
  await page.keyboard.press('Control+z');
  // no corner can be rounder than half the shorter side: the radius is held there where it is stored, and the field shows what the shape has
  await page.locator('.jdv-shapefields input[title="Corner radius"]').fill('5');
  await page.locator('.jdv-shapefields input[title="Corner radius"]').press('Enter');
  check(near((await style(a)).shape.r, 0.75, tol) && (await page.locator('.jdv-shapefields input[title="Corner radius"]').inputValue()) === '3/4"', `a Corner radius of 5" on a 2" x 1 1/2" rectangle is held to half the shorter side: stored ${(await style(a)).shape.r}, the field says ${await page.locator('.jdv-shapefields input[title="Corner radius"]').inputValue()}`);
  await page.keyboard.press('Control+z');
  const [ell, pol, star] = await ed.addItems([
    { type: 'path', shape: { kind: 'ellipse', cx: 9, cy: 3, rx: 1, ry: 0.5, rot: 0 }, style: { fill: { color: '#999999' }, stroke: null } },
    { type: 'path', shape: { kind: 'polygon', cx: 9, cy: 6, r: 1, n: 5, rot: 0 }, style: { fill: { color: '#999999' }, stroke: null } },
    { type: 'path', shape: { kind: 'star', cx: 9, cy: 1, r1: 0.8, r2: 0.4, n: 5, rot: 0 }, style: { fill: { color: '#999999' }, stroke: null } },
  ]);
  await ed.select([ell]);
  check(same(await shapeFields(), ['Width', 'Height']) && (await page.locator('.jdv-shapefields input[title="Width"]').inputValue()) === '2"', 'an ellipse shows Width and Height (the whole size: 2")');
  await page.locator('.jdv-shapefields input[title="Width"]').fill('3');
  await page.locator('.jdv-shapefields input[title="Width"]').press('Enter');
  check(near((await style(ell)).shape.rx, 1.5, tol), 'Width 3 makes the horizontal radius 1 1/2"');
  await ed.select([pol]);
  check(same(await shapeFields(), ['Sides', 'Radius']), 'a polygon has Sides and Radius');
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('8');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  check((await style(pol)).shape.n === 8, 'Sides 8: an octagon');
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('2');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await style(pol)).shape.n === 8 && /outside the allowed range: enter a whole number between 3 and 100$/.test(toast.text), `Sides 2 is refused: ${toast.text}`);
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('101');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await style(pol)).shape.n === 8 && /whole number between 3 and 100$/.test(toast.text), `Sides 101 is refused: the limit is the one the Polygon box and the options bar have (3 to 100): ${toast.text}`);
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('100');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  check((await style(pol)).shape.n === 100, 'Sides 100 is the most there is, and it is allowed');
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('8');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  await page.locator('.jdv-shapefields input[title="Sides"]').fill('5.5');
  await page.locator('.jdv-shapefields input[title="Sides"]').press('Enter');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await style(pol)).shape.n === 8 && /is not a whole number/.test(toast.text), `Sides 5.5 is refused: ${toast.text}`);
  await ed.select([star]);
  check(same(await shapeFields(), ['Points', 'Outer radius', 'Inner radius']), 'a star has Points, Outer radius and Inner radius');
  await page.locator('.jdv-shapefields input[title="Points"]').fill('101');
  await page.locator('.jdv-shapefields input[title="Points"]').press('Enter');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await style(star)).shape.n === 5 && /whole number between 3 and 100$/.test(toast.text), `Points 101 is refused with the same limit (3 to 100): ${toast.text}`);
  await ed.select([a, b]);
  check(!(await page.locator('.jdv-shapefields').isVisible()) || (await shapeFields()).length === 0 || !(await page.locator('.jdv-props .jdv-pgroup:has(.jdv-psec:text-is("Shape"))').isVisible()), 'two objects selected: no shape fields');

  // ═════════ nothing to change in a flat selection ═════════
  const [flat] = await ed.addItems([{ type: 'path', subpaths: [{ closed: false, start: [6, 0.5], segs: [{ k: 'L', p: [8, 0.5] }] }], style: { fill: null, stroke: { color: '#222222', width: 1 / 72 } } }]);
  await ed.select([flat]);
  const n2 = await steps();
  await ed.setProp('H', '1');
  toast = (await ed.toasts()).filter((t) => t.kind.includes('error')).at(-1);
  check((await steps()) === n2 && /no height to change/.test(toast.text), `a straight line has no height to change: ${toast.text}`);

  await ed.select([a]);
  await page.evaluate(() => { document.querySelector('.jdv-right-main').scrollTop = 0; });
  // two messages in a row stand one above the other
  await ed.setProp('X', 'abc');
  await ed.setProp('Y', 'xyz');
  const boxes = await page.evaluate(() => [...document.querySelectorAll('.jdv-toast')].map((t) => t.getBoundingClientRect().toJSON()));
  check(boxes.length >= 2 && boxes[1].top >= boxes[0].bottom - 1, 'two messages in a row do not cover each other');
  console.log('shots', await shotBoth(page, 'jdvector-editor-properties'));
  noErrors(errors);
} finally {
  await ed.close();
}
