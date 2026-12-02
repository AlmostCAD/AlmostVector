// Object > Transform: Move, Rotate, Reflect, Scale and Transform Again, with the real mouse and keyboard.
// Each dialog opens from its menu (and Move from Ctrl+Shift+M), takes numbers in shop notation, and ends in ONE object.transform: OK moves the
// selection, Copy transforms a copy; a refusal stays on the dialog's error line with the dialog open; Escape cancels; Enter is OK. Ctrl+D
// repeats the last move or transform (a Copy too) on what is selected.
import { startEditor, check, noErrors, shotBoth, nearBox, fmtBox, near } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const pref = (patch) => page.evaluate((p) => window.jdvector.app.setPrefs(p), patch);
const open = async (item, title) => {
  await ed.menu('Object', item, 'Transform');
  await ed.waitDialog(title);
};
const fill = async (label, text) => ed.dialogInput(label).fill(text);
const field = (label) => ed.dialogInput(label).inputValue();
const bounds = (id) => ed.bounds(id);
const count = async () => (await ed.state()).layers[0].items.length;
const select = (id) => ed.select([id]);
/** The Reference point row of the dialog on top: the list's tooltip and name for a screen reader, and the sentence in sight under it. */
const refRow = () => page.evaluate(() => {
  const sel = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('select[aria-label="Reference point"]');
  const row = sel.closest('label.jdv-field');
  return { title: sel.getAttribute('title'), aria: sel.getAttribute('aria-label'), hint: row.querySelector('small')?.textContent ?? '', hintShown: (row.querySelector('small')?.getBoundingClientRect().height ?? 0) > 0, rowTitle: row.getAttribute('title') };
});

