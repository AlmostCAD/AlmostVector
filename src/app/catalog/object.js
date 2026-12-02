/**
 * Object menu: Group, Arrange, Lock / Hide, Expand Shape, Path (Join, Close, Reverse), Compound Path. Every entry is ONE command.
 * Part B adds Transform, Offset Path and the Pathfinder entries in path.js: menu 'object', `sub` names that repeat 'Path' or
 * 'Compound Path' join these submenus.
 */
import { hasSelection, groupSelected, shapeSelected, anyItem, openPathSelected, compoundSelected, selectedPaths } from './helpers.js';

const arrange = (to) => (app) => app.run('object.arrange', { to });

export default {
  menu: 'object',
  title: 'Object',
  menuOrder: 30,
  entries: [
    { id: 'object.group', label: 'Group', icon: 'group', shortcut: 'Ctrl+G', command: 'object.group', group: 'group', order: 10, run: (app) => app.run('object.group', {}) },
    { id: 'object.ungroup', label: 'Ungroup', icon: 'ungroup', shortcut: 'Ctrl+Shift+G', command: 'object.ungroup', group: 'group', order: 20, enabled: groupSelected, run: (app) => app.run('object.ungroup', {}) },

    { id: 'object.front', label: 'Bring to Front', icon: 'bring-front', shortcut: 'Ctrl+Shift+]', command: 'object.arrange', group: 'arrange', sub: 'Arrange', order: 100, run: arrange('front') },
    { id: 'object.forward', label: 'Bring Forward', shortcut: 'Ctrl+]', command: 'object.arrange', group: 'arrange', sub: 'Arrange', order: 110, run: arrange('forward') },
    { id: 'object.backward', label: 'Send Backward', shortcut: 'Ctrl+[', command: 'object.arrange', group: 'arrange', sub: 'Arrange', order: 120, run: arrange('backward') },
    { id: 'object.back', label: 'Send to Back', icon: 'send-back', shortcut: 'Ctrl+Shift+[', command: 'object.arrange', group: 'arrange', sub: 'Arrange', order: 130, run: arrange('back') },

    { id: 'object.lock', label: 'Lock', icon: 'lock', shortcut: 'Ctrl+2', command: 'object.setProps', group: 'lock', order: 200, enabled: hasSelection, run: (app) => app.run('object.setProps', { ids: app.selectedIds(), locked: true }) },
    { id: 'object.unlockAll', label: 'Unlock All', icon: 'unlock', shortcut: 'Ctrl+Alt+2', command: 'object.unlockAll', group: 'lock', order: 210, enabled: (app) => anyItem(app.doc, (it) => it.locked === true), run: (app) => app.run('object.unlockAll', {}) },
    { id: 'object.hide', label: 'Hide', icon: 'eye-off', shortcut: 'Ctrl+3', command: 'object.setProps', group: 'lock', order: 220, enabled: hasSelection, run: (app) => app.run('object.setProps', { ids: app.selectedIds(), hidden: true }) },
    { id: 'object.showAll', label: 'Show All', icon: 'eye', shortcut: 'Ctrl+Alt+3', command: 'object.showAll', group: 'lock', order: 230, enabled: (app) => anyItem(app.doc, (it) => it.hidden === true), run: (app) => app.run('object.showAll', {}) },

    { id: 'object.expandShape', label: 'Expand Shape', command: 'object.expandShape', group: 'shape', order: 300, enabled: shapeSelected, run: (app) => app.run('object.expandShape', {}) },

    { id: 'path.join', label: 'Join', shortcut: 'Ctrl+J', command: 'path.join', group: 'path', sub: 'Path', order: 400, enabled: openPathSelected, run: (app) => app.run('path.join', {}) },
    { id: 'path.close', label: 'Close', command: 'path.close', group: 'path', sub: 'Path', order: 410, enabled: openPathSelected, run: (app) => app.run('path.close', {}) },
    { id: 'path.reverse', label: 'Reverse Path Direction', command: 'path.reverse', group: 'path', sub: 'Path', order: 420, enabled: (app) => selectedPaths(app).length > 0, run: (app) => app.run('path.reverse', {}) },

    { id: 'path.makeCompound', label: 'Make', shortcut: 'Ctrl+8', command: 'path.makeCompound', group: 'path', sub: 'Compound Path', order: 500, run: (app) => app.run('path.makeCompound', {}) },
    { id: 'path.releaseCompound', label: 'Release', shortcut: 'Ctrl+Alt+Shift+8', command: 'path.releaseCompound', group: 'path', sub: 'Compound Path', order: 510, enabled: compoundSelected, run: (app) => app.run('path.releaseCompound', {}) },
  ],
};
