// BUG 1 (annoyance) - a DXF whose geometry is far from the origin opens to an unusable view.
// Repro: File > Open a DXF with a 10" x 6" part drawn at x 1520..1530, y 3040..3046 (inches), then View > Fit Artboard in Window (Ctrl+0).
// Wrong now: the artboard is stretched from (0, 0) to the part (1530" x 3046"), Fit shows it at 3 %: the whole part is a 21 x 13 px speck in a
//   blank window, and there is no "fit to what is drawn" command to find it again.
// Correct: after opening and fitting, the part is drawn at a usable size (here: at least 60 px along its long side), by placing the artboard
//   around the drawing (as a drawing with negative coordinates already gets) or by a Fit-All command that Ctrl+0 / the open applies.
// Run: node e2e/qa/bug_1.mjs   (needs dist/ built: node build.mjs)   Exit 0 = fixed, 1 = still broken.
import { startEditor } from '../helpers/editor.mjs';

const dxf = [
  '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', '1', '0', 'ENDSEC',
  '0', 'SECTION', '2', 'ENTITIES',
  '0', 'LWPOLYLINE', '8', 'CUT', '90', '4', '70', '1', '10', '1520', '20', '3040', '10', '1530', '20', '3040', '10', '1530', '20', '3046', '10', '1520', '20', '3046',
  '0', 'CIRCLE', '8', 'CUT', '10', '1525', '20', '3043', '40', '1',
  '0', 'ENDSEC', '0', 'EOF', '',
].join('\n');

const ed = await startEditor({ fakeHost: {} });
let failed = null;
try {
  const { page, host } = ed;
  await host.putFile('C:\\In\\far.dxf', dxf);
  await host.next({ open: ['C:\\In\\far.dxf'] });
  await ed.menu('File', 'file.open');
  for (let i = 0; i < 60; i++) { const d = await ed.dialog(); if (d && d.buttons.includes('OK') && !/Unsaved/.test(d.title)) await ed.pressButton('OK'); else if (d && d.title === 'Unsaved changes') await ed.pressButton("Don't Save"); const n = await page.evaluate(() => window.jdvector.session.doc.layers.reduce((a, l) => a + l.items.length, 0)); if (n >= 2) break; await new Promise((r) => setTimeout(r, 100)); }
  await page.keyboard.press('Control+0');
  await ed.frames();
  const r = await page.evaluate(() => {
    const a = window.jdvector.app;
    const ids = window.jdvector.session.doc.layers.flatMap((l) => l.items.map((i) => i.id));
    const b = a.selectionBounds(ids); // [minx, miny, maxx, maxy] in inches
    const [x0, y0] = a.view.toScreen([b[0], b[1]]); const [x1, y1] = a.view.toScreen([b[2], b[3]]);
    return { items: ids.length, bounds: b, px: [Math.abs(x1 - x0), Math.abs(y1 - y0)], zoom: a.view.zoom, artboard: window.jdvector.session.doc.artboards[0] };
  });
  const long = Math.max(...r.px);
  console.log(`items ${r.items}; drawing ${r.bounds.map((v) => Math.round(v * 100) / 100)}; artboard ${JSON.stringify(r.artboard)}; zoom ${(r.zoom * 100).toFixed(1)} %; the part is ${r.px.map((v) => v.toFixed(1)).join(' x ')} px on screen after Ctrl+0`);
  if (r.items < 2) failed = 'the DXF did not open (setup problem)';
  else if (!(long >= 60)) failed = `after opening and fitting, the part is only ${long.toFixed(1)} px long on screen (need at least 60)`;
} catch (e) { failed = `script error: ${e && e.message}`; }
await ed.close();
if (failed) { console.log(`FAIL (bug 1): ${failed}`); process.exit(1); }
console.log('PASS (bug 1)');
process.exit(0);
