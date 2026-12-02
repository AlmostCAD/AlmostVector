/**
 * Help > Keyboard Shortcuts: every shortcut of the catalog, the tool letters, the mouse and touchpad navigation and (a group of its own) the Pen's modifier keys, from the same data the
 * key handler uses.
 */
import { dialog, h } from '../dom.js';
import { shortcutLabel } from '../keys.js';
import { listTools } from '../tools/registry.js';

// The gestures that are not catalog entries: the wheel, the touchpad, Space, the double-clicks on the strip and the Pen's modifier keys.
// Preferences > Mouse wheel (Zooms | Scrolls) decides what the plain wheel does; the first row is the default.
const NAVIGATION = [
  ['Zoom in or out', 'Mouse wheel (forward zooms in, at the pointer)'],
  ['Scroll sideways', 'Shift+wheel'],
  ['Scroll up and down', 'Alt+wheel'],
  ['Zoom, when the wheel is set to scroll', 'Ctrl+wheel'],
  ['Scroll with a touchpad', 'Two-finger swipe'],
  ['Zoom with a touchpad', 'Pinch'],
  ['Slide the drawing', 'Middle button drag, or hold Space and drag'],
  ['Move the point or shape being drawn', 'Hold Space while drawing it'],
  ['Fit the artboard', 'Double-click the Hand tool, or the middle button'],
  ['Zoom to 100%', 'Double-click the Zoom tool'],
  ['Nudge the selection', 'Arrow keys (Shift for a bigger step)'],
  ['Copy while dragging', 'Hold Alt'],
  ['Keep a 45° direction', 'Hold Shift'],
  ['Make a guide', 'Drag from a ruler (Shift snaps to its ticks)'],
  ['Move or remove a guide', 'Drag it with the Selection tool; drop it on the ruler, or press Delete'],
  ['Set the ruler origin', 'Drag from the square where the rulers meet (double-click: reset)'],
  ['Open the menu of what is under the pointer', 'Right-click the drawing'],
  ['Open the other tools of a group', 'Click the corner triangle of a tool button, press and hold it, or right-click it'],
  ['Open a menu with the keyboard', 'Alt+F File, Alt+E Edit, Alt+O Object, Alt+S Select, Alt+V View, Alt+W Window, Alt+H Help'],
  ['Put the keyboard on the menu bar', 'F10, then Left and Right; Enter or Down opens the menu, Esc leaves'],
  ['Use an open menu with the keyboard', 'Up and Down move, Right and Left open and close a submenu (or go to the next menu), Enter chooses, Esc closes'],
  ['Set the center of a turn, mirror or scale', 'Click with Rotate, Reflect, Scale or Shear'],
  ['Type the numbers for a transform tool', 'Alt+click with Rotate, Reflect, Scale or Shear'],
  ['Open the window of a transform tool', 'Double-click its button in the tool strip'],
  ['Zoom in with any tool', 'Hold Ctrl+Space and click, or drag a box'],
  ['Zoom out with any tool', 'Hold Ctrl+Alt+Space and click'],
  ['Swap Add and Delete Anchor Point', 'Hold Alt'],
  ['Grab points with the Selection tool', 'Hold Ctrl and click or drag'],
  ['Go back to the Selection tool while drawing', 'Hold Ctrl and click'],
  ['Pick the object behind', 'Alt+click (or Ctrl+Alt+click); again for the next one'],
  ['Work inside a group', 'Double-click it with the Selection tool'],
  ['Leave the group', 'Esc, or double-click empty canvas'],
  ['Delete regions with the Shape Builder', 'Hold Alt while clicking or dragging across them'],
  ['Take every region in a box with the Shape Builder', 'Hold Shift and drag a box'],
];

// The Pen's modifier keys, a group of their own after the navigation.
const PEN = [
  ['Grab points and handles', 'Hold Ctrl and drag'],
  ['End the path', 'Ctrl+click on empty space'],
  ['Convert a point', 'Hold Alt over it'],
];

/** The shortcut groups: [{ title, rows: [[name, keys]] }] from the catalog (menu by menu), then tools and navigation. */
export function shortcutGroups(app) {
  const groups = [];
  for (const m of app.catalog.menus) {
    const rows = [];
    const visit = (nodes) => {
      for (const n of nodes) {
        if (n.entry?.shortcut) {
          const keys = [n.entry.shortcut, ...(n.entry.alsoKeys || [])].map(shortcutLabel);
          rows.push([n.entry.name || (typeof n.entry.label === 'string' ? n.entry.label : n.entry.id), keys.join('  or  ')]);
        } else if (n.sub) visit(n.nodes);
      }
    };
    visit(m.nodes);
    if (rows.length) groups.push({ title: m.title, rows });
  }
  const tools = listTools().filter((t) => t.key).map((t) => [t.title, t.keyLabel || (String(t.key).length === 1 ? String(t.key).toUpperCase() : shortcutLabel(t.key))]);
  if (tools.length) groups.push({ title: 'Tools', rows: tools });
  groups.push({ title: 'Mouse, touchpad and navigation', rows: NAVIGATION });
  groups.push({ title: 'While drawing with the Pen', rows: PEN });
  return groups;
}

export function openShortcuts(app) {
  const body = h('div.jdv-shortcuts', shortcutGroups(app).map((g) => h('div.jdv-keygroup',
    h('div.jdv-psec', g.title),
    h('div.jdv-keys', g.rows.map(([name, keys]) => h('div.jdv-linerow', h('span', name), h('kbd', keys)))))));
  return dialog({ title: 'KEYBOARD SHORTCUTS', body, width: 500, buttons: [{ label: 'OK', value: true, primary: true }] });
}
