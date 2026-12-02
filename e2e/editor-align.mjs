// The Align panel with the real mouse: the six Align buttons, the six Distribute buttons and the two Spacing buttons, with Align To
// Selection / Artboard / Key Object and the Gap field. A button that cannot do anything with what is selected is greyed out; every
// press is ONE undo step named for what it did.
import { startEditor, check, noErrors, shotBoth, nearBox, fmtBox } from './helpers/editor.mjs';

const ed = await startEditor();
const { page, errors } = ed;
const tol = 1e-9;
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const steps = async () => (await ed.state()).steps;
const btn = (label) => page.locator(`.jdv-align button[aria-label="${label}"]`);
const press = async (label) => {
  await btn(label).click();
};
/** Which of the fourteen buttons are on, by label. */
const enabled = () => page.evaluate(() => [...document.querySelectorAll('.jdv-align button[data-kind]')].filter((b) => !b.disabled).map((b) => b.getAttribute('aria-label')));
const allLabels = () => page.evaluate(() => [...document.querySelectorAll('.jdv-align button[data-kind]')].map((b) => b.getAttribute('aria-label')));
const note = () => page.locator('.jdv-align .jdv-note').innerText();
const gap = page.locator('.jdv-align input[aria-label="Gap"]');
const alignTo = (v) => page.selectOption('.jdv-align select[aria-label="Align To"]', v);

