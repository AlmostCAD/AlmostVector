// Copy, Cut and Paste with the real keys and the real Edit menu, and the system clipboard (the fake desktop bridge's, e2e/helpers/fakehost.mjs):
// what Copy puts there (an SVG other programs read, with the exact objects inside it), what Paste takes (our own copies exactly, a live
// rectangle still a rectangle, SVG that another program put there as text or as an image/svg+xml, nothing at all), and what is said
// when there is nothing to paste or the clipboard cannot be written.
import { startEditor, check, noErrors, shotBoth, rect } from './helpers/editor.mjs';
import { importSVG } from '../src/core/io/svg-import.js';

const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const within = (a, b, eps = 1e-3) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps);
const fmt = (b) => `[${b.map((v) => Math.round(v * 10000) / 10000).join(', ')}]`;
const centreOf = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];

const CIRCLE = { type: 'path', name: 'Hole', shape: { kind: 'ellipse', cx: 7, cy: 3, rx: 1, ry: 1, rot: 0 }, style: { fill: { color: '#4ae27a' }, stroke: { color: '#222222', width: 1 / 72 } } };
// an SVG from another program: 4" x 2" with a blue bar, a half circle drawn with an arc command, and a text it cannot turn into a shape
const FOREIGN = `<svg xmlns="http://www.w3.org/2000/svg" width="4in" height="2in" viewBox="0 0 288 144">
  <rect x="36" y="36" width="144" height="72" fill="#3b82f6"/>
  <path d="M 200 100 A 36 36 0 0 1 272 100 Z" fill="#ef4444"/>
  <text x="10" y="20">Duct 4</text>
</svg>`;
const ONLY_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="5" height="5"><text x="1" y="1">hello</text></svg>';

const ed = await startEditor({ fakeHost: { files: {} } });
const { page, errors, host } = ed;

