/**
 * The panel registry. A panel is registered once, at import time:
 *
 *   registerPanel({
 *     id: 'properties',            lower case words
 *     title: 'PROPERTIES',         CAPITALS, written as they are shown (the family writes panel titles in capitals)
 *     order: 10,                   position in the right column, lowest first (Properties 10, Align 20, Layers 30)
 *     grow: false,                 true = takes the height that is left over; the others take what they need
 *     dock: 'top',                 'bottom' = pinned to the bottom of the column with a height of its own (Layers: 30 % of the column,
 *                                  with INFO above it, which is as high as its rows and takes that from Layers,
 *                                  or what the person set by dragging the splitter above it, never below 120 px), so it stays where
 *                                  it is when the panels above it change height with the selection; 'top' = in the scrolling part
 *     build(app) { return { el, destroy() } },   build the panel's content once; subscribe to app events (app.on) and
 *                                                unsubscribe in destroy()
 *   });
 *
 * The right column shows exactly the registered panels, each in the collapsible frame (panel.js); the Window menu gets one
 * checked entry per panel. Part B adds a panel with one file under src/app/panels/ and one import line in panels/index.js.
 */

const defs = new Map();

export function registerPanel(def) {
  if (!def || typeof def !== 'object') throw new Error('registerPanel needs an object');
  if (typeof def.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(def.id)) throw new Error(`Panel id "${String(def.id)}" must be lower case words ("properties")`);
  if (typeof def.title !== 'string' || !def.title || def.title !== def.title.toUpperCase()) throw new Error(`Panel ${def.id}: the title must be in CAPITALS ("${String(def.title)}")`);
  if (typeof def.build !== 'function') throw new Error(`Panel ${def.id} needs a build(app) function`);
  if (def.dock !== undefined && def.dock !== 'top' && def.dock !== 'bottom') throw new Error(`Panel ${def.id}: dock must be 'top' or 'bottom'`);
  if (defs.has(def.id)) throw new Error(`Panel ${def.id} is already registered`);
  defs.set(def.id, Object.freeze({ order: 500, grow: false, dock: 'top', ...def }));
  return defs.get(def.id); // the registered definition, like registerTool
}

/** Every registered panel, in column order. */
export const listPanels = () => [...defs.values()].sort((a, b) => a.order - b.order);

export const getPanelDef = (id) => defs.get(id);

/** "Properties" for the Window menu: the title written in capitals, in the case a menu uses. */
export const panelLabel = (def) => def.title.charAt(0) + def.title.slice(1).toLowerCase();
