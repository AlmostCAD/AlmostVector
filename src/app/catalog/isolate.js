/**
 * Object menu, isolation mode (D158): Isolate Selected Group goes into the selected group (a double-click on a group does the same), Exit
 * Isolation comes out one level (Esc does the same in the tools; the catalog never takes Esc). Repeats the Object menu's id to add its entries to it.
 */
import { isolatedId, enterIsolation, exitIsolation, canIsolate } from '../isolation.js';

const oneGroup = (app) => {
  const ids = app.selectedIds();
  return ids.length === 1 && canIsolate(app, ids[0]);
};

export default {
  menu: 'object',
  entries: [
    { id: 'object.isolate', label: 'Isolate Selected Group', group: 'group', order: 30, enabled: oneGroup, run: (app) => { enterIsolation(app, app.selectedIds()[0]); } },
    { id: 'object.exitIsolation', label: 'Exit Isolation', group: 'group', order: 40, enabled: (app) => isolatedId(app) !== null, run: (app) => { exitIsolation(app); } },
  ],
};
