// src/app/clipboard.js: Copy and Cut put SVG on the system clipboard (with the exact items inside it), Paste reads ours first, then any other
// SVG, then what the window itself copied. Two App objects sharing one fake clipboard are two windows. The drawing the browser flow checks with
// the real keyboard is e2e/editor-clipboard.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { createClipboard, clipboardSvg, itemsFromClipboardSvg, CLIP_ID } from '../src/app/clipboard.js';
import { createDoc, makeShapePath, makePath } from '../src/core/doc/model.js';
import { importSVG } from '../src/core/io/svg-import.js';

const style = { fill: { color: '#cc0000', opacity: 1 }, stroke: { color: '#000000', width: 1 / 72, opacity: 1 }, opacity: 1 };
const rectItem = (cx, cy, extra = {}) => ({ ...makeShapePath({ kind: 'rect', cx, cy, w: 2, h: 1, r: 0, rot: 0 }, style), ...extra });
const circleItem = (cx, cy) => makeShapePath({ kind: 'ellipse', cx, cy, rx: 1, ry: 1, rot: 0 }, style);

/** A system clipboard the windows share, as the host's clipboardWrite / clipboardRead see it. */
function clipHost({ failWrite = null, failRead = null, slowWrite = 0, noRead = false } = {}) {
  const clip = { text: '', svg: null };
  const log = [];
  const host = {
    clip,
    log,
    async clipboardWrite({ text, svg } = {}) {
      log.push('write');
      if (slowWrite) await new Promise((r) => setTimeout(r, slowWrite));
      if (failWrite) throw new Error(failWrite);
      clip.text = String(text ?? svg ?? '');
      clip.svg = svg || null;
      return true;
    },
    async clipboardRead() {
      log.push('read');
      if (failRead) throw new Error(failRead);
      return { text: clip.text, svg: clip.svg };
    },
  };
  if (noRead) delete host.clipboardRead;
  return host;
}

/** A window: the app object with its clipboard and collected messages, over the given host. */
function windowOver(host, doc = createDoc({ w: 20, h: 20 })) {
  const app = new App({ host, doc });
  app.clip = createClipboard(app);
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  return app;
}
const add = (app, ...items) => app.run('object.add', { items }).selection.items;
const allItems = (app) => app.doc.layers.flatMap((l) => l.items);
const centreOfView = (app) => app.view.toDoc([app.view.w / 2, app.view.h / 2]);
const boxCentre = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
const near = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;
const GREEN_BAR = '<svg xmlns="http://www.w3.org/2000/svg" width="2in" height="1in" viewBox="0 0 144 72"><rect x="0" y="0" width="144" height="72" fill="#00ff00"/></svg>';

// ───────────────────────────── the SVG on the clipboard ─────────────────────────────

