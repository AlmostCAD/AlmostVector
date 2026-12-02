// A stand-in for part B, written the way part B adds things: a tool, a panel, a menu (a catalog file), a preferences section, an icon
// and a reader, all from OUTSIDE the workspace, each with the one import / registration the documentation names. e2e/editor-extend.mjs
// bundles this file with esbuild and drives what it added through the real UI, so every extension point is proved to work, and this
// file doubles as a short example of each.
//
// Not a flow itself: it lives in a sub-folder so e2e/run_all.sh (which runs e2e/*.mjs) does not run it.
import { createVectorWorkspace } from '../../src/index.js';
import { registerTool } from '../../src/app/tools/index.js';
import { registerPanel } from '../../src/app/panels/index.js';
import { SOURCES } from '../../src/app/catalog/index.js';
import { registerIcons, draw } from '../../src/app/icons.js';
import { registerPrefsSection } from '../../src/app/dialogs/prefs.js';
import { h, dialog, row, check, numberField, dialogFieldError } from '../../src/app/dom.js';
import { createDoc } from '../../src/core/doc/model.js';

export { createVectorWorkspace };

const square = (cx, cy, size) => ({
  type: 'path',
  shape: { kind: 'rect', cx, cy, w: size, h: size, r: 0, rot: 0 },
  style: { fill: { color: '#f7d33a' }, stroke: { color: '#222222', width: 1 / 72 } },
});

