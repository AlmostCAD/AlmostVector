/**
 * File menu: New, Open, Open Recent, Save, Save As, Save All, Close, Close All, Document Setup (every open drawing is a tab: src/app/drawings.js). The work is in src/app/files.js (app.files).
 * Part B adds Place and the Export entries in their own file (export.js), menu 'file', orders from 300.
 */
import { openDocumentSetup } from '../dialogs/docsetup.js';
import { baseName } from '../format.js';

/** Items of the Open Recent list: the file name (with its folder when two files share a name), then Clear Recent Files. */
function recentItems(app) {
  const list = app.recent || [];
  const counts = new Map();
  for (const r of list) counts.set(baseName(r.path), (counts.get(baseName(r.path)) || 0) + 1);
  const items = list.map((r) => {
    const name = baseName(r.path);
    const folder = r.path.slice(0, r.path.length - name.length).replace(/[\\/]+$/, '');
    return { label: counts.get(name) > 1 && folder ? `${name}  -  ${folder}` : name, run: () => app.files.openRecent(r.path) };
  });
  items.push('-', { label: 'Clear Recent Files', run: () => app.files.clearRecent() });
  return items;
}

export default {
  menu: 'file',
  title: 'File',
  menuOrder: 10,
  entries: [
    { id: 'file.new', label: 'New…', icon: 'new', shortcut: 'Ctrl+N', group: 'open', order: 10, run: (app) => app.files.newDocument() },
    { id: 'file.open', label: 'Open…', icon: 'open', shortcut: 'Ctrl+O', group: 'open', order: 20, run: (app) => app.files.open() },
    { id: 'file.openRecent', label: 'Open Recent', group: 'open', order: 30, enabled: (app) => (app.recent || []).length > 0, submenu: recentItems },
    { id: 'file.save', label: 'Save', icon: 'save', shortcut: 'Ctrl+S', group: 'save', order: 100, run: (app) => app.files.save() },
    { id: 'file.saveAs', label: 'Save As…', icon: 'saveas', shortcut: 'Ctrl+Shift+S', group: 'save', order: 110, run: (app) => app.files.saveAs() },
    { id: 'file.saveAll', label: 'Save All', group: 'save', order: 120, enabled: (app) => app.drawings.isDirty(), run: (app) => app.drawings.saveAll() },
    { id: 'file.close', label: 'Close', icon: 'close', shortcut: 'Ctrl+W', group: 'close', order: 150, run: (app) => app.drawings.close(app.drawings.current().id) },
    { id: 'file.closeAll', label: 'Close All', group: 'close', order: 160, enabled: (app) => !(app.drawings.count() === 1 && app.drawings.rows()[0].fresh), run: (app) => app.drawings.closeAll() },
    { id: 'file.setup', label: 'Document Setup…', icon: 'properties', shortcut: 'Ctrl+Alt+P', group: 'setup', order: 200, run: (app) => openDocumentSetup(app) },
  ],
};
