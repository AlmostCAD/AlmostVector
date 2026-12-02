// BUG 18 (missing shortcut, and the hint does not tell) - with the Selection tool, Ctrl+click does not act as a temporary Direct Selection (ST-30, CM-8).
// Repro: a path with corners, Selection tool (V). Hold Ctrl and click one of its corner anchors.
// Wrong now: the whole path is picked like a plain click (no anchor is selected) and the status hint under the tool never mentions Ctrl.
// Correct: Ctrl+click selects that anchor alone (Direct Selection for as long as Ctrl is held), and the status hint says "Ctrl ..." so a person can find it.
// Run: node e2e/qa/bug_18.mjs   Exit 0 = fixed, 1 = still broken.
import { startEditor, poly } from '../helpers/editor.mjs';

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page } = ed;
  const [id] = await ed.addItems([poly([[3, 3], [7, 3], [7, 6], [3, 6]], { closed: true, fill: '#e2574a' })]); await ed.settle();
  await page.keyboard.press('v'); await page.keyboard.press('Control+Shift+a'); await ed.frames();
  await ed.moveTo([12, 3]); await ed.frames();
  const hint = await page.evaluate(() => window.jdvector.app.hint);
  await ed.click([7, 3], { ctrl: true }); await ed.frames();
  const sel = await page.evaluate(() => { const s = window.jdvector.session.selection; return { items: [...s.items], anchors: JSON.parse(JSON.stringify(s.anchors || {})) }; });
  const n = Object.values(sel.anchors).reduce((a, l) => a + l.length, 0);
  console.log(`hint "${hint}"; after Ctrl+click on a corner: items ${sel.items}, anchors selected ${n}`);
  if (n === 0) failed = `Ctrl+click on a corner anchor selected no anchor (items ${sel.items})`;
  else if (!/ctrl/i.test(hint)) failed = `Ctrl+click works but the hint "${hint}" does not name Ctrl`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 18): ${failed}`); process.exit(1); }
console.log('PASS (bug 18)');
process.exit(0);
