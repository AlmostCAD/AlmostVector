/**
 * Group Selection (no key, under Direct Selection in the strip): picks an object INSIDE a group, and each further click on it widens the
 * selection by one group, up to the outermost (selection-transform.md section 4, GRP-1..3). It is the Selection tool in every other way
 * (it is made from its definition): Shift adds or takes out, a drag moves the selection (Alt copies), the handles scale and turn, a marquee
 * picks whole objects. Alt (or Ctrl) held is Direct Selection for the gesture, Ctrl+Alt+click picks what is behind.
 *
 * While a group is isolated the widening stops below the isolated group: its members are the outermost level.
 */
import { registerTool } from './registry.js';
import { selectTool } from './select.js';
import { findById } from '../docindex.js';
import { scopeFor, exitIsolation } from '../isolation.js';
import { cursorFor } from '../cursors.js';
import '../selecticons.js';

registerTool({
  ...selectTool,
  id: 'group-select',
  title: 'Group Selection',
  key: undefined,
  icon: 'group-select',
  order: 21,
  hint: 'Click an object in a group, click again to add its group (Shift to add, Alt to grab points)',
  tip: 'Each click on the same object takes in the next group around it, up to the outermost. Drag to move, Shift adds, Ctrl+Alt+click picks what is behind',
  forwardTo: 'direct',
  forwardFor(ctrl, alt) {
    return ctrl !== alt ? 'direct' : null;
  },

  activate() {
    selectTool.activate.call(this);
    this.cursorName = cursorFor('direct');
  },

  /** The object itself, not the outermost group around it. */
  hit(pt) {
    const hit = selectTool.hit.call(this, pt);
    return hit && { ...hit, id: hit.leaf };
  },

  stackAt(pt) {
    return selectTool.stackAt.call(this, pt).map((h) => ({ ...h, id: h.leaf }));
  },

  /** The levels a click on this object goes through: [the object, the group around it, the group around that ...] up to the outermost allowed. */
  levels(leafId) {
    const f = findById(this.app.doc, leafId);
    if (!f) return [leafId];
    const scope = scopeFor(this.app);
    const groups = f.chain.map((g) => g.id);
    const from = scope ? groups.indexOf(scope) + 1 : 0; // inside isolation the isolated group is the room, not a level
    return [leafId, ...groups.slice(from).reverse()];
  },

  /** Remembers which object each press was on: widening goes on only while the clicks are on the same one. */
  onPointerDown(e, pt) {
    const hit = this.hit(pt);
    this.prevLeaf = this.curLeaf ?? null;
    this.curLeaf = hit ? hit.leaf : null;
    selectTool.onPointerDown.call(this, e, pt);
  },

  /** A click on the selected object: the group around it joins in (and again, up to the outermost). On another object of it: that object. */
  clickSelected(e, d, pt) {
    if (e.shiftKey || d.ids.length !== 1) return false;
    const hit = this.hit(pt);
    if (!hit) return false;
    const levels = this.levels(hit.leaf);
    const k = levels.indexOf(d.ids[0]);
    if (k < 0) return false;
    if (hit.leaf !== this.prevLeaf) {
      if (k > 0) this.app.select([hit.leaf]);
      return true;
    }
    if (k < levels.length - 1) {
      this.app.select([levels[k + 1]]);
      const f = findById(this.app.doc, hit.leaf);
      if (f) this.app.session.setActiveLayer(f.layer.id);
    }
    return true;
  },

  /**
   * A double-click is two quick clicks here: each one widens the selection (object, group, outer group), so a double-click never enters a
   * group (the Selection tool's double-click does). On empty canvas it still leaves one level of isolation.
   */
  doubleClick(pt) {
    return this.hit(pt) ? false : exitIsolation(this.app);
  },

  cursorForIntent(it, alt) {
    if (it.kind === 'handle') return it.handle.cur;
    if (it.kind === 'rotate') return selectTool.cursorForIntent.call(this, it, alt);
    if (it.kind === 'box' || (it.kind === 'object' && it.selId)) return cursorFor('direct', alt ? 'copy' : 'move');
    if (it.kind === 'object') return cursorFor('direct', alt ? 'copy' : 'path');
    return cursorFor('direct');
  },
});
