/**
 * Isolation mode (selection-transform.md ISO-1..6, decision D158): one group is worked on alone.
 *
 *   enterIsolation(app, groupId)   Object > Isolate Selected Group, or a double-click on a group with the Selection tool; a double-click on a
 *                                  member that is itself a group goes one level deeper (the levels are a stack)
 *   exitIsolation(app, { all })    Esc, a double-click on empty canvas, the "Exit Isolation" button of the bar; one level at a time
 *
 * While a group is isolated
 *   - everything outside it is drawn faded (render.js setIsolation) and cannot be picked: every tool's picking goes through `scopeFor(app)`
 *     (a group id) into core/doc/select.js (hitTest / hitStack / marquee / lassoPick `scope`), so the members of the group are the objects;
 *   - a bar at the top of the drawing area (the tool options bar's class) shows the path "Layer 1 > Group" and the button "Exit Isolation";
 *   - what is drawn lands in the group: the commands that make a new top-level object (object.add, path.create, path.fromPoints) are run
 *     through object.inGroup (core/commands/ingroup.js), still ONE undo step with their own text; `app.run` is wrapped on this app only,
 *     and only while isolated.
 * The state belongs to the app (a WeakMap): a new drawing (New, Open) leaves isolation, and so does losing the group (Undo, Delete).
 */
import { h } from './dom.js';
import { findById } from './docindex.js';
import { scopeOf } from '../core/doc/select.js';
import { setIsolation } from './render.js';

/** The commands that make a new top-level object: they run through object.inGroup while a group is isolated. */
export const ADDING_COMMANDS = Object.freeze(['object.add', 'path.create', 'path.fromPoints']);

const states = new WeakMap();

function stateOf(app, create = false) {
  let st = states.get(app);
  if (!st && create) {
    st = { stack: [], bar: null, crumb: null, offs: [], plainRun: null };
    states.set(app, st);
    st.offs.push(app.on('change', () => prune(app)));
    st.offs.push(app.on('session', () => {
      st.stack = [];
      refresh(app);
    }));
    st.offs.push(app.on('tool', () => placeBar(app)));
  }
  return st || null;
}

/** The levels entered, outermost first: group ids that still exist and can be worked in (a gone one takes the ones inside it away). */
function validStack(app, st) {
  const out = [];
  for (const id of st.stack) {
    if (!scopeOf(app.doc, id)) break;
    out.push(id);
  }
  return out;
}

/** Drops the levels whose group is gone (Undo, Delete, hidden, locked). */
function prune(app) {
  const st = stateOf(app);
  if (!st || !st.stack.length) return;
  const ok = validStack(app, st);
  if (ok.length !== st.stack.length) {
    st.stack = ok;
    refresh(app);
  }
}

/** The group id that is isolated now, or null. */
export function isolatedId(app) {
  const st = stateOf(app);
  if (!st || !st.stack.length) return null;
  const id = st.stack.at(-1);
  return scopeOf(app.doc, id) ? id : null;
}

/** What the picking functions of core/doc/select.js take as `scope`: the isolated group's id, or null. */
export const scopeFor = isolatedId;

/** The group ids entered, outermost first (a copy): each drawing keeps its own (drawings.js). */
export function isolationStack(app) {
  return [...(stateOf(app)?.stack || [])];
}

/** Puts the levels back when a drawing is brought up again; a group that is gone takes the ones inside it away. */
export function setIsolationStack(app, stack) {
  const st = stateOf(app, !!(stack && stack.length));
  if (!st) return;
  st.stack = [...(stack || [])];
  st.stack = validStack(app, st);
  refresh(app);
}

/** How deep isolation is (0 = not isolated). */
export function isolationDepth(app) {
  return stateOf(app)?.stack.length || 0;
}

/** The path the bar shows: [{ id, label }], the layer first, then each group entered. */
export function isolationPath(app) {
  const st = stateOf(app);
  if (!st || !st.stack.length) return [];
  const first = findById(app.doc, st.stack[0]);
  const out = first ? [{ id: first.layer.id, label: first.layer.name }] : [];
  for (const id of st.stack) {
    const f = findById(app.doc, id);
    if (f) out.push({ id, label: f.item.name || 'Group' });
  }
  return out;
}

