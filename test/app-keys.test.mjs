// src/app/keys.js: shortcut text to a canonical form, keydown events to the same form, and back to the words a menu shows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normShortcut, keyName, shortcutLabel, isTypingTarget } from '../src/app/keys.js';

/** A keydown event as the browser gives it: key (what is typed), code (the physical key) and the modifiers. */
const ev = (key, code, mods = {}) => ({ key, code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods });

test('normShortcut: one canonical form whatever the order, spelling or case', () => {
  assert.equal(normShortcut('Ctrl+Shift+S'), 'ctrl+shift+s');
  assert.equal(normShortcut('Shift+Ctrl+S'), 'ctrl+shift+s');
  assert.equal(normShortcut('ctrl+shift+s'), 'ctrl+shift+s');
  assert.equal(normShortcut('Ctrl+Alt+P'), 'ctrl+alt+p');
  assert.equal(normShortcut('Alt+Ctrl+P'), 'ctrl+alt+p');
  assert.equal(normShortcut('Ctrl+Alt+Shift+Z'), 'ctrl+alt+shift+z');
  assert.equal(normShortcut('Cmd+S'), 'ctrl+s', 'Cmd is Ctrl');
  assert.equal(normShortcut('Option+S'), 'alt+s');
});

test('normShortcut: named keys, and the plus and minus keys written as text', () => {
  assert.equal(normShortcut('Del'), 'delete');
  assert.equal(normShortcut('Esc'), 'escape');
  assert.equal(normShortcut('PgUp'), 'pageup');
  assert.equal(normShortcut('Ctrl+Left'), 'ctrl+arrowleft');
  assert.equal(normShortcut('F6'), 'f6');
  assert.equal(normShortcut('Ctrl++'), 'ctrl+=', 'Ctrl and the plus key: the key is = (plus is Shift+=)');
  assert.equal(normShortcut('Ctrl+Shift++'), 'ctrl+shift+=');
  assert.equal(normShortcut('Ctrl+-'), 'ctrl+-');
  assert.equal(normShortcut("Ctrl+'"), "ctrl+'");
  assert.equal(normShortcut('Ctrl+['), 'ctrl+[');
  assert.equal(normShortcut('Ctrl+Shift+]'), 'ctrl+shift+]');
});

test('normShortcut: nothing readable gives an empty text', () => {
  assert.equal(normShortcut(''), '');
  assert.equal(normShortcut('   '), '');
  assert.equal(normShortcut(null), '');
  assert.equal(normShortcut(undefined), '');
  assert.equal(normShortcut('Ctrl+'), '', 'a modifier alone is not a shortcut');
  assert.equal(normShortcut('Ctrl+Shift'), '');
});

test('keyName: letters come from the key typed, so the shortcut is right on every keyboard layout', () => {
  assert.equal(keyName(ev('s', 'KeyS', { ctrlKey: true })), 'ctrl+s');
  assert.equal(keyName(ev('S', 'KeyS', { ctrlKey: true, shiftKey: true })), 'ctrl+shift+s');
  assert.equal(keyName(ev('z', 'KeyY', { ctrlKey: true })), 'ctrl+z', 'a layout that swaps Y and Z: the letter typed counts');
  assert.equal(keyName(ev('v', 'KeyV')), 'v');
  assert.equal(keyName(ev('s', 'KeyS', { metaKey: true })), 'ctrl+s', 'Cmd counts as Ctrl');
  assert.equal(keyName(ev('p', 'KeyP', { ctrlKey: true, altKey: true })), 'ctrl+alt+p');
});

test('keyName: digits and punctuation come from the physical key', () => {
  assert.equal(keyName(ev('0', 'Digit0', { ctrlKey: true })), 'ctrl+0');
  assert.equal(keyName(ev(')', 'Digit0', { ctrlKey: true, shiftKey: true })), 'ctrl+shift+0', 'Shift+0 on a US keyboard types ")": the key is still 0');
  assert.equal(keyName(ev('1', 'Numpad1', { ctrlKey: true })), 'ctrl+1');
  assert.equal(keyName(ev('=', 'Equal', { ctrlKey: true })), 'ctrl+=');
  assert.equal(keyName(ev('+', 'Equal', { ctrlKey: true, shiftKey: true })), 'ctrl+=', 'Ctrl and the plus sign: Shift was only how the plus was typed');
  assert.equal(keyName(ev('+', 'NumpadAdd', { ctrlKey: true })), 'ctrl+=');
  assert.equal(keyName(ev('-', 'Minus', { ctrlKey: true })), 'ctrl+-');
  assert.equal(keyName(ev('-', 'NumpadSubtract', { ctrlKey: true })), 'ctrl+-');
  assert.equal(keyName(ev("'", 'Quote', { ctrlKey: true })), "ctrl+'");
  assert.equal(keyName(ev('[', 'BracketLeft', { ctrlKey: true })), 'ctrl+[');
  assert.equal(keyName(ev('}', 'BracketRight', { ctrlKey: true, shiftKey: true })), 'ctrl+shift+]', 'Shift+Ctrl+] is the same key on every layout');
});

