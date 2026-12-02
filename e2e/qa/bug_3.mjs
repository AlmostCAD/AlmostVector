// BUG 3 (annoyance) - a lone Pen point (a click, or a click-drag) followed by Escape leaves junk behind.
// Repro: new drawing, nothing unsaved. Pen tool (P), click once on the artboard (or press and drag once), press Escape.
// Wrong now: no path is left on the artboard, but the document is marked unsaved and the undo list has steps ("Start path", "Move handle", "Delete");
//   Undo brings back an invisible one-point path (status bar: "1 path"). It stays in the drawing: Select All selects it, the Layers panel lists
//   it, a later Group / Pathfinder / Compound includes it. (Exports leave it out.) A second Undo removes it again.
// Correct: the program already throws the lone point away on Escape, so it should leave no trace - no undo step, the drawing still "saved".
//   (The complaint here is the undo noise, the false unsaved mark and the
//   invisible path that Undo brings back - not the removal.)
// Run: node e2e/qa/bug_3.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
const problems = [];
try {
  const { page } = ed;
  await ed.settle();
  for (const how of ['click', 'drag']) {
    await page.keyboard.press('v'); await ed.frames();
    await page.keyboard.press('Control+n').catch(() => {});
    await ed.waitDialog('NEW DOCUMENT'); await ed.pressButton('Create'); await ed.waitNoDialog().catch(() => {});
    for (let i = 0; i < 2; i++) { const d = await ed.dialog(); if (d && d.title === 'Unsaved changes') await ed.pressButton("Don't Save"); }
    await ed.waitNoDialog().catch(() => {});
    await ed.settle();
    await page.keyboard.press('p'); await ed.frames();
    if (how === 'click') await ed.click([4, 4]); else await ed.drag([4, 4], [5, 4.5]);
    await ed.frames();
    await page.keyboard.press('Escape'); await ed.frames();
    const s = await ed.state();
    const paths = (await ed.paths()).length;
    console.log(`lone Pen ${how} then Escape: paths ${paths}, undo steps ${s.steps}, undo label ${JSON.stringify(s.undo)}, unsaved ${s.dirty}`);
    // Either answer is consistent: the lone point is thrown away AND leaves no trace, or it is kept as an edit (a stray point).
    if (paths === 0 && (s.undo !== null || s.dirty)) problems.push(`${how}: nothing was drawn, yet the drawing is ${s.dirty ? 'marked unsaved' : 'clean'} and Undo offers ${JSON.stringify(s.undo)}`);
    else if (paths > 0 && !(s.dirty && s.undo !== null)) problems.push(`${how}: a path is left (${paths}) but the drawing is not marked unsaved / Undo has nothing to offer`);
    if (paths === 0 && s.undo !== null) {
      await page.keyboard.press('Control+z'); await ed.frames();
      const after = await ed.paths();
      const lone = after.filter((p) => p.subpaths.every((sp) => !sp.segs.length)).length;
      console.log(`  after one Undo: ${after.length} path(s), ${lone} of them with no segment at all`);
      if (lone) problems.push(`${how}: one Undo brings back an invisible one-point path`);
    }
  }
} catch (e) { problems.push(`script error: ${e && e.message}`); }
await ed.close();
if (problems.length) { console.log(`FAIL (bug 3): ${problems.join(' ; ')}`); process.exit(1); }
console.log('PASS (bug 3)');
process.exit(0);