test('clipboardSvg: a drawing other programs read, with the exact items inside a <metadata> element', () => {
  const app = windowOver(null);
  const [a] = add(app, rectItem(3, 3, { name: 'Plate' }));
  const items = app.clip.selectedItems();
  app.select([a]);
  const svg = clipboardSvg(app.doc, [a], items, [2, 2.5, 4, 3.5]);
  assert.match(svg, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" [^>]*>\n <metadata id="jdvector-items">/);
  assert.equal(CLIP_ID, 'jdvector-items');
  const read = importSVG(svg);
  assert.deepEqual(read.warnings, [], 'the metadata is no problem for a reader that does not know it');
  assert.equal(read.items.length, 1);
  assert.ok(read.size.w > 2 && read.size.w < 2.1 && read.size.h > 1 && read.size.h < 1.1, `the page is the item with the reach of its stroke (${read.size.w} x ${read.size.h})`);
});

test('itemsFromClipboardSvg: the exact items back, live shapes still live, names with markup safe', () => {
  const app = windowOver(null);
  const nasty = 'a</metadata><script>alert("x")</script> & b ]]> <!-- c -->';
  const [a, c] = add(app, rectItem(3, 3, { name: nasty }), circleItem(8, 3));
  app.select([a, c]);
  const items = app.clip.selectedItems();
  const svg = clipboardSvg(app.doc, [a, c], items, [1, 2, 9, 4]);
  assert.equal((svg.match(/<\/metadata>/g) || []).length, 1, 'the name can not close the element');
  assert.ok(!svg.includes('<script>'), 'nor open an element of its own');
  const got = itemsFromClipboardSvg(svg);
  assert.deepEqual(got.bounds, [1, 2, 9, 4]);
  assert.equal(got.items.length, 2);
  assert.equal(got.items[0].name, nasty);
  assert.equal(got.items[0].shape.kind, 'rect', 'a rectangle is still a rectangle');
  assert.equal(got.items[1].shape.kind, 'ellipse');
  assert.deepEqual(got.items, JSON.parse(JSON.stringify(items)), 'item for item the same');
});

test('itemsFromClipboardSvg: anything that is not ours, damaged, or from a newer format is null', () => {
  assert.equal(itemsFromClipboardSvg(null), null);
  assert.equal(itemsFromClipboardSvg(''), null);
  assert.equal(itemsFromClipboardSvg('<svg xmlns="http://www.w3.org/2000/svg"/>'), null, 'an SVG without our element');
  const wrap = (json) => `<svg xmlns="http://www.w3.org/2000/svg"><metadata id="${CLIP_ID}">${json}</metadata></svg>`;
  assert.equal(itemsFromClipboardSvg(wrap('{not json')), null, 'damaged');
  assert.equal(itemsFromClipboardSvg(wrap('{"jdvector":2,"items":[{"type":"path"}]}')), null, 'a newer format than this one reads');
  assert.equal(itemsFromClipboardSvg(wrap('{"jdvector":1,"items":[]}')), null, 'nothing in it');
  assert.equal(itemsFromClipboardSvg(wrap('{"jdvector":1,"items":"x"}')), null);
  assert.deepEqual(itemsFromClipboardSvg(wrap('{"jdvector":1,"items":[{"type":"group"}],"bounds":[0,0,"a",1]}')), { items: [{ type: 'group' }], bounds: null }, 'a bad box is dropped, the items are kept');
});

// ───────────────────────────── Copy and Cut ─────────────────────────────

test('copy: the items stay in memory exactly, and the system clipboard gets the SVG as text and as SVG', async () => {
  const host = clipHost();
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3));
  app.select([a]);
  assert.equal(app.clip.copy(), true);
  assert.equal(app.clipboard.items.length, 1);
  assert.equal(app.clipboard.items[0].shape.kind, 'rect');
  await app.clip.paste(); // lets the write finish, as a paste does
  assert.ok(host.clip.svg && host.clip.svg === host.clip.text, 'both formats carry the SVG');
  assert.equal(itemsFromClipboardSvg(host.clip.svg).items.length, 1);
  assert.deepEqual(app.toasts, []);
});

test('copy: nothing selected copies nothing and writes nothing', async () => {
  const host = clipHost();
  const app = windowOver(host);
  add(app, rectItem(3, 3));
  app.deselect();
  assert.equal(app.clip.copy(), false);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(host.log, []);
});

test('copy: a system clipboard that can not be written is said, and the copy still works inside the window', async () => {
  const host = clipHost({ failWrite: 'Access denied' });
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3));
  app.select([a]);
  app.clip.copy();
  assert.equal(await app.clip.paste(), true, 'the in-memory copy pastes');
  assert.equal(allItems(app).length, 2);
  assert.deepEqual(app.toasts, [{ text: 'Copied inside AlmostVector only: the system clipboard could not be written (Access denied)', kind: 'warn' }]);
});

test('copy: when the write fails, the paste brings the copy just made and not the older SVG that is still on the system clipboard', async () => {
  const host = clipHost({ failWrite: 'Access denied' });
  host.clip.text = GREEN_BAR; // copied in another program before
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3, { name: 'Plate' }));
  app.select([a]);
  app.clip.copy();
  assert.equal(await app.clip.paste(), true);
  const pasted = allItems(app)[1];
  assert.equal(pasted.name, 'Plate', 'the copy of this window, which the warning said stays inside AlmostVector');
  assert.equal(pasted.shape.kind, 'rect');
  assert.equal(app.toasts.length, 1, 'only the warning: the old SVG was not read as a drawing');
  // a copy that works again puts the system clipboard back in charge
  host.failWrite = null;
  host.clipboardWrite = async ({ text, svg }) => { host.clip.text = String(text ?? svg ?? ''); host.clip.svg = svg || null; return true; };
  host.clip.text = GREEN_BAR;
  host.clip.svg = null;
  app.select([a]);
  app.clip.copy();
  await app.clip.paste();
  assert.equal(allItems(app)[2].name, 'Plate');
  host.clip.text = GREEN_BAR; // another program copies something now (it replaces every format)
  host.clip.svg = null;
  assert.equal(await app.clip.paste(), true);
  assert.equal(allItems(app)[3].type, 'path');
  assert.equal(allItems(app)[3].name, '', 'after a copy that worked, what another program put there is pasted');
});

test('copy then paste at once: the paste waits for a slow write, so it does not pick up what was on the system clipboard before', async () => {
  const host = clipHost({ slowWrite: 30 });
  host.clip.text = GREEN_BAR; // an SVG copied in another program a minute ago
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3, { name: 'Plate' }));
  app.select([a]);
  app.clip.copy();
  assert.equal(host.clip.text, GREEN_BAR, 'the write has not finished yet');
  assert.equal(await app.clip.paste(), true);
  const pasted = allItems(app)[1];
  assert.equal(pasted.name, 'Plate', 'the copy just made, not the old SVG');
  assert.equal(pasted.shape.kind, 'rect');
});