test('keyName: named keys, and a modifier on its own is no shortcut', () => {
  assert.equal(keyName(ev('Delete', 'Delete')), 'delete');
  assert.equal(keyName(ev('Backspace', 'Backspace')), 'backspace');
  assert.equal(keyName(ev('Escape', 'Escape')), 'escape');
  assert.equal(keyName(ev('ArrowLeft', 'ArrowLeft', { shiftKey: true })), 'shift+arrowleft');
  assert.equal(keyName(ev(' ', 'Space')), 'space');
  assert.equal(keyName(ev('F6', 'F6')), 'f6');
  assert.equal(keyName(ev('Control', 'ControlLeft', { ctrlKey: true })), '');
  assert.equal(keyName(ev('Shift', 'ShiftLeft', { shiftKey: true })), '');
  assert.equal(keyName(ev('Alt', 'AltLeft', { altKey: true })), '');
  assert.equal(keyName(ev('Meta', 'MetaLeft', { metaKey: true })), '');
});

test('what a menu writes finds what a key press makes (every kind of shortcut the program has)', () => {
  const pairs = [
    ['Ctrl+S', ev('s', 'KeyS', { ctrlKey: true })],
    ['Ctrl+Shift+S', ev('S', 'KeyS', { ctrlKey: true, shiftKey: true })],
    ['Ctrl+Alt+P', ev('p', 'KeyP', { ctrlKey: true, altKey: true })],
    ['Ctrl++', ev('=', 'Equal', { ctrlKey: true })],
    ['Ctrl+-', ev('-', 'Minus', { ctrlKey: true })],
    ['Ctrl+0', ev('0', 'Digit0', { ctrlKey: true })],
    ["Ctrl+'", ev("'", 'Quote', { ctrlKey: true })],
    ['Del', ev('Delete', 'Delete')],
    ['F6', ev('F6', 'F6')],
  ];
  for (const [text, e] of pairs) assert.equal(normShortcut(text), keyName(e), text);
});

test('shortcutLabel: the words a menu shows (Ctrl first, plus key as +, Del, PgUp)', () => {
  assert.equal(shortcutLabel('ctrl+shift+s'), 'Ctrl+Shift+S');
  assert.equal(shortcutLabel('ctrl+alt+p'), 'Ctrl+Alt+P');
  assert.equal(shortcutLabel('ctrl+='), 'Ctrl++');
  assert.equal(shortcutLabel('ctrl+-'), 'Ctrl+-');
  assert.equal(shortcutLabel('delete'), 'Del');
  assert.equal(shortcutLabel('pageup'), 'PgUp');
  assert.equal(shortcutLabel('arrowleft'), 'Left');
  assert.equal(shortcutLabel('f6'), 'F6');
  assert.equal(shortcutLabel('ctrl+0'), 'Ctrl+0');
  assert.equal(shortcutLabel("ctrl+'"), "Ctrl+'");
  assert.equal(shortcutLabel(''), '');
});

test('shortcutLabel and normShortcut agree: writing what a menu shows gives the same shortcut', () => {
  for (const t of ['Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Alt+P', 'Ctrl++', 'Ctrl+-', 'Ctrl+0', 'Ctrl+1', "Ctrl+'", 'Ctrl+Shift+]', 'Del', 'F6', 'Ctrl+Y', 'Ctrl+,']) {
    assert.equal(shortcutLabel(normShortcut(t)), t, `${t} survives a round trip`);
  }
});

test('isTypingTarget: text fields keep the keyboard, buttons and sliders do not count as typing', () => {
  const el = (tag, type, within) => ({
    closest(sel) {
      const matches = sel.split(',').map((s) => s.trim());
      const attr = tag === 'INPUT' ? 'input' : tag.toLowerCase();
      return matches.includes(attr) || within ? { tagName: tag, type } : null;
    },
  });
  assert.equal(isTypingTarget(null), false);
  assert.equal(isTypingTarget({}), false);
  assert.equal(isTypingTarget(el('INPUT', 'text')), true);
  assert.equal(isTypingTarget(el('INPUT', 'number')), true);
  assert.equal(isTypingTarget(el('TEXTAREA', undefined)), true);
  assert.equal(isTypingTarget(el('SELECT', undefined)), true);
  assert.equal(isTypingTarget(el('INPUT', 'checkbox')), false);
  assert.equal(isTypingTarget(el('INPUT', 'range')), false);
  assert.equal(isTypingTarget(el('INPUT', 'button')), false);
  assert.equal(isTypingTarget(el('DIV', undefined)), false);
});
