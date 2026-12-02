/**
 * Select menu: Select All, Deselect, Inverse, Reselect, Same (Fill Color, Stroke Color, Stroke Weight, Fill and Stroke), Next Object Above / Below.
 * They work on the objects that can be picked (on a visible, unlocked layer, neither hidden nor locked; inside the isolated group while one is
 * isolated). Selecting is not a document change, so none of it is an undo step. Reselect (Ctrl+6) makes the last choice made here again on the
 * drawing as it is now (selectmenu.js remembers how the choice was made, not just what it picked).
 */
import { hasSelection } from './helpers.js';
import { selectableIdsIn, selectSame, canSelectSame, selectNeighbor, neighborOf, remember, reselect, canReselect } from '../selectmenu.js';

const all = (app) => selectableIdsIn(app);

export default {
  menu: 'select',
  title: 'Select',
  menuOrder: 40,
  entries: [
    {
      id: 'select.all', label: 'Select All', shortcut: 'Ctrl+A', group: 'all', order: 10, enabled: (app) => all(app).length > 0,
      run: (app) => {
        app.select(all(app));
        remember(app, all);
      },
    },
    { id: 'select.none', label: 'Deselect', shortcut: 'Ctrl+Shift+A', group: 'all', order: 20, enabled: hasSelection, run: (app) => app.deselect() },
    {
      id: 'select.inverse', label: 'Inverse', group: 'all', order: 30,
      enabled: (app) => all(app).length > 0,
      run: (app) => {
        const have = new Set(app.selectedIds());
        app.select(all(app).filter((id) => !have.has(id)));
        remember(app, (a) => all(a).filter((id) => !have.has(id)));
      },
    },
    { id: 'select.reselect', label: 'Reselect', shortcut: 'Ctrl+6', group: 'all', order: 40, enabled: (app) => canReselect(app), run: (app) => { reselect(app); } },

    { id: 'select.sameFill', label: 'Fill Color', group: 'same', sub: 'Same', order: 100, enabled: canSelectSame, run: (app) => { selectSame(app, 'fill'); } },
    { id: 'select.sameStroke', label: 'Stroke Color', group: 'same', sub: 'Same', order: 110, enabled: canSelectSame, run: (app) => { selectSame(app, 'stroke'); } },
    { id: 'select.sameWeight', label: 'Stroke Weight', group: 'same', sub: 'Same', order: 120, enabled: canSelectSame, run: (app) => { selectSame(app, 'weight'); } },
    { id: 'select.sameFillStroke', label: 'Fill and Stroke', group: 'same', sub: 'Same', order: 130, enabled: canSelectSame, run: (app) => { selectSame(app, 'fillStroke'); } },

    { id: 'select.above', label: 'Next Object Above', shortcut: 'Ctrl+Alt+]', group: 'next', order: 200, enabled: (app) => neighborOf(app, 1) !== null, run: (app) => { selectNeighbor(app, 1); } },
    { id: 'select.below', label: 'Next Object Below', shortcut: 'Ctrl+Alt+[', group: 'next', order: 210, enabled: (app) => neighborOf(app, -1) !== null, run: (app) => { selectNeighbor(app, -1); } },
  ],
};
