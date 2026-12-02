// The hub's questions to AlmostVector (src/app/helpshow.js): the rows Ctrl+K lists, Run from the palette, and the words that say why a
// greyed-out entry cannot act. Runs in Node: the app object and the catalog touch no DOM (Show me rings a real button, so the hub's
// e2e/electron-vector.mjs checks that one).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCatalog, isEnabled } from '../src/app/catalog/index.js';
import { App } from '../src/app/app.js';
import { createClipboard } from '../src/app/clipboard.js';
import { listTools } from '../src/app/tools/index.js';
import { createDoc, makeShapePath } from '../src/core/doc/model.js';
import { createHelp, WHY, WHY_WITH_SELECTION } from '../src/app/helpshow.js';

const style = { fill: { color: '#cc0000' }, stroke: null };
const rect = (x) => makeShapePath({ kind: 'rect', cx: x + 1, cy: 1, w: 2, h: 2, r: 0, rot: 0 }, style);

/** An app object the way the workspace builds one, without the window, and its help (a root that only takes listeners). */
function makeHelp() {
  const app = new App({ host: null, doc: createDoc({ w: 20, h: 20 }) });
  app.catalog = buildCatalog();
  app.clip = createClipboard(app);
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  const ran = [];
  const help = createHelp({ app, root: { addEventListener() {} }, runEntry: (e) => { ran.push(e.id); e.run(app); } });
  return { app, help, ran };
}
const add = (app, item) => app.run('object.add', { items: [item] }).selection.items[0];
const rowsById = (help) => new Map(help.paletteRequest({ kind: 'list' }).map((r) => [r.id, r]));

test('every id the reason tables name is a menu entry of the catalog (a renamed entry would lose its reason)', () => {
  const cat = buildCatalog();
  for (const id of [...Object.keys(WHY), ...Object.keys(WHY_WITH_SELECTION)]) assert.ok(cat.entries.has(id), `${id} is not in the catalog`);
  for (const text of [...Object.values(WHY), ...Object.values(WHY_WITH_SELECTION)]) {
    assert.ok(!/\.$/.test(text), `"${text}": no final full stop on a message`);
    assert.ok(/^[A-Z]/.test(text), `"${text}": sentence case`);
  }
});

test('Ctrl+K lists every menu entry and every tool once, each with where it is and, when greyed out, why', () => {
  const { app, help } = makeHelp();
  const rows = help.paletteRequest({ kind: 'list' });
  const ids = rows.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length, 'no row twice');
  for (const id of app.catalog.entries.keys()) assert.ok(ids.includes(id), `${id} has a row`);
  for (const t of listTools()) assert.ok(ids.includes(`tool.${t.id}`), `the ${t.id} tool has a row`);
  for (const r of rows) {
    assert.ok(r.label && typeof r.label === 'string', `${r.id} has a label`);
    assert.equal(r.enabled, r.id.startsWith('tool.') ? true : isEnabled(app.catalog.entries.get(r.id), app), `${r.id}: enabled is the catalog's rule`);
    if (!r.enabled) assert.ok(r.reason, `${r.id} is greyed out and says why`);
    else assert.equal(r.reason, '', `${r.id} is available and gives no reason`);
  }
});

test('an empty drawing: each greyed-out entry says what its own rule wants, not "select an object" for everything', () => {
  const { help } = makeHelp();
  const r = rowsById(help);
  assert.equal(r.get('file.openRecent').reason, 'No drawing has been opened yet');
  assert.equal(r.get('edit.undo').reason, 'Nothing to undo');
  assert.equal(r.get('edit.redo').reason, 'Nothing to redo');
  assert.equal(r.get('select.all').reason, 'Nothing in the drawing can be selected');
  assert.equal(r.get('select.none').reason, 'Nothing is selected');
  assert.equal(r.get('object.unlockAll').reason, 'Nothing is locked');
  assert.equal(r.get('object.showAll').reason, 'Nothing is hidden');
  assert.equal(r.get('object.exitIsolation').reason, 'No group is isolated');
  assert.equal(r.get('edit.copy').reason, 'Select an object first');
  assert.equal(r.get('object.ungroup').reason, 'Select a group');
});

test('with one rectangle selected: what it still lacks', () => {
  const { app, help } = makeHelp();
  const a = add(app, rect(0));
  app.select([a]);
  const r = rowsById(help);
  assert.equal(r.get('edit.copy').enabled, true, 'Copy can act');
  assert.equal(r.get('object.ungroup').reason, 'Select a group');
  assert.equal(r.get('path.join').reason, 'Select an open path');
  assert.equal(r.get('path.releaseCompound').reason, 'Select a compound path');
  assert.equal(r.get('select.above').reason, 'Nothing is above it');
  assert.equal(r.get('object.transformAgain').reason, 'Nothing to transform again yet');
});

test('Run: an entry that can act runs through the menu\'s own path; one that cannot says why on screen and runs nothing', () => {
  const { app, help, ran } = makeHelp();
  const a = add(app, rect(0));
  add(app, rect(4));
  app.select([a]);
  assert.deepEqual(help.paletteRequest({ kind: 'run', id: 'edit.copy' }), { ok: true });
  assert.deepEqual(ran, ['edit.copy']);
  app.deselect();
  const res = help.paletteRequest({ kind: 'run', id: 'edit.copy' });
  assert.deepEqual(res, { ok: false, reason: 'Select an object first' });
  assert.deepEqual(ran, ['edit.copy'], 'nothing more ran');
  assert.equal(app.toasts.at(-1).text, 'Copy: Select an object first');
  assert.deepEqual(help.paletteRequest({ kind: 'run', id: 'edit.nothing' }), { ok: false, reason: 'AlmostVector has no such command' });
  assert.deepEqual(help.paletteRequest({ kind: 'run', id: 'tool.nothing' }), { ok: false, reason: 'AlmostVector has no such tool' });
});

test('Run on a tool picks it, and F1\'s context names the tool in use and what ran lately', () => {
  const { app, help } = makeHelp();
  const pen = listTools().find((t) => t.id === 'pen');
  assert.ok(pen, 'there is a Pen tool');
  assert.deepEqual(help.paletteRequest({ kind: 'run', id: 'tool.pen' }), { ok: true });
  assert.equal(app.tool?.id, 'pen');
  const ctx = help.paletteRequest({ kind: 'help-context' });
  assert.equal(ctx.area, app.tool.title);
  assert.equal(ctx.hover, null, 'the pointer is over nothing');
  assert.equal(ctx.recent[0]?.id, 'tool.pen', 'the tool just picked is the newest');
});