test('cut: the objects are gone from the drawing and on the clipboard, in this window and in another', async () => {
  const host = clipHost();
  const app = windowOver(host);
  const other = windowOver(host);
  const [a, b] = add(app, rectItem(3, 3, { name: 'A' }), rectItem(8, 3, { name: 'B' }));
  app.select([a]);
  assert.equal(app.clip.cut(), true);
  assert.deepEqual(allItems(app).map((i) => i.id), [b]);
  await app.clip.whenWritten();
  assert.equal(await other.clip.paste(), true);
  assert.deepEqual(allItems(other).map((i) => i.name), ['A']);
  assert.equal(await app.clip.paste(), true);
  assert.deepEqual(allItems(app).map((i) => i.name).sort(), ['A', 'B']);
});

// ───────────────────────────── Paste: ours first ─────────────────────────────

test('paste: what another window copied arrives exactly (a live shape stays live) with its middle at the middle of the window; one undo step named Paste', async () => {
  const host = clipHost();
  const src = windowOver(host);
  const dst = windowOver(host);
  const [a, c] = add(src, rectItem(3, 3, { name: 'Plate' }), circleItem(8, 3));
  src.select([a, c]);
  src.clip.copy();
  await src.clip.whenWritten();
  const before = dst.session.journal.length;
  assert.equal(await dst.clip.paste(), true);
  assert.equal(dst.session.journal.length, before + 1, 'one step');
  assert.equal(dst.session.undoLabel(), 'Paste');
  const pasted = allItems(dst);
  assert.equal(pasted.length, 2);
  assert.equal(pasted[0].shape.kind, 'rect');
  assert.equal(pasted[0].name, 'Plate');
  assert.equal(pasted[1].shape.kind, 'ellipse');
  const mid = boxCentre(dst.selectionBounds());
  const want = centreOfView(dst);
  assert.ok(near(mid[0], want[0]) && near(mid[1], want[1]), `the middle ${mid} is the middle of the view ${want}`);
  assert.equal(dst.selection.items.length, 2, 'the pasted objects are selected');
});

test('paste in place: the same coordinates as the original', async () => {
  const host = clipHost();
  const src = windowOver(host);
  const dst = windowOver(host);
  const [a] = add(src, rectItem(3, 3));
  src.select([a]);
  src.clip.copy();
  await src.clip.whenWritten();
  assert.equal(await dst.clip.paste({ inPlace: true }), true);
  assert.deepEqual(dst.selectionBounds(), src.selectionBounds());
});

test('paste: the window\'s own copy comes back without parsing the SVG, and a second paste adds a second copy', async () => {
  const host = clipHost();
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3));
  app.select([a]);
  app.clip.copy();
  await app.clip.paste();
  await app.clip.paste();
  assert.equal(allItems(app).length, 3);
  assert.ok(allItems(app).every((i) => i.shape.kind === 'rect'));
  assert.equal(new Set(allItems(app).map((i) => i.id)).size, 3, 'fresh ids');
});

// ───────────────────────────── Paste: an SVG from anywhere ─────────────────────────────

test('paste: SVG source on the clipboard as text becomes objects at the middle of the window', async () => {
  const host = clipHost();
  host.clip.text = GREEN_BAR; // copied from a text editor: plain text only, no image/svg+xml
  const app = windowOver(host);
  assert.equal(await app.clip.paste(), true);
  const items = allItems(app);
  assert.equal(items.length, 1);
  assert.equal(items[0].style.fill.color, '#00ff00');
  const b = app.selectionBounds();
  assert.ok(near(b[2] - b[0], 2) && near(b[3] - b[1], 1));
  const mid = boxCentre(b);
  const want = centreOfView(app);
  assert.ok(near(mid[0], want[0]) && near(mid[1], want[1]));
  assert.equal(app.session.undoLabel(), 'Paste');
});

test('paste: an image/svg+xml on the clipboard is read the same way, and circles stay true arcs', async () => {
  const host = clipHost();
  host.clip.svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="24" fill="#0000ff"/></svg>';
  host.clip.text = 'a circle'; // the text format is something else
  const app = windowOver(host);
  assert.equal(await app.clip.paste(), true);
  const sp = allItems(app)[0].subpaths[0];
  assert.deepEqual(sp.segs.map((s) => s.k), ['A', 'A'], 'two half arcs, not a pile of lines or cubics');
});

test('paste in place: another program\'s SVG lands with its page\'s top left on the artboard\'s top left', async () => {
  const host = clipHost();
  host.clip.text = GREEN_BAR;
  const app = windowOver(host); // a 20 x 20 in artboard at (0, 0)
  assert.equal(await app.clip.paste({ inPlace: true }), true);
  assert.deepEqual(app.selectionBounds().map((v) => Math.round(v * 1e6) / 1e6), [0, 19, 2, 20]);
});

