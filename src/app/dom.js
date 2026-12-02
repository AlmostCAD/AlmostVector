/**
 * Small DOM helpers, menus and modal dialogs for AlmostVector. A copy of JD PDF's src/ui/dom.js with the same API (h, ico,
 * setUiRoot, popupMenu, closeMenus, dialog, alertBox, confirmBox, promptBox, row, check, fmtDate, toast, busy) and `jdv-`
 * class names, so every menu, dialog and message here is built the way JD PDF's are. All elements live under the workspace
 * root so the module can sit inside the JDcad hub without its styles leaking.
 *
 * Added here (next to row and check, decisions.md D11): showPopup (the menu frame, also used by the colour picker),
 * numberField (a text field that reads and writes lengths in shop notation), busy, withHint (the sentence under a check box or a
 * radio button, one wrapper for both).
 */
import { icon } from './icons.js';
import { formatLength, parseLength, formatPt, parsePt, formatAngle, parseAngle, MAX_LENGTH } from '../core/units.js';

/** h('div.cls1.cls2', {attrs / on*: handlers / style: {}}, ...children) */
export function h(spec, attrs, ...children) {
  const [tag, ...cls] = spec.split('.');
  const e = document.createElement(tag || 'div');
  if (cls.length) e.className = cls.join(' ');
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return e;
}

export const ico = (name, cls = 'jdv-ico') => h(`span.${cls}`, { html: icon(name) });

let rootEl = null; // set by the workspace; document.body until then
const uiRoot = () => rootEl || document.body;
/** Where menus and dialogs are attached (the workspace root). */
export function setUiRoot(el) {
  rootEl = el;
}

// ───────────────────────────── menus and popups ─────────────────────────────

let openMenu = null;
export function closeMenus() {
  if (openMenu) {
    const m = openMenu;
    openMenu = null;
    m.el.remove();
    m.cleanup();
    m.onClose?.();
  }
}
/** True while a menu or popup is open (with `owner` given: while that owner's menu is open). */
export const isMenuOpen = (owner) => !!openMenu && (owner === undefined || openMenu.owner === owner);

/** Keys that are no key press of their own: a modifier held down, a lock key. */
const BARE_MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'OS']);

/**
 * Shows `el` (a `.jdv-menu` element) at client (x, y) and closes it on a press outside, Escape or the next menu.
 * `inside` is a selector for things outside the element that do not count as "outside" (the menu bar's buttons).
 * `keysClose` (the menus of popupMenu): any other key closes it too and goes no further, so a shortcut pressed while a menu is open
 * never acts on the drawing behind the menu (a popover with fields in it, the colour picker, keeps its keys).
 */
export function showPopup(el, x, y, { onClose, inside, owner, keysClose = false, onEdge, onKey } = {}) {
  closeMenus();
  uiRoot().appendChild(el);
  place(el, x, y);
  const onDown = (e) => {
    if (!e.target.closest('.jdv-menu') && !(inside && e.target.closest(inside))) closeMenus();
  };
  const onKeyDown = (e) => {
    if (onKey?.(e)) { // the caller's own keys (the menu bar's Alt+letter): they have the say before the menu does
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (keysClose && !e.ctrlKey && !e.altKey && !e.metaKey && menuKey(el, e, onEdge)) {
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    if (e.key === 'Escape' || (keysClose && !BARE_MODIFIERS.has(e.key))) {
      e.stopPropagation();
      if (e.key !== 'Escape') e.preventDefault();
      closeMenus();
    }
  };
  const menu = { el, onClose, owner, cleanup: () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKeyDown, true); } };
  // Listening from this moment (not from the next tick): the press that opened the popup has been through the capture phase of the
  // document already, so it cannot close what it opened, and a key pressed right after opening is not lost.
  document.addEventListener('pointerdown', onDown, true);
  document.addEventListener('keydown', onKeyDown, true);
  openMenu = menu;
  return el;
}

