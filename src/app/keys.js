/**
 * Keyboard shortcuts as text and as events. Pure functions (no DOM), so the catalog tests run them in Node.
 *
 *   normShortcut('Ctrl+Shift+S')  ->  'ctrl+shift+s'     the canonical form: modifiers in the order ctrl, alt, shift, then the key,
 *   normShortcut('Shift+Ctrl+S')  ->  'ctrl+shift+s'     all lower case; any order and spelling of the input gives the same result
 *   keyName(event)                ->  the canonical form of a keydown event (letters by the key, digits and punctuation by the
 *                                     physical key, so Shift+Ctrl+] is 'ctrl+shift+]' on every layout)
 *   shortcutLabel('ctrl+shift+s') ->  'Ctrl+Shift+S'     what a menu shows (JD PDF writes Ctrl first)
 *
 * Shortcut text follows JD PDF's `keys:` strings: Ctrl+Z, Ctrl+Shift+S, Del, PgUp, Alt+Left, Ctrl++ (Ctrl and the plus key).
 */

const MOD_ORDER = ['ctrl', 'alt', 'shift'];
const NAMES = {
  del: 'delete', delete: 'delete', backspace: 'backspace', esc: 'escape', escape: 'escape', enter: 'enter', return: 'enter', tab: 'tab', space: 'space', spacebar: 'space',
  pgup: 'pageup', pageup: 'pageup', pgdn: 'pagedown', pagedown: 'pagedown', home: 'home', end: 'end', ins: 'insert', insert: 'insert',
  left: 'arrowleft', right: 'arrowright', up: 'arrowup', down: 'arrowdown', arrowleft: 'arrowleft', arrowright: 'arrowright', arrowup: 'arrowup', arrowdown: 'arrowdown',
  plus: '=', '+': '=', minus: '-', '_': '-', equals: '=', control: 'ctrl', cmd: 'ctrl', command: 'ctrl', meta: 'ctrl', option: 'alt', opt: 'alt',
};
const CODE_KEYS = {
  BracketLeft: '[', BracketRight: ']', Equal: '=', Minus: '-', Quote: "'", Backquote: '`', Backslash: '\\', Comma: ',', Period: '.', Slash: '/', Semicolon: ';',
  NumpadAdd: '=', NumpadSubtract: '-', Space: 'space',
};

/** 'Ctrl+Shift+S' / 'Shift+Ctrl+S' / 'ctrl+shift+s' -> 'ctrl+shift+s'. '' for an empty or unreadable text. */
export function normShortcut(text) {
  const s = String(text ?? '').trim();
  if (!s) return '';
  // split on '+' but keep a trailing '+' as the key itself ('Ctrl++', 'Ctrl+Shift++')
  const parts = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '+' && cur !== '') { parts.push(cur); cur = ''; } else cur += s[i];
  }
  parts.push(cur);
  const mods = new Set();
  let key = '';
  for (const raw of parts) {
    const p = raw.trim().toLowerCase();
    if (!p) continue;
    const name = NAMES[p] ?? p;
    if (name === 'ctrl' || name === 'alt' || name === 'shift') mods.add(name);
    else key = name;
  }
  if (!key) return '';
  return [...MOD_ORDER.filter((m) => mods.has(m)), key].join('+');
}

/** The key of a keydown event as one lower-case name ('s', '5', ']', 'delete', 'arrowleft', 'f6', 'space'). */
function mainKey(e) {
  const key = typeof e.key === 'string' ? e.key : '';
  if (key.length === 1 && /[a-zA-Z]/.test(key)) return key.toLowerCase(); // letters by the key (right on every layout)
  const code = typeof e.code === 'string' ? e.code : '';
  let m = /^Digit(\d)$/.exec(code) || /^Numpad(\d)$/.exec(code);
  if (m) return m[1];
  if (CODE_KEYS[code]) return CODE_KEYS[code];
  if (key === ' ') return 'space';
  if (key.length === 1) return NAMES[key] ?? key.toLowerCase();
  return (NAMES[key.toLowerCase()] ?? key.toLowerCase());
}

/** The canonical shortcut text of a keydown event (see the top of the file). '' for a bare modifier key. */
export function keyName(e) {
  const k = mainKey(e);
  if (k === 'ctrl' || k === 'control' || k === 'shift' || k === 'alt' || k === 'meta' || k === '') return ''; // a modifier pressed on its own ('Control' reads as 'ctrl' here)
  const ctrl = !!(e.ctrlKey || e.metaKey);
  // '+' is Shift and the = key: when the key IS the plus sign (e.key '+', or '=' with Shift down: Playwright and some keyboards), Shift is not a
  // modifier the user chose, so Shift+= and + are one name
  const shift = !!e.shiftKey && k !== '=';
  return [ctrl ? 'ctrl' : '', e.altKey ? 'alt' : '', shift ? 'shift' : '', k].filter(Boolean).join('+');
}

const LABEL_WORDS = { delete: 'Del', pageup: 'PgUp', pagedown: 'PgDn', arrowleft: 'Left', arrowright: 'Right', arrowup: 'Up', arrowdown: 'Down', escape: 'Esc', space: 'Space', backspace: 'Backspace', enter: 'Enter', tab: 'Tab', home: 'Home', end: 'End', insert: 'Ins' };

/** What a menu shows for a shortcut: 'ctrl+shift+s' -> 'Ctrl+Shift+S', 'ctrl+=' -> 'Ctrl++', 'delete' -> 'Del'. */
export function shortcutLabel(text) {
  const n = normShortcut(text);
  if (!n) return '';
  const parts = n === '+' ? ['+'] : n.split(/\+(?!$)/);
  return parts.map((p) => {
    if (p === 'ctrl') return 'Ctrl';
    if (p === 'alt') return 'Alt';
    if (p === 'shift') return 'Shift';
    if (p === '=') return '+';
    if (LABEL_WORDS[p]) return LABEL_WORDS[p];
    if (/^f\d{1,2}$/.test(p)) return p.toUpperCase();
    return p.length === 1 ? p.toUpperCase() : p;
  }).join('+');
}

/** True when a keydown happened in something the user types into (a field), where plain keys must stay with the field. */
export function isTypingTarget(el) {
  if (!el || typeof el.closest !== 'function') return false;
  const t = el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]');
  if (!t) return false;
  if (t.tagName === 'INPUT') return !['checkbox', 'radio', 'button', 'range', 'color'].includes(t.type);
  return true;
}