test('paste: an SVG that has nothing this program draws is said, and the window\'s own copy is NOT pasted instead', async () => {
  const host = clipHost();
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3));
  app.select([a]);
  app.clip.copy();
  await app.clip.paste();
  app.toasts.length = 0;
  host.clip.svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><text x="1" y="20">hello</text></svg>';
  host.clip.text = host.clip.svg;
  const n = allItems(app).length;
  assert.equal(await app.clip.paste(), false);
  assert.equal(allItems(app).length, n);
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].kind, 'error');
  assert.match(app.toasts[0].text, /^Could not paste: /);
});

test('paste: damaged data of ours is not trusted; the drawing around it is still pasted as a plain SVG', async () => {
  const host = clipHost();
  host.clip.text = GREEN_BAR.replace('<rect', `<metadata id="${CLIP_ID}">{broken</metadata><rect`);
  const app = windowOver(host);
  assert.equal(await app.clip.paste(), true);
  assert.equal(allItems(app).length, 1);
  assert.equal(allItems(app)[0].style.fill.color, '#00ff00');
});

test('paste: items in the data that are not items are refused in plain words, and nothing changes', async () => {
  const host = clipHost();
  const bad = JSON.stringify({ jdvector: 1, bounds: null, items: [{ type: 'bogus' }] }).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  host.clip.text = `<svg xmlns="http://www.w3.org/2000/svg"><metadata id="${CLIP_ID}">${bad}</metadata></svg>`;
  const app = windowOver(host);
  assert.equal(await app.clip.paste(), false);
  assert.equal(allItems(app).length, 0);
  assert.equal(app.toasts.length, 1);
  assert.equal(app.toasts[0].kind, 'error');
  assert.match(app.toasts[0].text, /must be a path or a group/);
});

// ───────────────────────────── Paste: the window's own copy, and nothing ─────────────────────────────

test('paste: other text on the system clipboard is no drawing: nothing is pasted, whatever this window copied before, and the message says so', async () => {
  const host = clipHost();
  const app = windowOver(host);
  const [a] = add(app, rectItem(3, 3, { name: 'Plate' }));
  app.select([a]);
  app.clip.copy();
  await app.clip.paste(); // lets the write finish
  assert.equal(allItems(app).length, 2, 'the copy of this window pastes while it is the last thing copied');
  app.toasts.length = 0;
  host.clip.text = 'dinner at 6'; // somebody copied words in another program
  host.clip.svg = null;
  const steps = app.session.journal.length;
  assert.equal(await app.clip.paste(), false);
  assert.equal(await app.clip.paste({ inPlace: true }), false);
  assert.equal(allItems(app).length, 2, 'nothing was pasted');
  assert.equal(app.session.journal.length, steps, 'no undo step');
  assert.deepEqual(app.toasts, [{ text: 'The clipboard holds text, not a drawing', kind: 'warn' }, { text: 'The clipboard holds text, not a drawing', kind: 'warn' }]);
  // an empty system clipboard (or blanks) is the case the window's own copy is for
  for (const empty of ['', '   \n']) {
    host.clip.text = empty;
    host.clip.svg = null;
    app.toasts.length = 0;
    assert.equal(await app.clip.paste(), true, `blank clipboard ${JSON.stringify(empty)}: the window's own copy`);
    assert.deepEqual(app.toasts, []);
  }
  assert.equal(allItems(app).length, 4);
  assert.equal(allItems(app)[3].name, 'Plate');
});

test('paste: without a way to read the system clipboard (or when reading fails) the window\'s own copy is pasted', async () => {
  for (const host of [clipHost({ noRead: true }), clipHost({ failRead: 'permission denied' }), null]) {
    const app = windowOver(host);
    const [a] = add(app, rectItem(3, 3));
    app.select([a]);
    app.clip.copy();
    assert.equal(await app.clip.paste(), true);
    assert.equal(allItems(app).length, 2);
    assert.deepEqual(app.toasts, []);
  }
});

test('paste: with nothing to paste anywhere it says so as a warning and changes nothing', async () => {
  for (const host of [clipHost(), null]) {
    const app = windowOver(host);
    assert.equal(await app.clip.paste(), false);
    assert.equal(await app.clip.paste({ inPlace: true }), false);
    assert.equal(allItems(app).length, 0);
    assert.equal(app.session.journal.length, 0, 'no undo step');
    assert.deepEqual(app.toasts.map((t) => t.kind), ['warn', 'warn']);
    assert.equal(app.toasts[0].text, 'There is nothing to paste. Copy or cut something first');
  }
});