/**
 * Pops a menu at client (x, y). items: [{label, icon, keys, run, disabled, checked, radio, swatch, header, sub: [items]} | '-'].
 * Options: minWidth, onClose (called when it closes, however), inside (see showPopup), owner (see isMenuOpen), markFirst (mark the first row),
 * onEdge(dir) (Left from the menu itself gives -1, Right on a row with no submenu gives 1: the menu bar opens the neighbouring menu),
 * onKey(event) (answer true to take a key before the menu sees it).
 * Keys while it is open (CTX-05): Up / Down move over the enabled rows, Right / Left open / close a submenu, Enter chooses, Escape closes;
 * any other key (a shortcut, a tool letter) closes it and does nothing else.
 */
export function popupMenu(items, x, y, { minWidth = 180, onClose, inside, owner, onEdge, onKey, markFirst = false } = {}) {
  const el = buildMenu(items);
  el.style.minWidth = `${minWidth}px`;
  showPopup(el, x, y, { onClose, inside, owner, keysClose: true, onEdge, onKey });
  if (markFirst) setHot(el, enabledRows(el)[0]); // opened by the keyboard: the first row is marked
  return el;
}

/** The menu level the keyboard is in: the deepest open submenu, else the menu itself. */
function menuLevel(el) {
  let level = el;
  for (let sub = level.querySelector(':scope > .jdv-menu.sub'); sub; sub = level.querySelector(':scope > .jdv-menu.sub')) level = sub;
  return level;
}
const enabledRows = (level) => [...level.querySelectorAll(':scope > .jdv-menu-item:not(.disabled)')];
function setHot(level, row) {
  for (const r of level.querySelectorAll(':scope > .jdv-menu-item.hot')) r.classList.remove('hot');
  row?.classList.add('hot');
  row?.scrollIntoView?.({ block: 'nearest' });
}

/**
 * The keys of an open popupMenu (CTX-05): Up / Down move over the enabled rows (separators, headers and greyed-out rows are skipped, the
 * ends wrap), Right opens the submenu of the row and Left closes it, Enter (or Space) chooses the row, Home / End go to the first / last
 * row. Escape and every other key are the caller's (they close the menu). Returns true when the key was used.
 */
