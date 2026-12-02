/**
 * Ctrl in a drawing tool is the last selection tool for as long as it is held (TOOL-06, CM-8): with the Rectangle (Ellipse, Polygon, Star,
 * Line Segment, Pencil, Scissors) active, a press with Ctrl down is a press of the Selection tool (or Direct Selection or Group Selection,
 * whichever was used last), and when Ctrl is let go the drawing tool is active again - it never stopped being. This file holds the memory of
 * the last selection tool; ctrlpatch.js hands the gestures over (it runs after every tool is registered).
 */
const lastSel = new WeakMap();

/** A selection tool became active: it is the one Ctrl gives from now on. */
export function noteSelectionTool(app, id) {
  lastSel.set(app, id);
}

/** The selection tool Ctrl gives in this app: 'select' until another was used. */
export const lastSelectionTool = (app) => lastSel.get(app) || 'select';