try {
  const [r1, r2, r3, r4] = await ed.addRects([
    { x: 1, y: 1, w: 1, h: 1, fill: '#e2574a' }, //       [1, 1, 2, 2]
    { x: 3.5, y: 3, w: 2, h: 1, fill: '#4ae27a' }, //     [3.5, 3, 5.5, 4]
    { x: 8, y: 5.5, w: 1.5, h: 2, fill: '#4a90e2' }, //   [8, 5.5, 9.5, 7.5]
    { x: 5, y: 6, w: 1, h: 1, fill: '#d6a21e' }, //       [5, 6, 6, 7]
  ]);
  await ed.settle();
  const home = {};
  for (const [k, id] of Object.entries({ r1, r2, r3, r4 })) home[k] = await ed.bounds(id);

  // ═════════ what is greyed out ═════════
  const labels = await allLabels();
  check(labels.length === 14, `fourteen buttons: ${labels.length}`);
  check(same(labels.slice(0, 6), ['Align Left', 'Align Horizontal Centers', 'Align Right', 'Align Top', 'Align Vertical Centers', 'Align Bottom']), 'six Align buttons, named in words');
  check((await enabled()).length === 0, 'with nothing selected every button is switched off');
  check((await note()) === 'Objects are lined up with each other.', 'the note says what Align To does');
  await ed.select([r1]);
  check((await enabled()).length === 0, 'with one object, Align To Selection has nothing to align it to: all off');
  await ed.select([r1, r2]);
  let on = await enabled();
  check(on.length === 6 && on.every((l) => l.startsWith('Align')), 'two objects: the six Align buttons are on, Distribute is off');
  await ed.select([r1, r2, r3]);
  on = await enabled();
  check(on.length === 14, `three objects: all fourteen are on (${on.length})`);
  await ed.select([r1, r2]);
  await gap.fill('1/2');
  on = await enabled();
  check(on.length === 8 && on.includes('Distribute Horizontal Spacing') && on.includes('Distribute Vertical Spacing') && !on.includes('Distribute Left Edges'), 'two objects and a Gap typed: the two Spacing buttons are on as well');
  await gap.fill('');

  // ═════════ Align To Selection ═════════
  await ed.select([r1, r2]);
  const s0 = await steps();
  const cases = [
    ['Align Left', 'Align left', (b) => [1, b[1], 1 + (b[2] - b[0]), b[3]], r2],
    ['Align Horizontal Centers', 'Align horizontal centers', (b) => { const c = (1 + 5.5) / 2; const w = b[2] - b[0]; return [c - w / 2, b[1], c + w / 2, b[3]]; }, r1],
    ['Align Right', 'Align right', (b) => [5.5 - (b[2] - b[0]), b[1], 5.5, b[3]], r1],
    ['Align Top', 'Align top', (b) => [b[0], 4 - (b[3] - b[1]), b[2], 4], r1],
    ['Align Vertical Centers', 'Align vertical centers', (b) => { const c = (1 + 4) / 2; const h = b[3] - b[1]; return [b[0], c - h / 2, b[2], c + h / 2]; }, r1],
    ['Align Bottom', 'Align bottom', (b) => [b[0], 1, b[2], 1 + (b[3] - b[1])], r2],
  ];
  for (const [label, undo, expect, mover] of cases) {
    await press(label);
    const st = await ed.state();
    check(nearBox(await ed.bounds(mover), expect(home[mover === r1 ? 'r1' : 'r2']), tol) && st.undo === undo && st.steps === s0 + 1, `${label}: ${fmtBox(await ed.bounds(mover))}, one undo step named ${undo}`);
    await page.keyboard.press('Control+z');
  }
  check(nearBox(await ed.bounds(r1), home.r1) && nearBox(await ed.bounds(r2), home.r2) && (await steps()) === s0, 'six presses, six undos: everything is where it was');

  // ═════════ Distribute (three objects) ═════════
  await ed.select([r1, r2, r3]);
  const d0 = await steps();
  const dist = [
    ['Distribute Left Edges', 'Distribute left edges', [4.5, 3, 6.5, 4]],
    ['Distribute Horizontal Centers', 'Distribute horizontal centers', [4.125, 3, 6.125, 4]],
    ['Distribute Right Edges', 'Distribute right edges', [3.75, 3, 5.75, 4]],
    ['Distribute Top Edges', 'Distribute top edges', [3.5, 3.75, 5.5, 4.75]],
    ['Distribute Vertical Centers', 'Distribute vertical centers', [3.5, 3.5, 5.5, 4.5]],
    ['Distribute Bottom Edges', 'Distribute bottom edges', [3.5, 3.25, 5.5, 4.25]],
    ['Distribute Horizontal Spacing', 'Distribute horizontal spacing', [4, 3, 6, 4]],
    ['Distribute Vertical Spacing', 'Distribute vertical spacing', [3.5, 3.25, 5.5, 4.25]],
  ];
  for (const [label, undo, expect] of dist) {
    await press(label);
    const st = await ed.state();
    const moved = await ed.bounds(r2);
    check(nearBox(moved, expect, tol) && st.undo === undo && st.steps === d0 + 1, `${label}: the middle one goes to ${fmtBox(moved)}, one undo step named ${undo}`);
    await page.keyboard.press('Control+z');
  }
  // the first and last object stay put for the edge cases
  await press('Distribute Left Edges');
  check(nearBox(await ed.bounds(r1), home.r1) && nearBox(await ed.bounds(r3), home.r3), 'the outer two objects stay where they are');
  await page.keyboard.press('Control+z');

  // ═════════ the Gap ═════════
  await gap.fill('1/2');
  await press('Distribute Horizontal Spacing');
  check(nearBox(await ed.bounds(r1), [1, 1, 2, 2], tol) && nearBox(await ed.bounds(r2), [2.5, 3, 4.5, 4], tol) && nearBox(await ed.bounds(r3), [5, 5.5, 6.5, 7.5], tol), `a Gap of 1/2": the objects stand 1/2" apart, from the left-most one: ${fmtBox(await ed.bounds(r2))}`);
  check((await ed.state()).undo === 'Distribute horizontal spacing', 'one undo step');
  await page.keyboard.press('Control+z');
  await gap.fill('1.5in');
  await press('Distribute Vertical Spacing');
  check(nearBox(await ed.bounds(r1), [1, 1, 2, 2], tol) && nearBox(await ed.bounds(r2), [3.5, 3.5, 5.5, 4.5], tol) && nearBox(await ed.bounds(r3), [8, 6, 9.5, 8], tol), `a Gap of 1.5in works for the vertical spacing too: ${fmtBox(await ed.bounds(r3))}`);
  await page.keyboard.press('Control+z');
  const before = await steps();
  await gap.fill('abc');
  await press('Distribute Horizontal Spacing');
  const toasts = await ed.toasts();
  check((await steps()) === before && toasts.some((t) => t.text === '"abc" is not a length of zero or more' && t.kind.includes('error')), `a Gap that is not a length is refused with a message: ${toasts.at(-1)?.text}`);
  await gap.fill('-1');
  await press('Distribute Horizontal Spacing');
  check((await steps()) === before, 'a negative Gap is refused too');
  await gap.fill('20000');
  await press('Distribute Horizontal Spacing');
  const huge = await ed.toasts();
  check((await steps()) === before && huge.some((t) => /^"20000" is too large: lengths go up to .+ either way$/.test(t.text) && t.kind.includes('error')), `a Gap beyond the 10,000" every length stops at is refused in words, once: ${huge.at(-1)?.text}`);
  await gap.fill('');
  await ed.select([r1, r2]);
  check(!(await enabled()).includes('Distribute Horizontal Spacing'), 'with two objects and no Gap the Spacing buttons are off again');

  // ═════════ Align To Artboard ═════════
  await ed.select([r1]);
  await alignTo('artboard');
  check((await note()) === 'Objects are lined up on the artboard.' && (await enabled()).filter((l) => l.startsWith('Align')).length === 6, 'Artboard: one object is enough, the six Align buttons are on');
  check(!(await enabled()).some((l) => l.startsWith('Distribute')), 'and Distribute needs three');
  const ab = (await ed.state()).artboard;
  await press('Align Left');
  check(near0((await ed.bounds(r1))[0], ab.x), 'Align Left on the artboard: the left edge is on the left edge of the artboard');
  await press('Align Top');
  check(near0((await ed.bounds(r1))[3], ab.y + ab.h), 'Align Top: the top edge is on the top of the artboard');
  await press('Align Right');
  check(near0((await ed.bounds(r1))[2], ab.x + ab.w), 'Align Right: on the right edge');
  await press('Align Bottom');
  check(near0((await ed.bounds(r1))[1], ab.y), 'Align Bottom: on the bottom edge');
  await press('Align Horizontal Centers');
  await press('Align Vertical Centers');
  const bb = await ed.bounds(r1);
  check(near0((bb[0] + bb[2]) / 2, ab.x + ab.w / 2) && near0((bb[1] + bb[3]) / 2, ab.y + ab.h / 2), 'both centers: the object is in the middle of the artboard');
  for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z');
  check(nearBox(await ed.bounds(r1), home.r1, tol), 'six undos');
  await ed.select([r1, r2, r3]);
  await press('Distribute Horizontal Spacing');
  const x1 = await ed.bounds(r1);
  const x2 = await ed.bounds(r2);
  const x3 = await ed.bounds(r3);
  check(near0(x1[0], ab.x) && near0(x3[2], ab.x + ab.w) && near0(x2[0] - x1[2], x3[0] - x2[2]), 'Distribute Spacing on the artboard: from its left edge to its right edge, equal gaps');
  await page.keyboard.press('Control+z');

  // ═════════ Align To Key Object ═════════
  await alignTo('key');
  await ed.select([r1, r2]);
  check((await enabled()).length === 0 && /Select two or more objects, then click the one that must stay where it is\./.test(await note()), 'Key Object: nothing works until the key object is picked, and the note says how');
  await ed.click([4.5, 3.5]); // one of the selected ones: the key
  const key = await page.evaluate(() => window.jdvector.app.alignKey);
  check(key === r2 && same((await ed.state()).selection.slice().sort(), [r1, r2].sort()), 'a click on one of the selected objects makes it the key object, the selection stays');
  check(/^Key object: Rectangle\. It stays where it is\.$/.test(await note()), `the note names it: "${await note()}"`);
  check((await enabled()).filter((l) => l.startsWith('Align')).length === 6 && !(await enabled()).some((l) => l.startsWith('Distribute')), 'the Align buttons are on, Distribute is off (it needs the Gap)');
  await ed.frames();
  console.log('shots', await shotBoth(page, 'jdvector-editor-align'));
  await press('Align Left');
  check(nearBox(await ed.bounds(r2), home.r2, tol) && nearBox(await ed.bounds(r1), [3.5, 1, 4.5, 2], tol), 'Align Left to the key object: it stays, the other lines up with it');
  check((await ed.state()).undo === 'Align left', 'one undo step named Align left');
  await page.keyboard.press('Control+z');
  await gap.fill('1/4');
  check((await enabled()).filter((l) => l.startsWith('Distribute')).length === 2, 'with a Gap typed the two Spacing buttons are on');
  await press('Distribute Horizontal Spacing');
  const k1 = await ed.bounds(r1);
  const k2 = await ed.bounds(r2);
  check(nearBox(k2, home.r2, tol) && near0(k2[0] - k1[2], 0.25), `Spacing to the key object: it stays, the other stands 1/4" away (${fmtBox(k1)})`);
  await page.keyboard.press('Control+z');
  await gap.fill('');
  // the key object must be among the selected ones
  await ed.select([r3, r4]);
  check((await enabled()).length === 0, 'a selection without the key object: everything is off again');
  await alignTo('selection');
  check((await page.evaluate(() => window.jdvector.app.alignKey)) === null, 'back to Selection forgets the key object');
  noErrors(errors);
} finally {
  await ed.close();
}

function near0(a, b) {
  return Math.abs(a - b) <= 1e-9;
}
