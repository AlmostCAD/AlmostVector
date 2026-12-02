/**
 * Edit menu: Undo / Redo (with the name of the step), Cut / Copy / Paste, Delete, Preferences. Undo and Redo go through app.undo()
 * and app.redo() (they first cancel a drag in progress). Cut / Copy / Paste are app.clip (src/app/clipboard.js): Copy and Cut also put
 * SVG on the system clipboard, and Paste (async) reads it back, so it is never greyed out.
 */
import { hasSelection, anchorsSelected } from './helpers.js';
import { segmentSelection } from '../pathkit.js';
import { openPreferences } from '../dialogs/prefs.js';

/**
 * The Delete key. With anchor points selected the points go AND the segments that touch them: the path is left with a gap (a closed path
 * opens, an open one may fall in two). A segment selected alone goes by itself and its two points stay as ends. With nothing of the
 * kind selected the whole objects go. (The Delete Anchor Point tool is another thing: it closes the gap over the point.)
 */
function deleteSelection(app) {
  const segments = app.tool?.id === 'direct' ? segmentSelection(app) : {};
  const hasSegments = Object.keys(segments).length > 0;
  if (anchorsSelected(app)) return app.run('path.deletePoints', { anchors: app.selection.anchors, ...(hasSegments ? { segments } : {}) });
  if (hasSegments) return app.run('path.deleteSegments', { segments });
  return app.run('object.delete', {});
}

const stepLabel = (verb, text) => (text ? `${verb} ${text}` : verb);

export default {
  menu: 'edit',
  title: 'Edit',
  menuOrder: 20,
  entries: [
    { id: 'edit.undo', name: 'Undo', label: (app) => stepLabel('Undo', app.session.undoLabel()), icon: 'undo', shortcut: 'Ctrl+Z', group: 'history', order: 10, enabled: (app) => app.session.canUndo(), run: (app) => app.undo() },
    { id: 'edit.redo', name: 'Redo', label: (app) => stepLabel('Redo', app.session.redoLabel()), icon: 'redo', shortcut: 'Ctrl+Shift+Z', group: 'history', order: 20, enabled: (app) => app.session.canRedo(), run: (app) => app.redo() },
    { id: 'edit.cut', label: 'Cut', shortcut: 'Ctrl+X', group: 'clipboard', order: 100, enabled: hasSelection, run: (app) => app.clip.cut() },
    { id: 'edit.copy', label: 'Copy', icon: 'copy', shortcut: 'Ctrl+C', group: 'clipboard', order: 110, enabled: hasSelection, run: (app) => app.clip.copy() },
    // Paste is always available: what it pastes is on the system clipboard (another program's SVG, a copy from another window), which a menu can not look at in time. With nothing to paste it says so.
    { id: 'edit.paste', label: 'Paste', icon: 'paste', shortcut: 'Ctrl+V', group: 'clipboard', order: 120, run: (app) => app.clip.paste() },
    { id: 'edit.pasteInPlace', label: 'Paste in Place', shortcut: 'Ctrl+Shift+V', group: 'clipboard', order: 130, run: (app) => app.clip.paste({ inPlace: true }) },
    {
      id: 'edit.delete', label: 'Delete', icon: 'delete', shortcut: 'Del', alsoKeys: ['Backspace'], command: 'object.delete', group: 'clipboard', order: 140, enabled: hasSelection,
      run: deleteSelection,
    },
    { id: 'edit.preferences', label: 'Preferences…', icon: 'settings', shortcut: 'Ctrl+,', group: 'settings', order: 900, run: (app) => openPreferences(app) },
  ],
};
