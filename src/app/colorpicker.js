/**
 * The colour picker: a small popover that opens under a swatch button (Fill, Stroke, a layer's colour chip).
 *
 *   openColorPicker({ anchor, color, allowNone, onCommit })
 *     anchor     the element the popover opens under
 *     color      '#rrggbb' (any text parseColor reads), null (none), or 'mixed' (the selection has several)
 *     allowNone  show the None button (fill and stroke can be none; a layer color cannot)
 *     onCommit   called with '#rrggbb' or null (None) when the user has chosen: a swatch click, the hex field (Enter or leaving it),
 *                a slider let go, a number typed, None. A slider being dragged only changes the preview, so one drag is ONE change
 *                to the drawing (one undo step).
 * The popover is a menu frame (showPopup): it closes on a press outside it, Escape or the next menu.
 */
import { h, showPopup } from './dom.js';
import { parseColor, toRgb, fromRgb } from '../core/color.js';
import swatches from '../data/swatches.json' with { type: 'json' };

const CHANNELS = [['r', 'Red'], ['g', 'Green'], ['b', 'Blue']];

export function openColorPicker({ anchor, color = '#000000', allowNone = true, onCommit, onClose } = {}) {
  const mixed = color === 'mixed';
  let cur = mixed || color === null ? null : parseColor(color);
  const chip = h('span.jdv-picker-chip');
  const hex = h('input.jdv-input.jdv-picker-hex', { type: 'text', spellcheck: false, autocomplete: 'off', maxLength: 9, 'aria-label': 'Hex color', placeholder: '#rrggbb' });
  const rows = CHANNELS.map(([key, name]) => {
    const range = h('input.jdv-range.jdv-picker-range', { type: 'range', min: 0, max: 255, step: 1, 'aria-label': name });
    const num = h('input.jdv-input.jdv-picker-num', { type: 'text', inputMode: 'numeric', spellcheck: false, autocomplete: 'off', 'aria-label': `${name} (0 to 255)` });
    return { key, name, range, num, el: h('div.jdv-picker-row', h('span.jdv-plabel', key.toUpperCase()), range, num) };
  });

  /** Shows `c` ('#rrggbb' or null) in the chip, the hex field, the sliders and the numbers. */
  function paint(c) {
    const rgb = c ? toRgb(c) : { r: 0, g: 0, b: 0 };
    chip.className = `jdv-picker-chip${c ? '' : mixed && cur === null && !committedNone ? ' mixed' : ' none'}`;
    chip.style.background = c || '';
    if (document.activeElement !== hex) hex.value = c || '';
    for (const r of rows) {
      r.range.value = String(rgb[r.key]);
      if (document.activeElement !== r.num) r.num.value = c ? String(rgb[r.key]) : '';
      const lo = { ...rgb, [r.key]: 0 };
      const hi = { ...rgb, [r.key]: 255 };
      r.range.style.background = `linear-gradient(to right, ${fromRgb(lo)}, ${fromRgb(hi)})`;
    }
  }
  let committedNone = false;

  function commit(c) {
    cur = c;
    committedNone = c === null;
    paint(cur);
    onCommit?.(c);
  }

  // hex field
  const commitHex = () => {
    const raw = hex.value.trim();
    if (raw === '') { paint(cur); return; }
    const c = parseColor(raw);
    if (!c) { hex.classList.add('bad'); paint(cur); return; }
    hex.classList.remove('bad');
    if (c !== cur) commit(c);
    else paint(cur);
  };
  hex.addEventListener('change', commitHex);
  hex.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { commitHex(); e.stopPropagation(); }
    if (e.key === 'Escape') e.stopPropagation(); // the popup's own Escape closes it
  });
  hex.addEventListener('input', () => hex.classList.toggle('bad', hex.value.trim() !== '' && !parseColor(hex.value.trim())));

  // sliders and numbers
  const current = () => toRgb(cur) || { r: 0, g: 0, b: 0 };
  for (const r of rows) {
    r.range.addEventListener('input', () => {
      const rgb = { ...current(), [r.key]: Number(r.range.value) };
      const c = fromRgb(rgb);
      cur = c; // preview only: the drawing changes when the slider is let go
      committedNone = false;
      paint(c);
    });
    r.range.addEventListener('change', () => commit(fromRgb({ ...current(), [r.key]: Number(r.range.value) })));
    const commitNum = () => {
      const raw = r.num.value.trim();
      if (!/^\d{1,3}$/.test(raw) || Number(raw) > 255) { paint(cur); return; }
      commit(fromRgb({ ...current(), [r.key]: Number(raw) }));
    };
    r.num.addEventListener('change', commitNum);
    r.num.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { commitNum(); e.stopPropagation(); }
    });
  }

  // swatches, by group
  const groups = [...new Set(swatches.map((s) => s.group))];
  const swatchEls = groups.map((g) => h('div.jdv-picker-group',
    h('div.jdv-psec', g),
    h('div.jdv-swatches', swatches.filter((s) => s.group === g).map((s) => h('button.jdv-sw', {
      type: 'button', title: `${s.name} ${s.color}`, 'aria-label': s.name, style: { background: s.color }, dataset: { color: s.color },
      onclick: () => commit(s.color),
    })))));

  const none = allowNone ? h('button.jdv-btn.small.jdv-picker-none', { type: 'button', title: 'No color', onclick: () => commit(null) }, 'None') : null;
  const el = h('div.jdv-menu.jdv-picker', { role: 'dialog', 'aria-label': 'Color' },
    h('div.jdv-picker-top', chip, hex, none),
    rows.map((r) => r.el),
    swatchEls);
  paint(cur);
  const r = anchor?.getBoundingClientRect?.() || { left: 40, bottom: 40 };
  showPopup(el, r.left, r.bottom + 2, { onClose, owner: 'colorpicker' });
  return el;
}
