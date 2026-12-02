/**
 * Eyedropper (I): click an object to copy its look (fill, stroke, opacity) onto everything selected (object.setStyle, one undo step).
 * Shift-click copies only the colour under the pointer, its fill if the pointer is on the fill, its stroke colour if it is on the line,
 * and sets it as the fill of the selection; the rest of the selection's look stays. With nothing selected it says what to do.
 */
import { registerTool } from './registry.js';
import { hitTest } from '../../core/doc/select.js';
import { findById } from '../docindex.js';
import { cursorFor } from '../cursors.js';

registerTool({
  id: 'eyedropper',
  title: 'Eyedropper',
  key: 'i',
  icon: 'eyedropper',
  order: 120,
  hint: 'Select what to paint, click an object to copy its look. Shift+click copies only the color',
  tip: 'The look is the fill, the line and the opacity. Shift+click copies only the color under the pointer',

  cursor() {
    return cursorFor('eyedropper');
  },

  deactivate() {
    this.app.setHover(null);
  },

  pick(pt) {
    const app = this.app;
    return hitTest(app.doc, pt, app.view.toDocLen(app.prefs.snapTolPx || 6), { mode: 'direct', selection: { items: [], anchors: {} }, outline: app.outline });
  },

  onPointerMove(e, pt) {
    const hit = this.pick(pt);
    this.app.setHover(hit ? hit.id : null);
  },

  onPointerDown(e, pt) {
    const app = this.app;
    const ids = app.selectedIds();
    if (!ids.length) {
      app.toast('Select the objects to paint first, then click the object to copy from', 'warn');
      return;
    }
    const hit = this.pick(pt);
    if (!hit) return;
    const style = findById(app.doc, hit.id)?.item.style;
    if (!style) return;
    if (e.shiftKey) {
      // the colour under the pointer: the line's when the pointer is on the line, else the fill's (or the line's when there is no fill)
      const paint = hit.kind === 'segment' || hit.kind === 'stroke' ? style.stroke || style.fill : style.fill || style.stroke;
      if (!paint) return;
      app.run('object.setStyle', { ids, style: { fill: { color: paint.color, opacity: paint.opacity } } });
      return;
    }
    app.run('object.setStyle', { ids, style: { fill: style.fill, stroke: style.stroke, opacity: style.opacity } });
  },

  onPointerLeave() {
    this.app.setHover(null);
  },

  onKeyDown(e) {
    if (e.key === 'Escape' && this.app.selection.items.length) {
      this.app.deselect();
      return true;
    }
    return false;
  },
});