try {
  await pref({ smartGuides: false, snapPoints: false });
  const [a, b] = await ed.addRects([{ x: 1, y: 1, w: 3, h: 1 }, { x: 6, y: 1, w: 2, h: 2, fill: '#4a90e2' }]);
  await ed.settle();
  let st = await ed.state();

  // ------------------------------------------------------------------ the menu
  const top = await ed.menuItems('Object');
  check(top.find((i) => i.label === 'Transform')?.sub && top.find((i) => i.label === 'Transform').disabled, 'with nothing selected Object > Transform is greyed out');
  await ed.click([2, 1.5]);
  const items = await ed.menuItems('Object', 'Transform');
  check(items.map((i) => i.label).join('|') === 'Move…|Rotate…|Reflect…|Scale…|Shear…|Transform Again|Transform Each…', `Object > Transform lists ${items.map((i) => i.label).join(' | ')}`); // pass 2: Shear… and Transform Each… added (SHR, TEA-1)
  check(items.find((i) => i.label === 'Move…').keys === 'Ctrl+Shift+M' && items.find((i) => i.label === 'Transform Again').keys === 'Ctrl+D', 'Move… is Ctrl+Shift+M and Transform Again is Ctrl+D');
  st = await ed.state();
  check(st.selection.join() === a, 'a click selects the first rectangle');
  const again0 = (await ed.menuItems('Object', 'Transform')).find((i) => i.label === 'Transform Again');
  check(again0.disabled, 'Transform Again is greyed out until something has been moved or transformed');

  // ------------------------------------------------------------------ Move
  await page.keyboard.press('Control+Shift+M');
  await ed.waitDialog('MOVE');
  let d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && d.primary === 'OK', `Move has the buttons ${d.buttons.join(', ')} with OK as the main one`);
  check(['Horizontal', 'Vertical', 'Distance', 'Angle'].every((l) => d.text.includes(l)), 'Move asks Horizontal, Vertical, Distance and Angle');
  check(d.buttonsInView && /^(input|INPUT)|jdv-input/.test(d.focus), 'the buttons are in view and the first field has the keyboard');
  check((await field('Horizontal')) === '0"' && (await field('Vertical')) === '0"', 'the first time it starts from 0');
  await fill('Horizontal', '2');
  await fill('Vertical', '1/2');
  const dist = await field('Distance');
  const ang = await field('Angle');
  check(/^2\.0616"?$/.test(dist) && /^14\.04/.test(ang), `Distance and Angle follow: ${dist}, ${ang}`);
  await fill('Distance', '3');
  await fill('Angle', '90');
  check((await field('Horizontal')) === '0"' && (await field('Vertical')) === '3"', `...and the other way round: ${await field('Horizontal')}, ${await field('Vertical')}`);
  console.log('shots', await shotBoth(page, 'jdvector-move'));
  await fill('Horizontal', '2');
  await fill('Vertical', '1/2');
  let steps = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  st = await ed.state();
  check(nearBox(await bounds(a), [3, 1.5, 6, 2.5]) && st.steps === steps + 1 && st.undo === 'Move', `OK moves the selection 2 across and 1/2 up in ONE step, named Move: ${fmtBox(await bounds(a))}`);
  check(st.selection.join() === a && (await count()) === 2, 'the same rectangle stays selected, nothing was added');

  // Escape cancels; the numbers it started with are the last ones
  await open('object.move', 'MOVE');
  check((await field('Horizontal')) === '2"' && (await field('Vertical')) === '1/2"', 'Move starts from the last numbers used');
  steps = (await ed.state()).steps;
  await fill('Horizontal', '5');
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();
  check((await ed.state()).steps === steps && nearBox(await bounds(a), [3, 1.5, 6, 2.5]), 'Escape cancels: nothing moved');

  // Copy: the original stays, a copy is made and selected
  await open('object.move', 'MOVE');
  await fill('Distance', '3');
  await fill('Angle', '90');
  steps = (await ed.state()).steps;
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  const copy1 = st.selection[0];
  check(st.steps === steps + 1 && (await count()) === 3 && copy1 !== a && nearBox(await bounds(a), [3, 1.5, 6, 2.5]) && nearBox(await bounds(copy1), [3, 4.5, 6, 5.5]) && st.undo === 'Move', `Copy leaves the original and selects the copy 3 up, one step named Move: ${fmtBox(await bounds(copy1))}`);

  // Transform Again repeats it, copy and all, from the menu and from Ctrl+D
  steps = (await ed.state()).steps;
  await ed.menu('Object', 'object.transformAgain', 'Transform');
  st = await ed.state();
  const copy2 = st.selection[0];
  check(st.steps === steps + 1 && (await count()) === 4 && nearBox(await bounds(copy2), [3, 7.5, 6, 8.5]), `Transform Again from the menu makes the next copy 3 further up: ${fmtBox(await bounds(copy2))}`);
  await page.keyboard.press('Control+d');
  st = await ed.state();
  const copy3 = st.selection[0];
  check((await count()) === 5 && nearBox(await bounds(copy3), [3, 10.5, 6, 11.5]) && st.steps === steps + 2, `Ctrl+D again: the row goes on: ${fmtBox(await bounds(copy3))}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check((await count()) === 2, 'three Undo take the three copies away, one step each');

  // Enter is OK
  await select(a);
  await page.keyboard.press('Control+Shift+M');
  await ed.waitDialog('MOVE');
  await fill('Horizontal', '-1');
  await fill('Vertical', '0');
  await page.keyboard.press('Enter');
  await ed.waitNoDialog();
  check(nearBox(await bounds(a), [2, 1.5, 5, 2.5]), `Enter in a field is OK: ${fmtBox(await bounds(a))}`);

  // errors stay on the dialog's error line
  await page.keyboard.press('Control+Shift+M');
  await ed.waitDialog('MOVE');
  await fill('Horizontal', 'abc');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /horizontal distance must be a length/.test(d.error), `a bad number is refused in words and the dialog stays: "${d?.error}"`);
  await fill('Horizontal', '0');
  await fill('Vertical', '0');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /move of zero would not move anything/.test(d.error), `a move of nothing is refused: "${d?.error}"`);
  await page.keyboard.press('Escape');
  await ed.waitNoDialog();

  // ------------------------------------------------------------------ Rotate
  await select(a); // [2, 1.5, 5, 2.5]: 3 x 1, centre (3.5, 2)
  await open('object.rotate', 'ROTATE');
  d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && d.text.includes('Angle') && d.text.includes('Reference point'), 'Rotate asks the Angle and the Reference point');
  check((await field('Angle')) === '90°', `the first time it starts from a quarter turn: ${await field('Angle')}`);
  const refSel = ed.dialogInput('Reference point');
  check((await refSel.inputValue()) === 'c', 'the reference point starts as the Properties panel has it (centre)');
  let rr = await refRow();
  check(rr.title === null && rr.rowTitle === null && rr.aria === 'Reference point' && rr.hintShown && rr.hint === 'The point of the selection that stays where it is', `Rotate: the Reference point list has no tooltip repeating the sentence under it (${JSON.stringify(rr)})`);
  console.log('shots', await shotBoth(page, 'jdvector-rotate'));
  await fill('Angle', '90');
  steps = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await bounds(a), [3, 0.5, 4, 3.5]) && (await ed.state()).steps === steps + 1 && (await ed.state()).undo === 'Rotate', `90 degrees about the centre: a 3 x 1 bar stands up on the same centre, one step named Rotate: ${fmtBox(await bounds(a))}`);
  // about another point: bottom left
  await open('object.rotate', 'ROTATE');
  await ed.dialogInput('Reference point').selectOption('bl');
  await fill('Angle', '-90');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(nearBox(await bounds(a), [3, -0.5, 6, 0.5]), `-90 degrees about the bottom left: ${fmtBox(await bounds(a))}`);
  check((await page.evaluate(() => window.jdvector.app.refPoint)) === 'bl' && (await page.locator('.jdv-refpt[data-ref="bl"]').getAttribute('class')).includes('on'), 'the reference point chosen in the dialog is the Properties panel\'s now');
  await page.locator('.jdv-refpt[data-ref="c"]').click();
  // Transform Again repeats that exact turn (-90 degrees about the point (3, 1/2)) on what is selected now
  await page.keyboard.press('Control+d');
  check(nearBox(await bounds(a), [2, -2.5, 3, 0.5]), `Transform Again turns it by the same angle about the same point again: ${fmtBox(await bounds(a))}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  check(nearBox(await bounds(a), [2, 1.5, 5, 2.5]), `three Undo: back where it was ${fmtBox(await bounds(a))}`);
  // errors
  await open('object.rotate', 'ROTATE');
  await fill('Angle', 'x');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /angle must be a number of degrees/.test(d.error), `Rotate: a bad angle is refused in words: "${d?.error}"`);
  await fill('Angle', '360');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /would not turn anything/.test(d.error), `Rotate: a whole turn is refused: "${d?.error}"`);
  await fill('Angle', '45');
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  check((await count()) === 3 && st.selection[0] !== a, 'Rotate with Copy leaves the original and selects the rotated copy');
  await page.keyboard.press('Control+z');

  // ------------------------------------------------------------------ Scale
  await select(a);
  await open('object.scale', 'SCALE');
  d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && ['Uniform', 'Non-uniform', 'Scale', 'Horizontal', 'Vertical', 'Reference point', 'Scale strokes', 'Scale corners'].every((l) => d.text.includes(l)), 'Scale asks Uniform / Non-uniform, Reference point, Scale strokes and Scale corners');
  rr = await refRow();
  check(rr.title === null && rr.rowTitle === null && rr.aria === 'Reference point' && rr.hintShown && rr.hint === 'The point of the selection that stays where it is', `Scale: the same, no tooltip on the list (${JSON.stringify(rr)})`);
  const scaleHint = await page.evaluate(() => {
    const c = [...document.querySelectorAll('.jdv-shade')].at(-1).querySelector('label.jdv-chk input[type=checkbox]').closest('.jdv-choice');
    const small = c?.querySelector('small');
    return small ? { text: small.textContent, shown: small.getBoundingClientRect().height > 0, title: c.querySelector('label').title || '' } : null;
  });
  check(scaleHint && scaleHint.shown && scaleHint.text === 'Line weights grow and shrink with the shape when an object is scaled' && scaleHint.title === '', `Scale strokes has its sentence under it, the same words as in Preferences: "${scaleHint && scaleHint.text}"`);
  const uni = page.locator('.jdv-shade').last().locator('input[type=radio][value=uniform]');
  const odd = page.locator('.jdv-shade').last().locator('input[type=radio][value=odd]');
  check((await uni.isChecked()) && !(await odd.isChecked()), 'Uniform is chosen first');
  await fill('Horizontal', '200');
  check(await odd.isChecked(), 'typing in a Non-uniform field chooses Non-uniform');
  console.log('shots', await shotBoth(page, 'jdvector-scale'));
  await fill('Vertical', '300%');
  steps = (await ed.state()).steps;
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  // 3 x 1 about the centre (3.5, 2): 6 x 3 -> x 0.5..6.5, y 0.5..3.5
  check(nearBox(await bounds(a), [0.5, 0.5, 6.5, 3.5]) && (await ed.state()).steps === steps + 1 && (await ed.state()).undo === 'Scale', `200% across and 300% up about the centre, one step named Scale: ${fmtBox(await bounds(a))}`);
  await page.keyboard.press('Control+z');
  // uniform 50% about the top left; strokes
  await open('object.scale', 'SCALE');
  await ed.dialogInput('Reference point').selectOption('tl');
  await uni.check();
  await fill('Scale', '50');
  check(await uni.isChecked(), 'typing Scale chooses Uniform');
  const strokes = page.locator('.jdv-shade').last().locator('label.jdv-chk', { hasText: 'Scale strokes' }).locator('input[type=checkbox]');
  check((await strokes.isChecked()) === (await page.evaluate(() => window.jdvector.app.prefs.scaleStrokes)), 'Scale strokes starts as the preference has it');
  const wBefore = (await ed.item(a)).style.stroke.width;
  await strokes.check();
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  // top left of [2, 1.5, 5, 2.5] is (2, 2.5): 1.5 x 0.5 -> x 2..3.5, y 2..2.5
  check(nearBox(await bounds(a), [2, 2, 3.5, 2.5]), `50% about the top left: ${fmtBox(await bounds(a))}`);
  check(near((await ed.item(a)).style.stroke.width, wBefore / 2, 1e-9), 'with Scale strokes on, the line weight halves too');
  check((await page.evaluate(() => window.jdvector.app.prefs.scaleStrokes)) === true, 'the box is the preference: Scale strokes is on there too');
  await page.keyboard.press('Control+z');
  await open('object.scale', 'SCALE');
  await ed.dialogInput('Reference point').selectOption('c');
  await strokes.uncheck();
  await fill('Scale', '50');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check(near((await ed.item(a)).style.stroke.width, wBefore, 1e-9) && (await page.evaluate(() => window.jdvector.app.prefs.scaleStrokes)) === false, 'with Scale strokes off, the line weight stays (and the preference followed the box)');
  await page.keyboard.press('Control+z');
  await pref({ scaleStrokes: true });
  // errors
  await open('object.scale', 'SCALE');
  await fill('Scale', '100');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /100% would not change anything/.test(d.error), `Scale: 100% is refused: "${d?.error}"`);
  await fill('Scale', '0');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /scale must be a percentage above zero/.test(d.error), `Scale: 0% is refused in words: "${d?.error}"`);
  await fill('Scale', '0.0000001%');
  await ed.pressButton('OK');
  d = await ed.dialog();
  check(!!d && /flatten/.test(d.error), `a refusal by the command itself stays on the error line: "${d?.error}"`);
  await fill('Scale', '150');
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  check((await count()) === 3 && st.selection[0] !== a && nearBox(await bounds(st.selection[0]), [1.25, 1.25, 5.75, 2.75]), `Scale with Copy: 150% copy about the centre: ${fmtBox(await bounds(st.selection[0]))}`);
  await page.keyboard.press('Control+z');

  // ------------------------------------------------------------------ Reflect
  await select(b); // [6, 1, 8, 3]
  await ed.menu('Object', 'object.reflect', 'Transform');
  await ed.waitDialog('REFLECT');
  d = await ed.dialog();
  check(d.buttons.join() === 'OK,Copy,Cancel' && ['Horizontal axis', 'Vertical axis', 'Angle', 'Reference point'].every((l) => d.text.includes(l)), 'Reflect asks the axis (horizontal, vertical, angle) and the Reference point');
  check(await page.locator('.jdv-shade').last().locator('input[type=radio][value=v]').isChecked(), 'the vertical axis (left and right swap) is chosen first');
  rr = await refRow();
  check(rr.title === null && rr.rowTitle === null && rr.aria === 'Reference point' && rr.hintShown && rr.hint === 'The mirror line goes through this point of the selection', `Reflect: the sentence in sight is the only one - the tooltip that said the opposite is gone (${JSON.stringify(rr)})`);
  console.log('shots', await shotBoth(page, 'jdvector-reflect'));
  await page.locator('.jdv-shade').last().locator('input[type=radio][value=h]').check();
  await ed.dialogInput('Reference point').selectOption('b');
  steps = (await ed.state()).steps;
  await ed.pressButton('Copy');
  await ed.waitNoDialog();
  st = await ed.state();
  const mirrored = st.selection[0];
  // the horizontal axis through the bottom (y = 1): [6, 1, 8, 3] -> [6, -1, 8, 1]
  check(mirrored !== b && nearBox(await bounds(mirrored), [6, -1, 8, 1]) && nearBox(await bounds(b), [6, 1, 8, 3]) && st.steps === steps + 1, `a horizontal axis through the bottom, Copy: ${fmtBox(await bounds(mirrored))}`);
  await page.keyboard.press('Control+z');
  await select(a);
  await ed.menu('Object', 'object.reflect', 'Transform');
  await ed.waitDialog('REFLECT');
  await ed.dialogInput('Reference point').selectOption('c');
  await fill('Angle of the axis', '90');
  check(await page.locator('.jdv-shade').last().locator('input[type=radio][value=angle]').isChecked(), 'typing the angle chooses the Angle axis');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  // a mirror line at 90 degrees through the centre (3.5, 2) is a vertical line: the bar keeps its box
  check(nearBox(await bounds(a), [2, 1.5, 5, 2.5]), `an axis at 90 degrees is the vertical one: the bar keeps its box ${fmtBox(await bounds(a))}`);
  await ed.menu('Object', 'object.reflect', 'Transform');
  await ed.waitDialog('REFLECT');
  await fill('Angle of the axis', '45');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  // reflecting the 3 x 1 bar about a 45 degree line through its centre stands it up: 1 x 3 on the same centre
  check(nearBox(await bounds(a), [3, 0.5, 4, 3.5]) && (await ed.state()).undo === 'Reflect', `an axis at 45 degrees stands the bar up, one step named Reflect: ${fmtBox(await bounds(a))}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');

  // ------------------------------------------------------------------ one place for the whole selection; groups and several objects
  await ed.select([a, b]);
  await open('object.rotate', 'ROTATE');
  await fill('Angle', '180');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  // both rotate about the centre of the pair ([1+... the box of both is [2, 1, 8, 3] before; centre (5, 2)
  const ba = await bounds(a);
  const bb = await bounds(b);
  check(nearBox(ba, [5, 1.5, 8, 2.5]) && nearBox(bb, [2, 1, 4, 3]), `two objects turn as one about the centre of both: ${fmtBox(ba)} ${fmtBox(bb)}`);
  await page.keyboard.press('Control+z');
  check(nearBox(await bounds(a), [2, 1.5, 5, 2.5]) && nearBox(await bounds(b), [6, 1, 8, 3]), 'one Undo takes both back');
  noErrors(errors);
} finally {
  await ed.close();
}