/** Registers everything. Call once, before the workspace is mounted. Everything the page can look at goes to window.__probe. */
export function install() {
  const log = (window.__probe = []);
  const note = (what, extra = {}) => log.push({ what, ...extra });

  // an icon: the same builders the built-in ones use
  registerIcons({ 'probe-star': draw.svg(draw.pg([[16, 3], [20, 12], [29, 12], [22, 18], [25, 28], [16, 22], [7, 28], [10, 18], [3, 12], [12, 12]], draw.colors.Y, draw.colors.K, 1.2)) });

  // a tool
  registerTool({
    id: 'probe',
    title: 'Probe',
    key: 'q',
    icon: 'probe-star',
    order: 500,
    hint: 'Click to probe. Shift keeps a straight line. F9 writes the key down.',
    down: null,
    last: null,
    cursor() { return this.down ? 'crosshair' : 'copy'; },
    activate() { note('activate', { app: this.app === window.jdvector?.app }); },
    deactivate() { note('deactivate'); },
    cancel() { this.down = null; note('cancel'); },
    onPointerDown(e, pt) { this.down = pt; this.last = pt; note('down', { pt, shift: e.shiftKey, alt: e.altKey, button: e.button }); this.app.requestRender(); },
    onPointerMove(e, pt) { this.last = pt; note('move', { pt, shift: e.shiftKey }); this.app.requestRender(); },
    onPointerUp(e, pt) {
      note('up', { pt });
      if (this.down) this.app.run('object.add', { items: [square(pt[0], pt[1], 1)], label: 'Add probe rectangle' });
      this.down = null;
    },
    onKeyDown(e) {
      if (e.key === 'Escape' && this.down) { // like Selection: Escape drops the gesture in progress and says it used the key
        this.cancel();
        return true;
      }
      if (e.key !== 'F9') return false;
      note('key', { key: e.key });
      return true;
    },
    drawOverlay(ctx, view) {
      if (!this.last) return;
      const [x, y] = view.toScreen(this.last);
      ctx.save();
      ctx.strokeStyle = '#ff00ff';
      ctx.lineWidth = 4;
      ctx.strokeRect(x - 12, y - 12, 24, 24);
      ctx.restore();
    },
    options: {
      build(app) {
        const size = numberField({ kind: 'length', value: 1, units: () => app.prefs.units, positive: true, cls: 'short', title: 'Probe size', onCommit: (v) => note('size', { v }) });
        return [h('span.jdv-plabel', 'Probe size'), size.el, h('button.jdv-btn.small', { type: 'button', onclick: () => note('options-button') }, 'Probe Button')];
      },
    },
  });

  // a panel
  registerPanel({
    id: 'probe',
    title: 'PROBE',
    order: 15,
    build(app) {
      const count = h('span.jdv-probe-count');
      const refresh = () => {
        const n = app.doc.layers.reduce((sum, l) => sum + l.items.length, 0);
        count.textContent = `${n} object${n === 1 ? '' : 's'}`;
      };
      const add = h('button.jdv-btn', { type: 'button', onclick: () => app.run('object.add', { items: [square(4, 4, 1)], label: 'Add probe rectangle' }) }, 'Add Rectangle');
      refresh();
      const off = app.on('change', refresh);
      return { el: h('div', h('div.jdv-prow', h('span.jdv-plabel', 'Objects'), count), h('div.jdv-srow', add)), destroy() { off(); note('panel-destroyed'); } };
    },
  });

  // menu entries: into a menu that exists (Object) and a new one (Probe), as catalog files
  SOURCES.push({
    menu: 'object',
    entries: [
      { id: 'probe.addRect', label: 'Add Probe Rectangle', icon: 'probe-star', shortcut: 'Ctrl+Alt+Q', group: 'probe', order: 600, run: (app) => app.run('object.add', { items: [square(6, 6, 1)], label: 'Add probe rectangle' }) },
    ],
  });
  SOURCES.push({
    menu: 'file',
    entries: [
      // an export goes through app.files.exportData: the Save dialog, the write, "<what> saved: <path>" and "Export failed: <message>" are its
      // order 400: after Place… (300) and the Export submenu (310 to 340) that part B put into the menu, in the same group
      { id: 'probe.export', label: 'Export Probe…', group: 'export', order: 400, run: (app) => app.files.exportData({ what: 'Probe file', defaultName: app.files.exportName('txt'), data: 'hello from the probe', filters: [{ name: 'Text (*.txt)', extensions: ['txt'] }] }) },
    ],
  });
  SOURCES.push({
    menu: 'probe',
    title: 'Probe',
    menuOrder: 45,
    entries: [
      {
        id: 'probe.dialog', label: 'Probe Dialog…', group: 'a', order: 10,
        async run(app) {
          const size = numberField({ kind: 'length', value: 1, units: () => app.prefs.units, positive: true, keepBad: true, onError: dialogFieldError, title: 'Size' });
          const ok = await dialog({
            title: 'PROBE DIALOG',
            body: h('div.jdv-form', row('Size', size.el, 'A length, like 1 or 25mm.')),
            buttons: [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }],
            validate: () => (size.read() > 0 ? '' : 'The size must be above zero.'),
          });
          if (ok) app.run('object.add', { items: [square(8, 8, size.read())], label: 'Add probe rectangle' });
        },
      },
      { id: 'probe.fail', label: 'Probe Failure', group: 'a', order: 20, run: () => { throw new Error('The probe failed on purpose.'); } },
      { id: 'probe.later', label: 'Probe Later', group: 'b', order: 30, enabled: () => false, run: () => note('later') },
    ],
  });

  // a preferences section
  registerPrefsSection({
    id: 'probe',
    order: 900,
    build(app) {
      const guides = check('Draw probe guides', app.prefs.smartGuides); // { el, input }: a switch of a dialog is written with check()
      const word = h('input.jdv-input', { type: 'text', value: '', 'aria-label': 'Probe word' });
      return {
        el: h('div', h('div.jdv-psec', 'Probe'), guides.el, row('Word', word)),
        read: () => (word.value === 'bad' ? { ok: false, error: 'The probe word must not be "bad".' } : { ok: true, patch: { smartGuides: guides.input.checked } }),
      };
    },
  });
}

/** What the page does once the workspace is up: a reader for a file kind that has none yet. */
export function addReader(app) {
  app.readers.set('probe', async (bytes) => ({
    doc: createDoc({ w: 5, h: 5, name: new TextDecoder().decode(bytes).trim() || 'Probe' }),
    warnings: [{ severity: 'Warning', text: 'The probe file has no units; inches assumed.' }, { severity: 'Note', text: 'Two curves were simplified.' }, 'A plain sentence counts as a warning.'],
  }));
}