/** Is this id inside (or equal to) the isolated group? Everything is "inside" when nothing is isolated. */
export function isInsideIsolation(app, id) {
  const top = isolatedId(app);
  if (!top) return true;
  if (id === top) return false; // the group itself is the room, not something in it
  const f = findById(app.doc, id);
  return !!f && f.chain.some((g) => g.id === top);
}

/** Can this item be isolated: a group that can be worked in. */
export function canIsolate(app, id) {
  const f = id ? findById(app.doc, id) : null;
  return !!f && f.item.type === 'group' && !!scopeOf(app.doc, id);
}

/** Enters the group (one level deeper when it lies in the isolated one). Resolves false, changing nothing, when it cannot be isolated. */
export function enterIsolation(app, groupId) {
  if (!canIsolate(app, groupId)) return false;
  const st = stateOf(app, true);
  const top = st.stack.at(-1);
  if (groupId === top) return true;
  if (top && isInsideIsolation(app, groupId)) st.stack.push(groupId);
  else st.stack = [groupId];
  app.deselect();
  refresh(app);
  return true;
}

/** Leaves one level (or all of them with `all`); the group that was left is selected. Returns false when nothing was isolated. */
export function exitIsolation(app, { all = false } = {}) {
  const st = stateOf(app);
  if (!st || !st.stack.length) return false;
  const left = st.stack.at(-1);
  if (all) st.stack = [];
  else st.stack.pop();
  refresh(app);
  if (findById(app.doc, left) && scopeOf(app.doc, left)) app.select([left]);
  else app.deselect();
  return true;
}

// ───────────────────────────── what isolation changes ─────────────────────────────

function refresh(app) {
  const st = stateOf(app);
  if (!st) return;
  const id = st.stack.length ? isolatedId(app) : null;
  if (app.stage?.canvas) setIsolation(app.stage.canvas, id);
  wrapRun(app, st, !!id);
  buildBar(app, st, !!id);
  app.emit('ui');
  app.requestRender();
}

/** While isolated, app.run sends the adding commands through object.inGroup (this app's own property; removed when isolation ends). */
function wrapRun(app, st, on) {
  if (on && !st.plainRun) {
    const plain = app.run;
    st.plainRun = plain;
    app.run = function runIsolated(id, params = {}, opts) {
      const group = isolatedId(app);
      if (!group || !ADDING_COMMANDS.includes(id)) return plain.call(app, id, params, opts);
      return plain.call(app, 'object.inGroup', { group, id, params }, opts);
    };
  } else if (!on && st.plainRun) {
    delete app.run; // the class method shows through again
    st.plainRun = null;
  }
}

function buildBar(app, st, on) {
  const host = app.stage?.el;
  if (!host) return;
  if (!on) {
    st.bar?.remove();
    st.bar = null;
    return;
  }
  if (!st.bar) {
    st.crumb = h('span.jdv-crumb');
    const exit = h('button.jdv-btn.small', { type: 'button', title: 'Leave the group and go back to the whole drawing (Esc)', onclick: () => { exitIsolation(app); app.stage?.canvas?.focus?.(); } }, 'Exit Isolation');
    st.bar = h('div.jdv-toolopts.jdv-isolation', { role: 'toolbar', 'aria-label': 'Isolation' }, st.crumb, exit);
    host.append(st.bar);
  }
  const parts = isolationPath(app).map((p) => p.label);
  st.crumb.textContent = parts.join(' > ');
  placeBar(app);
}

/** Under the tool options bar when the active tool has one (both sit at the top of the drawing area). */
function placeBar(app) {
  const st = stateOf(app);
  if (!st?.bar) return;
  const opts = app.stage?.optionsEl;
  const top = opts && !opts.hidden ? opts.offsetHeight : 0;
  st.bar.style.top = `${top}px`;
}

/** Is the isolation bar in the drawing area (for tests)? */
export function isolationBar(app) {
  return stateOf(app)?.bar || null;
}
