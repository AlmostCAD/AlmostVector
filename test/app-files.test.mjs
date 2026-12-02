// src/app/files.js: the parts of files that need no window. The flows (e2e/editor-files*.mjs) press every menu entry; this checks the
// export helper part B uses for SVG, DXF, PDF and PNG: what it asks the host, what it says, and what it leaves alone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { App } from '../src/app/app.js';
import { createFiles } from '../src/app/files.js';
import { SVG_FILTER } from '../src/host.js';
import { createDoc } from '../src/core/doc/model.js';

function setup(host) {
  const app = new App({ host, doc: createDoc({ w: 11, h: 8.5 }) });
  app.toasts = [];
  app.toast = (text, kind = '') => { app.toasts.push({ text, kind }); };
  app.files = createFiles(app);
  return app;
}
/** A host whose Save dialog answers with `answer` (a path, null for Cancel, or an Error to throw), recording what it was asked. */
function exportingHost(answer) {
  const calls = [];
  return {
    calls,
    async exportFile(opts) {
      calls.push(opts);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
}

test('exportName: the drawing\'s name with the new extension, safe as a Windows file name', () => {
  const app = setup(exportingHost(null));
  assert.equal(app.files.exportName('svg'), 'Untitled.svg');
  app.file = { name: 'bracket.jdv', path: 'C:\\Jobs\\bracket.jdv' };
  assert.equal(app.files.exportName('svg'), 'bracket.svg');
  assert.equal(app.files.exportName('.dxf'), 'bracket.dxf', 'a leading dot is accepted');
  app.file = { name: 'M-101 / Level 1', path: null };
  assert.equal(app.files.exportName('pdf'), 'M-101 - Level 1.pdf');
  app.file = { name: 'Plate 3.jdv', path: null };
  assert.equal(app.files.exportName('png'), 'Plate 3.png');
});

test('exportData: asks the host where, with the name, the data and the filters it was given', async () => {
  const host = exportingHost('C:\\Jobs\\bracket.svg');
  const app = setup(host);
  const path = await app.files.exportData({ what: 'SVG drawing', defaultName: 'bracket.svg', data: '<svg/>', filters: [SVG_FILTER] });
  assert.equal(path, 'C:\\Jobs\\bracket.svg');
  assert.deepEqual(host.calls, [{ defaultName: 'bracket.svg', data: '<svg/>', filters: [SVG_FILTER] }]);
});

test('exportData: says "<what> saved: <path>" and remembers the folder for the next dialog', async () => {
  const app = setup(exportingHost('C:\\Jobs\\Sheets\\bracket.dxf'));
  await app.files.exportData({ what: 'DXF drawing', defaultName: 'bracket.dxf', data: 'x' });
  assert.deepEqual(app.toasts, [{ text: 'DXF drawing saved: C:\\Jobs\\Sheets\\bracket.dxf', kind: '' }]);
  assert.equal(app.lastDir, 'C:\\Jobs\\Sheets');
});

test('exportData: bytes go to the host as they are (a PNG)', async () => {
  const host = exportingHost('C:\\Jobs\\bracket.png');
  const app = setup(host);
  const png = new Uint8Array([137, 80, 78, 71]);
  await app.files.exportData({ what: 'PNG image', defaultName: 'bracket.png', data: png });
  assert.equal(host.calls[0].data, png);
});

test('exportData: Cancel in the dialog writes nothing and says nothing', async () => {
  const app = setup(exportingHost(null));
  const path = await app.files.exportData({ what: 'SVG drawing', defaultName: 'a.svg', data: 'x' });
  assert.equal(path, null);
  assert.deepEqual(app.toasts, []);
  assert.equal(app.lastDir, '');
});

test('exportData: a failure is "Export failed: <message>" as an error, and nothing is remembered', async () => {
  const app = setup(exportingHost(new Error('Disk full')));
  const path = await app.files.exportData({ what: 'SVG drawing', defaultName: 'a.svg', data: 'x' });
  assert.equal(path, null);
  assert.deepEqual(app.toasts, [{ text: 'Export failed: Disk full', kind: 'error' }]);
  assert.equal(app.lastDir, '');
});

test('exportData: a failure that is only a word still reads as one', async () => {
  const host = { async exportFile() { throw 'The folder is read-only'; } };
  const app = setup(host);
  await app.files.exportData({ what: 'File', data: 'x' });
  assert.deepEqual(app.toasts, [{ text: 'Export failed: The folder is read-only', kind: 'error' }]);
});

test('exportData: a host that cannot save says so', async () => {
  const app = setup({});
  const path = await app.files.exportData({ what: 'SVG drawing', data: 'x' });
  assert.equal(path, null);
  assert.deepEqual(app.toasts, [{ text: 'Files cannot be saved in this window', kind: 'error' }]);
});

test('a host that cannot open or save a file says so in plain words, in all four places that need one', async () => {
  const app = setup({});
  assert.equal(await app.files.open(), false);
  assert.equal(await app.files.openPath('C:\\Jobs\\a.jdv'), false);
  assert.equal(await app.files.saveAs(), false);
  assert.equal(await app.files.exportData({ what: 'File', data: 'x' }), null);
  assert.deepEqual(app.toasts.map((t) => t.text), [
    'Files cannot be opened in this window', 'Files cannot be opened in this window', 'Files cannot be saved in this window', 'Files cannot be saved in this window',
  ]);
  assert.ok(app.toasts.every((t) => t.kind === 'error' && !/host|bridge/i.test(t.text)), 'an error, and no word of the program\'s insides');
});

test('exportData: without a name it starts from the drawing\'s own', async () => {
  const host = exportingHost('C:\\Jobs\\x.txt');
  const app = setup(host);
  app.file = { name: 'bracket.jdv', path: 'C:\\Jobs\\bracket.jdv' };
  await app.files.exportData({ what: 'File', data: 'x' });
  assert.equal(host.calls[0].defaultName, 'bracket.txt');
});

test('an export is not a Save: the drawing stays unsaved and keeps its file', async () => {
  const app = setup(exportingHost('C:\\Jobs\\bracket.svg'));
  app.run('object.add', { items: [{ type: 'path', shape: { kind: 'rect', cx: 1, cy: 1, w: 1, h: 1, r: 0, rot: 0 }, style: { fill: { color: '#cc0000' }, stroke: null } }] });
  app.file = { name: 'bracket.jdv', path: 'C:\\Jobs\\bracket.jdv' };
  assert.equal(app.isDirty(), true);
  await app.files.exportData({ what: 'SVG drawing', defaultName: 'bracket.svg', data: '<svg/>' });
  assert.equal(app.isDirty(), true);
  assert.deepEqual(app.file, { name: 'bracket.jdv', path: 'C:\\Jobs\\bracket.jdv' });
  assert.equal(app.title(), '• bracket.jdv - AlmostVector');
});
