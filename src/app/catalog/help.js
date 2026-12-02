/**
 * Help menu: the list of shortcuts (built from the catalog itself) and About.
 */
import { openShortcuts } from '../dialogs/shortcuts.js';
import { openAbout } from '../dialogs/about.js';

export default {
  menu: 'help',
  title: 'Help',
  menuOrder: 70,
  entries: [
    { id: 'help.shortcuts', label: 'Keyboard Shortcuts…', icon: 'keyboard', group: 'help', order: 10, run: (app) => openShortcuts(app) },
    { id: 'help.about', label: 'About AlmostVector', icon: 'info', group: 'about', order: 100, run: (app) => openAbout(app) },
  ],
};