async function until(pred, what, ms = 6000, who = ed) {
  const t0 = Date.now();
  for (;;) {
    const st = await who.state();
    if (pred(st)) return st;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what} (steps ${st.steps}, undo ${st.undo}, items ${st.layers[0].items.length})`);
    await who.page.waitForTimeout(40);
  }
}
const waitHost = async (read, pred, what, ms = 6000) => {
  const t0 = Date.now();
  for (;;) {
    const v = await read();
    if (pred(v)) return v;
    if (Date.now() - t0 > ms) throw new Error(`FAIL: waited for ${what}: ${JSON.stringify(v).slice(0, 200)}`);
    await page.waitForTimeout(40);
  }
};
const items = async (who = ed) => (await who.state()).layers.flatMap((l) => l.items);
const quiet = (who = ed) => who.page.waitForFunction(() => !document.querySelector('.jdv-toast'), null, { timeout: 12000 });
const viewCenter = (who = ed) => who.page.evaluate(() => { const v = window.jdvector.app.view; return v.toDoc([v.w / 2, v.h / 2]); });
const selBox = (who = ed) => who.page.evaluate(() => window.jdvector.app.selectionBounds());
/** Waits until the copy has reached the system clipboard (the fake keeps it in the page). */
const clipboardHas = (re) => waitHost(() => host.clipboard(), (c) => re.test(c.text), 'the copy to reach the system clipboard');

try {
  // ═════════ the drawing: a red rectangle (live) and a green circle ═════════
  const [redId, greenId] = await ed.addItems([rect(1, 5, 2, 1.5, '#e2574a', { name: 'Plate' }), CIRCLE]);
  await ed.settle();
  let st = await ed.state();
  check(st.layers[0].items.length === 2 && !st.dirty, 'a red rectangle (a live shape) and a green circle');
  const red = await ed.item(redId);

  // ═════════ Copy ═════════
  await ed.click([2, 5.75]);
  check(same((await ed.state()).selection, [redId]), 'a click selects the rectangle');
  await page.keyboard.press('Control+c');
  const clip = await clipboardHas(/<svg\b/);
  check(clip.text === clip.svg && /^<\?xml/.test(clip.svg) && clip.svg.includes('<metadata id="jdvector-items">'), 'Ctrl+C puts an SVG on the system clipboard, as text and as an image/svg+xml, with the exact objects inside it');
  const seen = importSVG(clip.svg);
  check(seen.items.length === 1 && seen.warnings.length === 0 && seen.size.w > 2 && seen.size.w < 2.1, `any other program reads it as a drawing of one shape ${seen.size.w.toFixed(3)}" wide (the rectangle and the reach of its outline)`);
  check((await host.log()).some((c) => c.call === 'clipboardWrite' && c.svg === true), 'the desktop bridge was asked to write it');
  check((await ed.toasts()).length === 0 && (await ed.state()).steps === 1 && !(await ed.state()).dirty, 'copying says nothing and changes nothing (no undo step, nothing unsaved)');

  // ═════════ Paste ═════════
  await page.keyboard.press('Control+v');
  st = await until((s) => s.layers[0].items.length === 3, 'the pasted copy');
  const [pasted] = st.selection;
  check(st.selection.length === 1 && pasted !== redId && st.undo === 'Paste', 'Ctrl+V: a copy is added and selected; one undo step named Paste');
  const copy = await ed.item(pasted);
  check(copy.shape?.kind === 'rect' && copy.shape.w === 2 && copy.shape.h === 1.5 && copy.style.fill.color === '#e2574a' && copy.name === 'Plate', 'it is exact: still a live rectangle, 2" x 1 1/2", the same red, the same name');
  const centre = await viewCenter();
  check(within(centreOf(await selBox()), centre), `it lands with its middle at the middle of the window (${fmt(centre)})`);
  check(same(await ed.bounds(redId), red && [1, 5, 3, 6.5]), 'the original did not move');
  await page.keyboard.press('Control+z');
  st = await ed.state();
  check(st.layers[0].items.length === 2 && st.redo === 'Paste', 'one Ctrl+Z takes the pasted copy away; Redo says Paste');
  await page.keyboard.press('Control+Shift+z');
  check((await ed.state()).layers[0].items.length === 3, 'Ctrl+Shift+Z brings it back');
  await page.keyboard.press('Control+z');

  // Paste in Place
  await page.keyboard.press('Control+Shift+v');
  st = await until((s) => s.layers[0].items.length === 3, 'the copy pasted in place');
  check(within(await selBox(), [1, 5, 3, 6.5]) && st.undo === 'Paste', 'Ctrl+Shift+V: the copy lands exactly on the original: [1, 5, 3, 6.5]');
  await page.keyboard.press('Control+z');

  // the Edit menu says the same
  const edit = await ed.menuItems('Edit');
  check(edit.find((i) => i.label === 'Paste')?.disabled === false && edit.find((i) => i.label === 'Paste in Place')?.disabled === false, 'Edit > Paste and Paste in Place are available (what is on the system clipboard is only known when you paste)');
  await ed.menu('Edit', 'edit.paste');
  st = await until((s) => s.layers[0].items.length === 3, 'Edit > Paste');
  check(st.undo === 'Paste', 'Edit > Paste does the same as Ctrl+V');
  await page.keyboard.press('Control+z');

  // ═════════ Several objects, a group ═════════
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+c');
  const both = await clipboardHas(/<svg\b/);
  check(importSVG(both.svg).items.length === 2, 'Ctrl+A, Ctrl+C: both objects are on the clipboard');
  const spread = [(await ed.bounds(greenId))[0] - (await ed.bounds(redId))[0], (await ed.bounds(greenId))[1] - (await ed.bounds(redId))[1]];
  await page.keyboard.press('Control+v');
  st = await until((s) => s.layers[0].items.length === 4, 'both copies');
  check(st.selection.length === 2 && st.undo === 'Paste', 'Ctrl+V pastes both, as one undo step');
  const [r2, g2] = st.selection;
  const spread2 = [(await ed.bounds(g2))[0] - (await ed.bounds(r2))[0], (await ed.bounds(g2))[1] - (await ed.bounds(r2))[1]];
  check(within(spread2, spread) && within(centreOf(await selBox()), centre), `they keep their places relative to each other (${fmt(spread)}) and the pair is centred on the window`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+g'); // group both
  st = await until((s) => s.layers[0].items.length === 1 && s.layers[0].items[0].type === 'group', 'the group');
  await page.keyboard.press('Control+c');
  await clipboardHas(/<g\b/);
  await page.keyboard.press('Control+v');
  st = await until((s) => s.layers[0].items.length === 2, 'the pasted group');
  const pastedGroup = await ed.item(st.selection[0]);
  check(pastedGroup.type === 'group' && pastedGroup.items.length === 2 && pastedGroup.items[0].shape?.kind === 'rect', 'a group is pasted as a group of the same two objects, the rectangle still live');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z'); // the group
  check((await ed.state()).layers[0].items.length === 2, 'two undos: the pasted group and the grouping are both gone');

  // ═════════ Cut ═════════
  await ed.click([7, 3]);
  check(same((await ed.state()).selection, [greenId]), 'a click selects the circle');
  await page.keyboard.press('Control+x');
  st = await until((s) => s.layers[0].items.length === 1, 'the cut');
  const cutClip = await clipboardHas(/<svg\b/);
  check(importSVG(cutClip.svg).items.length === 1 && !(await items()).some((i) => i.id === greenId) && st.steps === 2, 'Ctrl+X: the circle is gone from the drawing, in one undo step, and on the clipboard');
  await page.keyboard.press('Control+v');
  st = await until((s) => s.layers[0].items.length === 2, 'the circle pasted back');
  const back = await ed.item(st.selection[0]);
  check(back.shape?.kind === 'ellipse' && back.shape.rx === 1 && back.name === 'Hole', 'Ctrl+V brings the circle back exactly: still a live circle of radius 1 called Hole');
  check(within(centreOf(await selBox()), centre), 'in the middle of the window');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z'); // the paste, then the cut
  check((await ed.state()).layers[0].items.length === 2 && (await ed.state()).steps === 1 && same(await ed.bounds(greenId), [6, 2, 8, 4]), 'two undos: the paste and the cut are undone, the circle is back where it was');

  // ═════════ another window: the same system clipboard ═════════
  await ed.click([2, 5.75]);
  await page.keyboard.press('Control+c');
  const shared = await clipboardHas(/<svg\b/);
  const ed2 = await ed.another();
  await ed2.host.setClipboard(shared); // the system clipboard is shared by every window
  await ed2.page.keyboard.press('Control+v');
  const st2 = await until((s) => s.layers[0].items.length === 1, 'the paste in the second window', 6000, ed2);
  const other = await ed2.item(st2.selection[0]);
  check(other.shape?.kind === 'rect' && other.name === 'Plate' && other.style.fill.color === '#e2574a' && st2.undo === 'Paste', 'a second window pastes it exactly too: a live rectangle called Plate');
  await ed2.page.keyboard.press('Control+z');
  await ed2.page.keyboard.press('Control+Shift+v');
  await until((s) => s.layers[0].items.length === 1, 'the paste in place in the second window', 6000, ed2);
  check(within(await selBox(ed2), [1, 5, 3, 6.5]), 'and Paste in Place puts it at the same coordinates there: [1, 5, 3, 6.5]');

  // ═════════ nothing to paste (a window of its own: nothing copied, an empty system clipboard) ═════════
  const ed3 = await ed.another();
  await ed3.page.keyboard.press('Control+v');
  const t3 = await (async () => {
    const t0 = Date.now();
    for (;;) {
      const t = (await ed3.toasts()).find((x) => x.kind.includes('warn'));
      if (t) return t;
      if (Date.now() - t0 > 4000) throw new Error('FAIL: no message');
      await ed3.page.waitForTimeout(30);
    }
  })();
  check(t3.text === 'There is nothing to paste. Copy or cut something first', `with nothing to paste: "${t3.text}" (a warning)`);
  check((await ed3.state()).steps === 0 && (await ed3.state()).layers[0].items.length === 0, 'and nothing changes');
  await ed3.host.setClipboard({ text: 'dinner at 6' });
  await quiet(ed3);
  await ed3.page.keyboard.press('Control+Shift+v');
  await ed3.page.waitForFunction(() => [...document.querySelectorAll('.jdv-toast.warn')].some((t) => t.textContent === 'The clipboard holds text, not a drawing'), null, { timeout: 4000 });
  check((await ed3.state()).layers[0].items.length === 0 && (await ed3.state()).steps === 0, 'other words on the clipboard are no drawing: "The clipboard holds text, not a drawing" as a warning, nothing is pasted, Paste in Place included');

  // ═════════ SVG from another program ═════════
  await host.setClipboard({ text: FOREIGN });
  await quiet();
  const before = await ed.state();
  await page.keyboard.press('Control+v');
  await ed.waitDialog('Pasted with warnings');
  st = await ed.state();
  const dlg = await ed.dialog();
  check(st.steps === before.steps + 1 && st.layers[0].items.length === before.layers[0].items.length + 2 && st.undo === 'Paste', 'SVG source as text: two shapes are added at once, one undo step named Paste (the drawing is changed before the list of problems is shown)');
  check(/The drawing on the clipboard was pasted, but:/.test(dlg.text) && /Warning: /.test(dlg.text) && /text/i.test(dlg.text) && same(dlg.buttons, ['OK']), `what was left out is listed: "${dlg.text.replace(/\s+/g, ' ').trim().slice(0, 160)}"`);
  await shotBoth(page, 'jdvector-clipboard-warnings');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  const paths = (await ed.paths()).slice(-2);
  check(paths.some((p) => p.subpaths.some((sp) => sp.segs.some((s) => s.k === 'A'))), 'the arc in it stayed a true arc');
  const fb = await selBox();
  check(within(centreOf(fb), centre) && Math.abs(fb[2] - fb[0] - 3.2778) < 0.01, `both land with their middle at the middle of the window (${fmt(fb)})`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+Shift+v');
  await ed.waitDialog('Pasted with warnings');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  const inPlace = await selBox();
  check(within([inPlace[0], inPlace[1]], [0.5, 7]), `Paste in Place: the page's top left is the artboard's top left, so the bar starts at (0.5, 7) (${fmt(inPlace)})`);
  await page.keyboard.press('Control+z');
  // the same drawing as an image/svg+xml (what a browser or a drawing program puts there)
  await host.setClipboard({ svg: FOREIGN });
  await page.keyboard.press('Control+v');
  await ed.waitDialog('Pasted with warnings');
  await ed.pressButton('OK');
  await ed.waitNoDialog();
  check((await ed.state()).layers[0].items.length === before.layers[0].items.length + 2, 'as an image/svg+xml it is pasted the same way');
  await page.keyboard.press('Control+z');
  await quiet();

  // an SVG with nothing to draw: an error, and not the window's own copy instead
  await host.setClipboard({ text: ONLY_TEXT });
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => [...document.querySelectorAll('.jdv-toast.error')].some((t) => /^Could not paste: /.test(t.textContent)), null, { timeout: 4000 });
  check((await ed.state()).steps === before.steps && (await ed.dialogCount()) === 0, 'an SVG that holds nothing this program draws: "Could not paste: ..." as an error, and nothing is pasted');
  await quiet();

  // words copied in another program: not a drawing, and this window's own earlier copy is NOT pasted in their place
  await ed.click([2, 5.75]);
  await page.keyboard.press('Control+c');
  await clipboardHas(/jdvector-items/);
  await host.setClipboard({ text: 'dinner at 6' });
  await quiet();
  const stepsNow = (await ed.state()).steps;
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => [...document.querySelectorAll('.jdv-toast.warn')].some((t) => t.textContent === 'The clipboard holds text, not a drawing'), null, { timeout: 4000 });
  check((await ed.state()).steps === stepsNow && (await ed.state()).layers[0].items.length === before.layers[0].items.length, 'words on the system clipboard: one warning, "The clipboard holds text, not a drawing", and nothing is pasted (not the rectangle this window copied before either)');
  await quiet();
  await page.keyboard.press('Control+Shift+v');
  await page.waitForFunction(() => [...document.querySelectorAll('.jdv-toast.warn')].some((t) => t.textContent === 'The clipboard holds text, not a drawing'), null, { timeout: 4000 });
  check((await ed.state()).steps === stepsNow, 'Paste in Place says the same and pastes nothing');
  await quiet();

  // ═════════ the system clipboard that cannot be written ═════════
  await host.setClipboard({ text: FOREIGN });
  await page.evaluate(() => { window.jdvector.app.host.clipboardWrite = async () => { throw new Error('Access denied'); }; }); // the app holds its own copy of the bridge's methods
  await ed.click([2, 5.75]);
  await page.keyboard.press('Control+c');
  const w = await (async () => {
    const t0 = Date.now();
    for (;;) {
      const t = (await ed.toasts()).find((x) => x.kind.includes('warn'));
      if (t) return t;
      if (Date.now() - t0 > 4000) throw new Error('FAIL: no message');
      await page.waitForTimeout(30);
    }
  })();
  check(w.text === 'Copied inside AlmostVector only: the system clipboard could not be written (Access denied)', `a clipboard that cannot be written: "${w.text}" (a warning)`);
  await page.keyboard.press('Control+v');
  st = await until((s) => s.layers[0].items.length === before.layers[0].items.length + 1, 'the copy pasted inside the program');
  check((await ed.item(st.selection[0])).shape?.kind === 'rect' && (await ed.dialogCount()) === 0, 'the copy still works inside the program: the rectangle is pasted, not the older SVG that is still on the system clipboard');

  noErrors(errors);
} finally {
  await ed.close();
}
