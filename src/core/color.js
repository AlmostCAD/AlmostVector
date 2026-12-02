// L0 · Colours. The document stores every colour as '#rrggbb' (lower case). This module turns what people type or paste
// (#abc, #aabbcc, rgb(...), a few CSS names) into that form, and converts to and from RGB and HSB (the sliders).

/** CSS colour names accepted by parseColor (the 16 basic ones plus a few the shop and SVG files use). */
export const COLOR_NAMES = {
  black: '#000000',
  silver: '#c0c0c0',
  gray: '#808080',
  grey: '#808080',
  white: '#ffffff',
  maroon: '#800000',
  red: '#ff0000',
  purple: '#800080',
  fuchsia: '#ff00ff',
  magenta: '#ff00ff',
  green: '#008000',
  lime: '#00ff00',
  olive: '#808000',
  yellow: '#ffff00',
  navy: '#000080',
  blue: '#0000ff',
  teal: '#008080',
  aqua: '#00ffff',
  cyan: '#00ffff',
  orange: '#ffa500',
  pink: '#ffc0cb',
  brown: '#a52a2a',
  gold: '#ffd700',
  lightgray: '#d3d3d3',
  lightgrey: '#d3d3d3',
  darkgray: '#a9a9a9',
  darkgrey: '#a9a9a9',
  dimgray: '#696969',
  dimgrey: '#696969',
};

const hex2 = (n) => n.toString(16).padStart(2, '0');
const clampByte = (n) => Math.min(255, Math.max(0, Math.round(n)));

/**
 * Anything colour-like -> '#rrggbb' (lower case), or null when it is not a colour.
 * Accepts #abc, #aabbcc (the # may be left out), #rgba / #rrggbbaa (alpha dropped), rgb(255, 0, 0), rgb(100%, 0%, 0%),
 * rgba(...) (alpha dropped) and the names in COLOR_NAMES. 'none' and 'transparent' are not colours (null).
 */
export function parseColor(input) {
  if (typeof input !== 'string') return null;
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (Object.prototype.hasOwnProperty.call(COLOR_NAMES, s)) return COLOR_NAMES[s];
  let m = /^#?([0-9a-f]{3})$/.exec(s) || /^#([0-9a-f]{4})$/.exec(s);
  if (m) {
    const h = m[1];
    return `#${h[0]}${h[0]}${h[1]}${h[1]}${h[2]}${h[2]}`;
  }
  m = /^#?([0-9a-f]{6})$/.exec(s) || /^#([0-9a-f]{8})$/.exec(s);
  if (m) return `#${m[1].slice(0, 6)}`;
  m = /^rgba?\(\s*([^)]*)\)$/.exec(s);
  if (m) {
    const parts = m[1].split(/\s*[,\s/]\s*/).filter((x) => x !== '');
    if (parts.length < 3 || parts.length > 4) return null;
    const ch = [];
    for (let i = 0; i < 3; i++) {
      const pm = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(%?)$/.exec(parts[i]);
      if (!pm) return null;
      const v = Number(pm[1]);
      ch.push(clampByte(pm[2] ? (v * 255) / 100 : v));
    }
    return `#${hex2(ch[0])}${hex2(ch[1])}${hex2(ch[2])}`;
  }
  return null;
}

/** Colour -> { r, g, b } with integer channels 0-255, or null when it is not a colour. */
export function toRgb(color) {
  const hex = parseColor(color);
  if (!hex) return null;
  return { r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16) };
}

/** fromRgb(r, g, b) or fromRgb({ r, g, b }) or fromRgb([r, g, b]) -> '#rrggbb' (channels 0-255, rounded and clamped). */
export function fromRgb(r, g, b) {
  if (r !== null && typeof r === 'object') {
    const o = r;
    if (Array.isArray(o)) [r, g, b] = o;
    else ({ r, g, b } = o);
  }
  if (![r, g, b].every(Number.isFinite)) return null;
  return `#${hex2(clampByte(r))}${hex2(clampByte(g))}${hex2(clampByte(b))}`;
}

/**
 * Colour -> { h, s, b } as the colour sliders show it: hue in degrees [0, 360), saturation and brightness in percent
 * [0, 100] (not rounded). Greys have h = 0 and s = 0. null when it is not a colour.
 */
export function toHsb(color) {
  const rgb = toRgb(color);
  if (!rgb) return null;
  const r = rgb.r / 255;
  const g = rgb.g / 255;
  const b = rgb.b / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : (d / max) * 100, b: max * 100 };
}

/** fromHsb({ h, s, b }) -> '#rrggbb'; h in degrees (any value, wrapped), s and b in percent (clamped to 0-100). */
export function fromHsb(hsb) {
  if (!hsb || ![hsb.h, hsb.s, hsb.b].every(Number.isFinite)) return null;
  const h = (((hsb.h % 360) + 360) % 360) / 60;
  const s = Math.min(100, Math.max(0, hsb.s)) / 100;
  const v = Math.min(100, Math.max(0, hsb.b)) / 100;
  const c = v * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 1) [r, g, b] = [c, x, 0];
  else if (h < 2) [r, g, b] = [x, c, 0];
  else if (h < 3) [r, g, b] = [0, c, x];
  else if (h < 4) [r, g, b] = [0, x, c];
  else if (h < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return fromRgb((r + m) * 255, (g + m) * 255, (b + m) * 255);
}
