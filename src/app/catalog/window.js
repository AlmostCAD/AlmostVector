/**
 * Window menu: one checked entry per registered panel (panels/registry.js). A panel registered later (Pathfinder) shows up here
 * by itself; the entries are made when the catalog is built, after panels/index.js has registered them all.
 */
import { listPanels, panelLabel } from '../panels/index.js';

export default {
  menu: 'window',
  title: 'Window',
  menuOrder: 60,
  entries: () => [
    { id: 'window.nextDrawing', label: 'Next Drawing', shortcut: 'Ctrl+PgDn', group: 'drawings', order: 1, enabled: (app) => app.drawings.count() > 1, run: (app) => app.drawings.next() },
    { id: 'window.prevDrawing', label: 'Previous Drawing', shortcut: 'Ctrl+PgUp', group: 'drawings', order: 2, enabled: (app) => app.drawings.count() > 1, run: (app) => app.drawings.prev() },
    ...panelEntries(),
  ],
};

function panelEntries() {
  return listPanels().map((def, i) => ({
    id: `window.panel.${def.id}`,
    label: panelLabel(def),
    group: 'panels',
    order: 10 + i * 10,
    checked: (app) => app.panelInfo(def.id).shown,
    run: (app) => app.setPanel(def.id, { shown: !app.panelInfo(def.id).shown }),
  }));
}
