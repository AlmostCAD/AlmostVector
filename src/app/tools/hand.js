/**
 * Hand (H): drag anywhere to slide the drawing around. Space held or the middle button does the same with any tool (stage.js).
 * Double-clicking the tool's button fits the artboard in the window (the workspace calls onToolDoubleClick). Part of the navigation the
 * JDcad family shares.
 */
import { registerTool } from './registry.js';

registerTool({
  id: 'hand',
  title: 'Hand',
  key: 'h',
  icon: 'pan',
  order: 900,
  hint: 'Drag to move the drawing around. Space or the middle button does this with any tool',
  last: null,
  onToolDoubleClick(app) {
    app.fitArtboard();
  },
  cursor() {
    return this.last ? 'grabbing' : 'grab';
  },
  cancel() {
    this.last = null;
  },
  deactivate() {
    this.last = null;
  },
  onPointerDown(e) {
    this.last = [e.clientX, e.clientY];
  },
  onPointerMove(e) {
    if (!this.last) return;
    this.app.view.panBy(e.clientX - this.last[0], e.clientY - this.last[1]);
    this.last = [e.clientX, e.clientY];
  },
  onPointerUp() {
    this.last = null;
  },
});
