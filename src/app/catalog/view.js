/**
 * View menu: Outline view, zoom, rulers, grid, Guides (Hide / Show, Lock, Make, Clear). Part B adds Smart Guides and Snap to Grid (menu 'view', orders from 300).
 */
import { MAX_ZOOM, MIN_ZOOM } from '../view.js';
import { boundingBoxShown, setBoundingBox } from '../selectmenu.js';
import { guidesVisible, guidesLocked, setGuidesVisible, setGuidesLocked, hasGuides } from '../guides.js';
import { hasSelection } from './helpers.js';

export default {
  menu: 'view',
  title: 'View',
  menuOrder: 50,
  entries: [
    { id: 'view.outline', label: 'Outline', shortcut: 'Ctrl+Y', group: 'mode', order: 10, checked: (app) => app.outline, run: (app) => app.setOutline(!app.outline) },
    { id: 'view.zoomIn', label: 'Zoom In', icon: 'zoom-in', shortcut: 'Ctrl++', group: 'zoom', order: 100, enabled: (app) => app.view.zoom < MAX_ZOOM * 0.9999, run: (app) => app.view.step(1) },
    { id: 'view.zoomOut', label: 'Zoom Out', icon: 'zoom-out', shortcut: 'Ctrl+-', group: 'zoom', order: 110, enabled: (app) => app.view.zoom > MIN_ZOOM * 1.0001, run: (app) => app.view.step(-1) },
    { id: 'view.fit', label: 'Fit Artboard in Window', icon: 'fit-page', shortcut: 'Ctrl+0', alsoKeys: ['F6'], group: 'zoom', order: 120, run: (app) => app.fitArtboard() },
    { id: 'view.fitAll', label: 'Fit All in Window', icon: 'fit-all', shortcut: 'Ctrl+Alt+0', group: 'zoom', order: 125, run: (app) => app.fitAll() },
    { id: 'view.zoomSelection', label: 'Zoom to Selection', icon: 'zoom-selection', shortcut: 'Ctrl+Alt+1', group: 'zoom', order: 127, run: (app) => app.stage.fitSelection() },
    { id: 'view.actual', label: 'Actual Size', icon: 'actual-size', shortcut: 'Ctrl+1', group: 'zoom', order: 130, run: (app) => app.view.actualSize() },
    { id: 'view.rulers', label: 'Rulers', shortcut: 'Ctrl+R', group: 'show', order: 200, checked: (app) => app.rulers, run: (app) => app.setRulers(!app.rulers) },
    { id: 'view.grid', label: 'Grid', shortcut: "Ctrl+'", group: 'show', order: 210, checked: (app) => app.prefs.showGrid, run: (app) => app.setPrefs({ showGrid: !app.prefs.showGrid }) },
    { id: 'view.boundingBox', label: (app) => (boundingBoxShown(app) ? 'Hide Bounding Box' : 'Show Bounding Box'), shortcut: 'Ctrl+Shift+B', group: 'show', order: 220, run: (app) => setBoundingBox(app, !boundingBoxShown(app)) },
    // Guides (src/app/guides.js): shown / locked are view switches; Make and Clear are commands (one undo step each)
    { id: 'view.guidesShow', label: (app) => (guidesVisible(app) ? 'Hide Guides' : 'Show Guides'), shortcut: 'Ctrl+;', sub: 'Guides', group: 'guides', order: 230, run: (app) => setGuidesVisible(app, !guidesVisible(app)) },
    { id: 'view.guidesLock', label: 'Lock Guides', shortcut: 'Ctrl+Alt+;', sub: 'Guides', group: 'guides', order: 232, checked: (app) => guidesLocked(app), run: (app) => setGuidesLocked(app, !guidesLocked(app)) },
    { id: 'view.guidesMake', label: 'Make Guides', shortcut: 'Ctrl+5', command: 'guide.fromObjects', sub: 'Guides', group: 'guides', order: 234, enabled: hasSelection, run: (app) => app.run('guide.fromObjects', {}) },
    { id: 'view.guidesClear', label: 'Clear Guides', command: 'guide.clear', sub: 'Guides', group: 'guides', order: 236, enabled: (app) => hasGuides(app), run: (app) => app.run('guide.clear', {}) },
  ],
};