function menuKey(root, e, onEdge) {
  const k = e.key;
  if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Enter', ' ', 'Home', 'End'].includes(k) || e.shiftKey) return false;
  const level = menuLevel(root);
  const rows = enabledRows(level);
  const hot = level.querySelector(':scope > .jdv-menu-item.hot');
  if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
    if (!rows.length) return true;
    const at = rows.indexOf(hot);
    let to;
    if (k === 'Home') to = 0;
    else if (k === 'End') to = rows.length - 1;
    else if (at < 0) to = k === 'ArrowDown' ? 0 : rows.length - 1;
    else to = (at + (k === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length;
    setHot(level, rows[to]);
    return true;
  }
  if (k === 'ArrowRight') {
    if (hot?.openSub) hot.openSub(true);
    else onEdge?.(1);
    return true;
  }
  if (k === 'ArrowLeft') {
    if (level !== root) {
      const parent = level.parentElement;
      level.remove();
      setHot(parent, parent.querySelector(':scope > .jdv-menu-item.has-sub.hot') || null);
    } else onEdge?.(-1);
    return true;
  }
  // Enter / Space
  if (!hot) return k === ' '; // Space with nothing marked does nothing; Enter falls through and closes the menu like any key
  if (hot.openSub) hot.openSub(true);
  else hot.click();
  return true;
}

function place(el, x, y) {
  const r = el.getBoundingClientRect();
  const W = window.innerWidth;
  const H = window.innerHeight;
  el.style.left = `${Math.max(4, Math.min(x, W - r.width - 4))}px`;
  el.style.top = `${Math.max(4, Math.min(y, H - r.height - 4))}px`;
}

function buildMenu(items) {
  const el = h('div.jdv-menu');
  for (const it of items) {
    if (!it) continue;
    if (it === '-') {
      el.appendChild(h('div.jdv-menu-sep'));
      continue;
    }
    if (it.header) {
      el.appendChild(h('div.jdv-menu-head', it.header));
      continue;
    }
    const checkable = typeof it.checked === 'boolean'; // a switch (or, with `radio`, one choice of several): the check mark is its state, said to a screen reader as well
    const row = h('div.jdv-menu-item', { class: `jdv-menu-item${it.disabled ? ' disabled' : ''}${it.sub ? ' has-sub' : ''}`, role: checkable ? (it.radio ? 'menuitemradio' : 'menuitemcheckbox') : 'menuitem', 'aria-checked': checkable ? String(it.checked) : null, 'aria-disabled': it.disabled ? 'true' : null, dataset: it.id ? { id: it.id } : null },
      h('span.jdv-menu-ico', it.icon ? { html: icon(it.icon) } : it.checked ? { html: icon('check') } : null),
      h('span.jdv-menu-label', it.label),
      h('span.jdv-menu-keys', it.keys || ''),
      it.sub ? h('span.jdv-menu-caret', '▸') : null);
    if (it.swatch) row.querySelector('.jdv-menu-ico').innerHTML = `<i style="background:${it.swatch}"></i>`;
    if (it.sub) {
      // opens the submenu beside the row; `byKey` puts the mark on its first row (a pointer leaves it unmarked until it moves)
      row.openSub = (byKey = false) => {
        el.querySelectorAll(':scope > .jdv-menu.sub').forEach((s) => s.remove());
        if (it.disabled) return;
        const subEl = buildMenu(it.sub);
        subEl.classList.add('sub');
        el.appendChild(subEl);
        const r = row.getBoundingClientRect();
        subEl.style.position = 'fixed';
        place(subEl, r.right - 2, r.top - 4);
        if (byKey) {
          setHot(el, row);
          setHot(subEl, enabledRows(subEl)[0]);
        }
      };
      row.addEventListener('pointerenter', () => {
        if (!it.disabled) setHot(el, row);
        row.openSub();
      });
    } else if (!it.disabled) {
      row.addEventListener('pointerenter', () => {
        el.querySelectorAll(':scope > .jdv-menu.sub').forEach((s) => s.remove());
        setHot(el, row);
      });
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenus();
        it.run?.();
      });
    }
    el.appendChild(row);
  }
  return el;
}

// ───────────────────────────── dialogs ─────────────────────────────

/**
 * Modal dialog. Resolves the clicked button's value (Esc / X = null). `body` = element; `validate()` may return an
 * error string to keep the dialog open on the primary button (or on a button with `validate: true`).
 */
export function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }, { label: 'Cancel', value: null }], width = 420, validate, onOpen }) {
  return new Promise((resolve) => {
    closeMenus();
    const err = h('div.jdv-dlg-err', { role: 'alert' });
    const box = h('div.jdv-dlg', { style: { width: `${width}px` }, role: 'dialog', 'aria-label': title },
      h('div.jdv-dlg-head', h('span', title), h('button.jdv-dlg-x', { title: 'Close', html: icon('close'), onclick: () => done(null) })),
      h('div.jdv-dlg-body', body),
      err,
      h('div.jdv-dlg-btns', buttons.map((b) => h(`button.jdv-btn${b.primary ? '.primary' : ''}${b.danger ? '.danger' : ''}`, {
        onclick: () => {
          if ((b.primary || b.validate) && validate) {
            const msg = validate(b.value);
            if (msg) {
              err.textContent = msg;
              return;
            }
          }
          done(b.value);
        },
      }, b.label))));
    box.addEventListener('input', () => { err.textContent = ''; }); // typing goes on: the old complaint is out of date
    const shade = h('div.jdv-shade', box);
    let x0;
    let y0;
    box.querySelector('.jdv-dlg-head').addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      const r = box.getBoundingClientRect();
      x0 = e.clientX - r.left;
      y0 = e.clientY - r.top;
      const mv = (ev) => {
        box.style.position = 'fixed';
        box.style.margin = '0';
        box.style.left = `${ev.clientX - x0}px`;
        box.style.top = `${ev.clientY - y0}px`;
      };
      const up = () => {
        document.removeEventListener('pointermove', mv);
        document.removeEventListener('pointerup', up);
      };
      document.addEventListener('pointermove', mv);
      document.addEventListener('pointerup', up);
    });
    // keys go to the dialog on top (also when the focus was lost: another dialog closed)
    const onKey = (e) => {
      if (topDialog() !== shade || menuOpen()) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        done(null);
      } else if (e.key === 'Enter' && !e.target.closest?.('textarea') && !e.target.closest?.('button')) {
        e.stopPropagation();
        e.preventDefault();
        box.querySelector('.jdv-btn.primary')?.click();
      }
    };
    document.addEventListener('keydown', onKey, true);
    function done(v) {
      document.removeEventListener('keydown', onKey, true);
      shade.remove();
      focusDialog(topDialog()); // the dialog under it gets the keyboard back
      resolve(v);
    }
    uiRoot().appendChild(shade);
    onOpen?.(box);
    const first = box.querySelector('.jdv-dlg-body input:not([type=checkbox]):not([type=radio]), .jdv-dlg-body textarea, .jdv-dlg-body select');
    (first || box.querySelector('.jdv-btn.primary'))?.focus();
    if (first?.select) first.select();
  });
}

