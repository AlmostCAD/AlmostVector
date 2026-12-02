/**
 * View menu, the snapping switches: Snapping (F3, the master switch: off, nothing pulls at all, in the middle of a drag too), Smart Guides,
 * Snap to Point, Snap to Grid. They are preferences (`snapping`, `smartGuides`, `snapPoints`, `snapGrid`), so they are kept with the others
 * and a change shows at once (src/app/snap.js reads them on every question). Turning Snapping off changes none of the three: they keep
 * their own state and work again when it comes back on.
 * The snap distance (`snapTolPx`) is in Edit > Preferences: the section is registered by the import below.
 */
import '../dialogs/snapprefs.js';

const toggle = (key) => (app) => app.setPrefs({ [key]: !app.prefs[key] });
const isOn = (app) => app.prefs.snapping !== false;

/** F3 / View > Snapping: all snapping on or off, and a toast says which. */
function toggleSnapping(app) {
  const on = !isOn(app);
  app.setPrefs({ snapping: on });
  app.toast(on ? 'Snapping on' : 'Snapping off');
}

export default {
  menu: 'view',
  entries: [
    { id: 'view.snapping', label: 'Snapping', shortcut: 'F3', group: 'snap', order: 290, checked: isOn, run: toggleSnapping },
    { id: 'view.smartGuides', label: 'Smart Guides', shortcut: 'Ctrl+U', group: 'snap', order: 300, checked: (app) => app.prefs.smartGuides, run: toggle('smartGuides') },
    { id: 'view.snapPoint', label: 'Snap to Point', group: 'snap', order: 310, checked: (app) => app.prefs.snapPoints, run: toggle('snapPoints') },
    { id: 'view.snapGrid', label: 'Snap to Grid', shortcut: "Ctrl+Shift+'", group: 'snap', order: 320, checked: (app) => app.prefs.snapGrid, run: toggle('snapGrid') },
  ],
};
