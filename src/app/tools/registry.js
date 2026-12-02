/**
 * The tool registry. A tool is registered once, at import time, with a plain object:
 *
 *   registerTool({
 *     id: 'select', title: 'Selection', key: 'v', icon: 'select', order: 10,   // strip order: lowest first (Selection 10, Hand 900, Zoom 910)
 *     cursor: 'default',                  // a CSS cursor, or a function (tool) => cursor for the state it is in
 *     hint: 'Click to select ...',        // the status bar words while the tool is active (function (tool) => text also fine): the gestures and
 *                                         // modifier keys, at most MAX_HINT characters, no full stop at the end
 *     tip: 'Drag a corner to scale ...',  // optional: what does not fit the hint; it goes under the name in the tool button's tooltip
 *     activate() {}, deactivate() {},     // this.app is the workspace's app object; deactivate also runs when the workspace is destroyed
 *     cancel() {},                        // drop a gesture in progress: called before another tool is picked, on Undo / Redo, when a new
 *                                         // drawing replaces this one, when the pointer is cancelled, and when the workspace is destroyed
 *     onPointerDown(e, pt) {}, onPointerMove(e, pt) {}, onPointerUp(e, pt) {},   // pt = document inches, Y up; e = the pointer event
 *     onKeyDown(e) {}, onKeyUp(e) {},     // return true when the key was used
 *     onSpace(down, e) {},                // Space went down (down = true) or up while this tool is active, before the workspace turns it into
 *                                         // the Hand. Return true to take it: Space then does not pan, and the up call follows when it is let
 *                                         // go (the Pen and the shape tools use it to move the point or shape being placed). Return anything
 *                                         // else (or leave the member out) and Space pans; the up call is only made for a Space the tool took
 *     onToolDoubleClick(app) {},          // the person double-clicked this tool's button in the strip (the Hand fits the artboard, the Zoom
 *                                         // goes to 100%); the tool is not told about the single clicks that came before: they picked it
 *     drawOverlay(ctx, view) {},          // ctx is in CSS pixels; use view.toScreen(pt). The drawing is drawn again when the document, the
 *                                         // selection, the view or the preview change, and when `this.app.requestRender()` asks: moving the pointer
 *                                         // alone only moves the markers on the rulers, so a tool whose overlay follows the pointer (a rubber
 *                                         // band, a snap marker) calls requestRender() in onPointerMove
 *     options: { build(app) { return element; } },    // optional: a bar at the top of the drawing area while the tool is active; build runs
 *                                         // each time the tool is picked and may return one element or a list (laid out side by side, 8px apart;
 *                                         // use the bar's classes: .jdv-plabel for a caption, .jdv-input.short for a field, .jdv-btn.small)
 *   });
 *
 * The strip shows exactly the registered tools. Each workspace gets its own instance (Object.create(def) with `app` set), so two
 * workspaces on one page never share a tool's state. Part B adds its tools with one registerTool call per file and one import
 * line in tools/index.js.
 */

/** The longest hint a tool may have, in characters: the longest hint of JD PDF (the status bar stays one line beside the zoom readout). */
export const MAX_HINT = 91;

const defs = new Map();

export function registerTool(def) {
  if (!def || typeof def !== 'object') throw new Error('registerTool needs an object');
  if (typeof def.id !== 'string' || !/^[a-z][a-z0-9-]*$/.test(def.id)) throw new Error(`Tool id "${String(def.id)}" must be lower case words ("select", "anchor-point")`);
  if (typeof def.title !== 'string' || !def.title) throw new Error(`Tool ${def.id} needs a title`);
  if (typeof def.icon !== 'string' || !def.icon) throw new Error(`Tool ${def.id} needs an icon name`);
  if (def.key != null && !/^[a-z0-9\\\[\]'`,./;=-]$/i.test(def.key) && !/^shift\+[a-z]$/i.test(def.key)) throw new Error(`Tool ${def.id}: key "${def.key}" must be one character or Shift+letter`);
  if (def.tip != null && (typeof def.tip !== 'string' || !def.tip)) throw new Error(`Tool ${def.id}: tip must be a sentence`);
  if (defs.has(def.id)) throw new Error(`Tool ${def.id} is already registered`);
  defs.set(def.id, { order: 500, ...def }); // not frozen: an instance assigns its own state (this.drag = ...) over the definition's defaults
  return defs.get(def.id);
}

/** Every registered tool, in strip order. */
export function listTools() {
  return [...defs.values()].sort((a, b) => a.order - b.order);
}

export const getToolDef = (id) => defs.get(id);

/** A fresh instance of a tool for one workspace. */
export function instantiateTool(def, app) {
  const t = Object.create(def);
  t.app = app;
  return t;
}

/** The key as the tooltip, the flyout and the shortcuts dialog write it: "V", "Shift+C", "+" (a tool may give `keyLabel` when its key is stored another way). */
export function toolKeyLabel(def) {
  if (!def.key) return '';
  if (def.keyLabel) return String(def.keyLabel);
  const k = String(def.key);
  return k.length === 1 ? k.toUpperCase() : k.replace(/^shift\+/i, 'Shift+').replace(/\+([a-z])$/, (m, c) => '+' + c.toUpperCase());
}

/** The tool's name and key: "Selection (V)". */
export function toolTitle(def) {
  return def.key ? `${def.title} (${toolKeyLabel(def)})` : def.title;
}

/** The tooltip of a tool's button: its name and key, and under them what the status bar hint has no room for (the tool's `tip`). */
export const toolTooltip = (def) => (def.tip ? `${toolTitle(def)}\n${def.tip}` : toolTitle(def));