/** Puts a message on the error line of the dialog `el` is in (a field's onError in a dialog); '' clears it. */
export function dialogError(el, message) {
  const line = el?.closest?.('.jdv-dlg')?.querySelector('.jdv-dlg-err');
  if (line) line.textContent = message;
}
/** numberField's onError for a field in a dialog: the message goes on the dialog's error line. */
export const dialogFieldError = (message, input) => dialogError(input, message);

/** The dialog on top, or null. */
const topDialog = () => [...uiRoot().querySelectorAll('.jdv-shade')].at(-1) || null;
const menuOpen = () => !!openMenu;
/** True while any dialog is open (the workspace's key handler stays out of the way). */
export const dialogOpen = () => !!topDialog();

/** Puts the keyboard into a dialog (its first field, else its main button) unless it already has it. */
export function focusDialog(shade) {
  if (!shade || shade.contains(document.activeElement)) return;
  const box = shade.querySelector('.jdv-dlg');
  const first = box?.querySelector('.jdv-dlg-body input:not([type=checkbox]):not([type=radio]):not([readonly]), .jdv-dlg-body textarea, .jdv-dlg-body select');
  (first || box?.querySelector('.jdv-btn.primary'))?.focus({ preventScroll: true });
}

export const alertBox = (title, message) => dialog({ title, body: h('div.jdv-dlg-text', message), buttons: [{ label: 'OK', value: true, primary: true }] });
export const confirmBox = (title, message, ok = 'OK', danger = false) => dialog({ title, body: h('div.jdv-dlg-text', message), buttons: [{ label: ok, value: true, primary: true, danger }, { label: 'Cancel', value: null }] });

/** One-line text prompt. */
export async function promptBox(title, label, value = '', { password = false } = {}) {
  const input = h('input.jdv-input', { type: password ? 'password' : 'text', value });
  const v = await dialog({ title, body: h('label.jdv-field', h('span', label), input) });
  return v ? input.value : null;
}

/** Labeled form row; the hint is text or an element (a <small> that changes). */
export const row = (label, control, hint) => h('label.jdv-field', h('span', label), control, hint ? (hint instanceof Node ? hint : h('small', hint)) : null);

/** A choice's line (a check box or a radio button with its label) with a sentence under it that says what the choice does. */
export const withHint = (line, hint) => h('div.jdv-choice', line, h('small', hint));

/**
 * On / off option of a dialog: { input, el } (label.jdv-chk.row with a plain sentence). `title` is the tooltip; `hint` is a sentence under
 * the label for an option that needs explaining (the way radio() in dialogs/fields.js does it).
 */
export function check(label, checked = true, title = null, hint = null) {
  const input = h('input', { type: 'checkbox', checked });
  const line = h('label.jdv-chk.row', { title }, input, label);
  return { input, el: hint ? withHint(line, hint) : line };
}

