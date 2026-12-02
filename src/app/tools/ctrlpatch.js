/**
 * Ctrl in a drawing tool is the last selection tool for as long as it is held (TOOL-06, CM-8). This file runs after every tool is registered
 * (tools/index.js imports it last) and wraps the pointer and key handlers of the tools listed in HANDED: a press with Ctrl down (and Alt not)
 * is handed to a private instance of the selection tool used last (ctrlselect.js), the moves and the release follow it, Ctrl alone gives its
 * arrow and its overlay, and the drawing tool is never left - so on release it is simply active again. Only the ACTIVE tool does this
 * (the Pen and the others that use a tool as a helper are not changed by it); the Pen has its own Ctrl (it grabs points) and is not listed.
 *
 * Ctrl in the Selection and Group Selection tools is Direct Selection (select.js), in Direct Selection the Selection tool.
 */
import { getToolDef, instantiateTool, listTools } from './registry.js';
import { isolatedId, exitIsolation } from '../isolation.js';
import { lastSelectionTool } from './ctrlselect.js';

/** The tools that give way to a selection tool while Ctrl is held. */
export const HANDED = Object.freeze(['line', 'rect', 'ellipse', 'polygon', 'star', 'pencil', 'scissors', 'direct']);

const isCtrl = (e) => !!(e.ctrlKey || e.metaKey) && !e.altKey;

/** The event as the selection tool is to see it: Ctrl is the key that brought it in, so it is not down for the tool itself (it would hand the gesture on to Direct Selection). */
const withoutCtrl = (e) => new Proxy(e, {
  get(target, key) {
    if (key === 'ctrlKey' || key === 'metaKey') return false;
    const v = target[key];
    return typeof v === 'function' ? v.bind(target) : v;
  },
});

/** The tool Ctrl gives, as this tool's own instance of it. */
function giver(tool) {
  const want = tool.id === 'direct' ? 'select' : lastSelectionTool(tool.app);
  const id = want === tool.id ? 'select' : want;
  const def = getToolDef(id);
  if (!def) return null;
  tool.ctrlTools ||= new Map();
  let t = tool.ctrlTools.get(id);
  if (!t) {
    t = instantiateTool(def, tool.app);
    tool.ctrlTools.set(id, t);
  }
  return t;
}

function wrap(def) {
  const was = {};
  for (const k of ['onPointerDown', 'onPointerMove', 'onPointerUp', 'onKeyDown', 'onKeyUp', 'drawOverlay', 'cancel', 'cursor', 'deactivate']) was[k] = def[k];
  const active = (t) => t.app.tool === t; // a helper instance of this tool (the Pen's) is not the tool in use: it behaves as before

  def.onPointerDown = function onPointerDown(e, pt) {
    if (active(this) && !this.ctrlHand && isCtrl(e)) {
      const g = giver(this);
      if (g) {
        was.cancel?.call(this);
        this.app.setPreview(null);
        this.ctrlHand = g;
        g.onPointerDown(withoutCtrl(e), pt);
        return undefined;
      }
    }
    return was.onPointerDown?.call(this, e, pt);
  };
  def.onPointerMove = function onPointerMove(e, pt) {
    if (this.ctrlHand) return this.ctrlHand.onPointerMove(withoutCtrl(e), pt);
    if (active(this) && !this.drag && isCtrl(e)) {
      const g = giver(this);
      if (g) {
        this.app.setHover(null);
        return g.onPointerMove(withoutCtrl(e), pt); // Ctrl held with no button down: the selection tool's hover and arrow
      }
    }
    return was.onPointerMove?.call(this, e, pt);
  };
  def.onPointerUp = function onPointerUp(e, pt) {
    if (this.ctrlHand) {
      const g = this.ctrlHand;
      this.ctrlHand = null;
      g.onPointerUp(withoutCtrl(e), pt);
      return undefined;
    }
    return was.onPointerUp?.call(this, e, pt);
  };
  def.onKeyDown = function onKeyDown(e) {
    if (this.ctrlHand) return e.key === 'Control' || e.key === 'Meta' ? false : this.ctrlHand.onKeyDown?.(withoutCtrl(e)) ?? false;
    if (active(this) && (e.key === 'Control' || e.key === 'Meta') && !this.drag) {
      this.ctrlKeyDown = true;
      this.app.requestRender();
      this.refreshCtrlCursor();
    }
    return was.onKeyDown?.call(this, e) ?? false;
  };
  def.onKeyUp = function onKeyUp(e) {
    if (this.ctrlHand) {
      if (e.key === 'Control' || e.key === 'Meta') this.ctrlKeyDown = false;
      else this.ctrlHand.onKeyUp?.(withoutCtrl(e));
      return false;
    }
    if (e.key === 'Control' || e.key === 'Meta') {
      this.ctrlKeyDown = false;
      giver(this)?.onPointerLeave?.();
      this.app.requestRender();
      this.refreshCtrlCursor();
    }
    return was.onKeyUp?.call(this, e) ?? false;
  };
  def.refreshCtrlCursor = function refreshCtrlCursor() {
    const canvas = this.app.stage?.canvas;
    if (!canvas) return;
    const c = typeof this.cursor === 'function' ? this.cursor() : this.cursor || 'default';
    if (canvas.style.cursor !== c) canvas.style.cursor = c;
  };
  def.drawOverlay = function drawOverlay(ctx, view) {
    if (this.ctrlHand || (this.ctrlKeyDown && !this.drag)) {
      (this.ctrlHand || giver(this))?.drawOverlay?.(ctx, view);
      return undefined;
    }
    return was.drawOverlay?.call(this, ctx, view);
  };
  def.cancel = function cancel() {
    if (this.ctrlHand) {
      this.ctrlHand.cancel?.();
      this.ctrlHand = null;
    }
    return was.cancel?.call(this);
  };
  def.cursor = function cursor() {
    if (this.ctrlHand || (this.ctrlKeyDown && !this.drag)) return (this.ctrlHand || giver(this))?.cursor?.() || 'default';
    return typeof was.cursor === 'function' ? was.cursor.call(this) : was.cursor;
  };
  def.deactivate = function deactivate() {
    this.ctrlKeyDown = false;
    for (const t of this.ctrlTools?.values() || []) {
      t.cancel?.();
      t.deactivate?.();
    }
    return was.deactivate?.call(this);
  };
}

for (const id of HANDED) {
  const def = getToolDef(id);
  if (def) wrap(def);
}

/**
 * Esc leaves isolation mode in every tool (ISO-5, CM-6): when the tool has no use for the key (it returns false: no drag to drop, no path to end,
 * nothing selected for it to deselect), the isolated group is left, one level. The Selection, Group Selection, Direct Selection and Lasso tools do
 * this themselves (they leave it before they deselect).
 */
const OWN_ESCAPE = new Set(['select', 'group-select', 'direct', 'lasso']);
for (const def of listTools()) {
  if (OWN_ESCAPE.has(def.id)) continue;
  const was = def.onKeyDown;
  def.onKeyDown = function onKeyDown(e) {
    const esc = e.key === 'Escape' && this.app.tool === this && !this.drag && isolatedId(this.app);
    const had = esc && this.app.selection.items.length > 0;
    const used = was ? was.call(this, e) : false;
    // the tool had no use for the key, or only emptied the selection with it (the shape tools do): the group is left, as the Selection tool does
    if (esc && isolatedId(this.app) && (!used || (had && this.app.selection.items.length === 0))) {
      exitIsolation(this.app);
      return true;
    }
    return used;
  };
}