/** Date and time of an ISO date or a time stamp for lists and replies: "10/7/2026 11:04 AM" ('' when not a date). */
export function fmtDate(iso) {
  const d = new Date(iso);
  return Number.isFinite(d.getTime()) ? `${d.toLocaleDateString()} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
}

/** The most messages that stand at the bottom of the window at once: a fourth one sends the oldest away at once (the times stay as they were). */
export const MAX_TOASTS = 3;

/**
 * How long a message stays before it starts to fade, in ms: 2.6 s for a done / warn / info message, twice that for an error, so the
 * words of what went wrong can be read. The family has no one time (JD PDF 2.6 s, JDcad 3.8 s): these are kept on purpose.
 */
const STAY_MS = 2600;
const STAY_ERROR_MS = 5200;
const FADE_MS = 600;

/** Short-lived message at the bottom of the window. kind: '' (done), 'error', 'warn', 'info'. */
export function toast(text, kind = '') {
  const t = h(`div.jdv-toast${kind ? '.' + kind : ''}`, { role: kind === 'error' ? 'alert' : 'status' }, text);
  // one holder, so two messages in a row stand one above the other instead of on top of each other
  let holder = uiRoot().querySelector(':scope > .jdv-toasts');
  if (!holder) {
    holder = h('div.jdv-toasts');
    uiRoot().appendChild(holder);
  }
  holder.appendChild(t);
  while (holder.childElementCount > MAX_TOASTS) holder.firstElementChild.remove(); // the oldest leave first
  const stay = kind === 'error' ? STAY_ERROR_MS : STAY_MS;
  setTimeout(() => t.classList.add('out'), stay);
  setTimeout(() => {
    t.remove();
    if (!holder.childElementCount) holder.remove();
  }, stay + FADE_MS);
  return t;
}

/** Busy overlay; returns a function that removes it. busy.text('Reading 3 of 27…') changes the words. */
export function busy(text) {
  const label = h('span', text);
  const el = h('div.jdv-busy', h('div.jdv-busy-box', h('i.jdv-spin'), label));
  uiRoot().appendChild(el);
  const done = () => el.remove();
  done.text = (t) => { label.textContent = t; };
  return done;
}

// ───────────────────────────── fields that read shop notation ─────────────────────────────

/** MAX_LENGTH as a person reads it in the display unit ("10,000\"", "254,000 mm"); `kind` 'pt' is a stroke weight, shown in points. */
export function lengthLimit(kind = 'length', units = 'frac') {
  const text = kind === 'pt' ? formatPt(MAX_LENGTH) : formatLength(MAX_LENGTH, { units });
  return text.replace(/^\d+/, (digits) => Number(digits).toLocaleString('en-US'));
}

/** What a number field says about a length beyond MAX_LENGTH: how far lengths may go, either way. */
export const lengthTooLarge = (kind, units) => `lengths go up to ${lengthLimit(kind, units)} either way`;

/** Typed text kept short enough for a message line. */
export const brief = (raw) => (raw.length > 28 ? `${raw.slice(0, 27)}…` : raw);

/**
 * How far Up / Down steps a number field (PROP-06), in the field's own units (inches, radians, 0..1). A length steps by what
 * `setFieldSteps({ length: () => nudge })` says (the workspace gives the keyboard nudge distance; 1/16" until then); the others by one
 * point, one degree, one, one, one percent. Shift steps ten times as far. A field can set its own with numberField's `step`.
 */
let fieldSteps = null;
export function setFieldSteps(steps) {
  fieldSteps = steps || null;
}
const STEP = {
  length: () => {
    const v = fieldSteps?.length?.();
    return typeof v === 'number' && v > 0 ? v : 1 / 16;
  },
  pt: () => 1 / 72,
  angle: () => Math.PI / 180,
  number: () => 1,
  int: () => 1,
  percent: () => 0.01,
};
/** A stepped value without the float dust of the adding (3.0625 + 0.0625 is exact, 0.1 + 0.2 is not): to 9 decimals. */
const tidy = (v) => Math.round(v * 1e9) / 1e9;

const KINDS = {
  /** inches shown in the display unit, typed as 3-1/8, 25mm, 2'-6" ... Lengths stop at MAX_LENGTH either way (`limited`). */
  length: { read: (s, o) => parseLength(s, { units: o.units() }), show: (v, o) => formatLength(v, { units: o.units() }), what: 'a length', limited: true },
  /** inches shown in points (stroke weights) */
  pt: { read: (s) => parsePt(s), show: (v) => formatPt(v), what: 'a weight in points', limited: true },
  /** radians shown in degrees */
  angle: { read: (s) => parseAngle(s), show: (v) => formatAngle(v, { places: 2 }), what: 'an angle in degrees' },
  /** plain numbers */
  number: { read: (s) => (/^\s*[-+]?(\d+\.?\d*|\.\d+)\s*$/.test(s) ? Number(s) : NaN), show: (v) => String(Math.round(v * 1e6) / 1e6), what: 'a number' },
  /** whole numbers */
  int: { read: (s) => (/^\s*[-+]?\d+\s*$/.test(s) ? Number(s) : NaN), show: (v) => String(Math.round(v)), what: 'a whole number' },
  /** 0..1 shown as a percentage */
  percent: { read: (s) => { const n = Number(String(s).replace('%', '').trim()); return String(s).trim() === '' ? NaN : n / 100; }, show: (v) => `${Math.round(v * 1000) / 10}%`, what: 'a percentage' },
};

/**
 * A text field for one number. The stored value is in the program's own units (inches, radians, 0..1); the text is in the
 * display unit and accepts shop notation (`3-1/8`, `25mm`, `2'-6"`) through core/units.js.
 *   numberField({ kind: 'length' | 'pt' | 'angle' | 'number' | 'int' | 'percent', value, units: () => 'frac', min, max, positive,
 *                 mixed, placeholder, onCommit(value), onError(message, input), keepBad, title, cls, width, step })
 * Returns { el, input, set(value, mixed), read(), commit(), refresh() }.
 *   - Enter or leaving the field commits (onCommit with the number); Escape puts the old text back and leaves the field.
 *     After Enter the field is left too, so the next Ctrl+Z undoes the drawing, not the typing.
 *   - Up / Down step the number (Shift: ten steps) and commit it, one command per press: `step` (a number, or a function giving one, in the field's
 *     own units) or the default of its kind (setFieldSteps above). A field that holds a bad text or says Mixed does not step.
 *   - A length or weight beyond MAX_LENGTH (10,000 in either way) is refused in words like any other bad entry: one message, the old number stays.
 *   - A text that is not a number, or is outside min / max (`positive`: above zero), calls onError (a message in a panel, the
 *     dialog's error line in a dialog: dialogFieldError) and puts the old text back. In a dialog (`keepBad: true`) the text stays,
 *     the field is marked, and read() is NaN, so OK refuses it: a dialog never closes on something the person typed and we dropped.
 *   - read() gives the number in the field right now (NaN when it is not one): a dialog's OK reads it before `change` has fired.
 */
export function numberField({ kind = 'length', value = NaN, units = () => 'frac', min = -Infinity, max = Infinity, positive = false, mixed = false, placeholder = '', onCommit, onError, keepBad = false, title, cls = '', width, step } = {}) {
  const k = KINDS[kind];
  if (!k) throw new Error(`numberField: unknown kind ${kind}`);
  const o = { units };
  const input = h('input', { class: `jdv-input${cls ? ' ' + cls : ''}`, type: 'text', spellcheck: false, autocomplete: 'off', title: title || null, style: width ? { width: `${width}px` } : null });
  let current = value;
  let isMixed = mixed;
  const show = () => {
    input.value = isMixed || !Number.isFinite(current) ? '' : k.show(current, o);
    input.dataset.shown = input.value; // what the field itself wrote: a different text means somebody typed (the workspace's Undo key looks)
    input.placeholder = isMixed ? 'Mixed' : placeholder;
  };
  const problem = (n, raw) => {
    if (k.limited && Math.abs(n) > MAX_LENGTH) return `"${brief(raw)}" is too large: ${lengthTooLarge(kind, units())}`; // one message, the old number stays
    if (positive && !(n > 0)) return `${k.show(n, o)} is not allowed here: enter ${k.what} above zero`;
    if (n < min || n > max) {
      const lo = Number.isFinite(min) ? k.show(min, o) : null;
      const hi = Number.isFinite(max) ? k.show(max, o) : null;
      const range = lo && hi ? `between ${lo} and ${hi}` : lo ? `${lo} or more` : `${hi} or less`;
      return `${k.show(n, o)} is outside the allowed range: enter ${k.what} ${range}`;
    }
    return '';
  };
  const read = () => {
    const raw = input.value.trim();
    if (raw === '') return isMixed ? NaN : current; // untouched mixed field: no number
    // the text is what show() wrote: the exact number, not what the text rounds it to (1.5875 mm is 0.06249999999999999 in)
    if (!isMixed && Number.isFinite(current) && input.value === input.dataset.shown) return current;
    const n = k.read(raw, o);
    return Number.isFinite(n) ? n : NaN;
  };
  const refuse = (message) => {
    onError?.(message, input);
    if (keepBad) input.classList.add('bad');
    else show();
  };
  const commit = () => {
    const raw = input.value.trim();
    if (raw === '') { show(); return; }
    const n = k.read(raw, o);
    if (!Number.isFinite(n)) {
      refuse(`"${brief(raw)}" is not ${k.what}`);
      return;
    }
    const bad = problem(n, raw);
    if (bad) {
      refuse(bad);
      return;
    }
    accept(n);
  };
  /** A good number n goes in: the field shows it and onCommit hears it (once; the same number again is nothing to do). */
  function accept(n) {
    input.classList.remove('bad');
    if (!isMixed && Number.isFinite(current) && Math.abs(n - current) <= 1e-9) { show(); return; } // same number, nothing to do
    current = n;
    isMixed = false;
    show();
    onCommit?.(n);
    // The panel may have answered the edit by setting the field to what is now true (a "turn by" field goes back to 0). While the
    // field still has the focus set() leaves the text alone, and the `change` that follows Enter + blur would read the old text
    // and do the edit a second time. So put the text in line with the number again.
    show();
  }
  /** Up / Down: the number moves by one step (Shift: ten), inside the field's limits, and is committed at once. */
  function stepBy(dir, times) {
    const base = read();
    if (!Number.isFinite(base)) return; // Mixed, or a text that is no number: nothing to step from
    const size = typeof step === 'function' ? step() : typeof step === 'number' ? step : STEP[kind]();
    let n = tidy(base + dir * times * size);
    if (k.limited) n = Math.min(MAX_LENGTH, Math.max(-MAX_LENGTH, n));
    n = Math.min(max, Math.max(min, n));
    if (positive && !(n > 0)) return; // it stops at the edge instead of refusing
    accept(n);
    if (document.activeElement === input) input.select();
  }
  input.addEventListener('change', commit);
  input.addEventListener('input', () => input.classList.remove('bad'));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      commit();
      e.stopPropagation();
      input.blur();
    } else if (e.key === 'Escape') {
      show();
      input.classList.remove('bad');
      input.blur();
      e.stopPropagation();
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault(); // the caret does not jump to the start or the end
      e.stopPropagation();
      stepBy(e.key === 'ArrowUp' ? 1 : -1, e.shiftKey ? 10 : 1);
    }
  });
  input.addEventListener('focus', () => input.select());
  show();
  return {
    el: input, input, read, commit,
    set(v, m = false) {
      current = v;
      isMixed = m;
      const focused = document.activeElement === input;
      if (focused && input.value !== input.dataset.shown) return; // somebody is typing here: leave the text alone
      show();
      if (focused) input.select();
    },
    refresh() { show(); },
  };
}
