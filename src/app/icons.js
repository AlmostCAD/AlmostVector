/* AlmostVector icon set. Original drawings in the style of the JDcad ribbon command icons (same family as JD PDF).
 * Every icon is an inline SVG string on a 32x32 grid (sized by CSS), no ids, no external refs.
 * GLYPHS (chevron-down, chevron-right, plus, minus, close) use currentColor so CSS can tint them; all others use the fixed palette.
 * Accent rules: blue = selection / view / length, orange = thing being added, red = delete / remove, green = OK, yellow = note.
 * Dark outline strokes get a faint white halo (built automatically in svg()) so they read on a dark navy toolbar too.
 * Part B adds its tools' icons with registerIcons({ name: svgString }) from the same builders (exported below as `draw`).
 */

const K = '#4a5560'; // outline
const L = '#d9dde2'; // lit face
const M = '#b9c0c8'; // mid face
const D = '#9aa4af'; // shaded face
const S = '#7a8794'; // mid-tone line work, reads on both #f6f7f9 and #222e3b
const B = '#2f8fd8', O = '#f08a24', R = '#d9483b', G = '#3aa655', P = '#d02090', Y = '#f7d33a';
const BT = '#cfe6f8', OT = '#fbdcb8', RT = '#f6c9c4', GT = '#c9e9d2', YT = '#fbeba6', PINK = '#f4a7b5';
const W = '#ffffff', PAPER = '#eceff2';
const DASH = 'stroke-dasharray="3 2.4"';
const fillA = 'fill-opacity=".25"';

const r1 = (n) => Math.round(n * 10) / 10;
const xy = (a) => r1(a[0]) + ',' + r1(a[1]);
const xys = (a) => a.map(xy).join(' ');
const att = (f, s, w, x) => `fill="${f}" stroke="${s}" stroke-width="${w}"${x ? ' ' + x : ''}`;

/** Light halo copy of every dark-outline element, drawn first so it only shows outside the shapes. */
const halo = (b) => b.replace(/<(path|rect|circle|ellipse|line|polygon|polyline)\b([^>]*?)\/>/g, (m, tag, a) => {
  if (a.indexOf('stroke="' + K + '"') < 0) return '';
  const w = /stroke-width="([\d.]+)"/.exec(a);
  const g = a.replace(/\s(fill|stroke|stroke-width|stroke-opacity|fill-opacity|stroke-dasharray)="[^"]*"/g, '');
  return `<${tag}${g} fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="${r1((w ? +w[1] : 1.2) + 1.8)}"/>`;
});
const svg0 = (b) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" stroke-linecap="round" stroke-linejoin="round">${b}</svg>`;
const svg = (b) => svg0(halo(b) + b);

const pg = (a, f = L, s = K, w = 1.2, x) => `<polygon points="${xys(a)}" ${att(f, s, w, x)}/>`;
const pl = (a, s = K, w = 1.2, x) => `<polyline points="${xys(a)}" ${att('none', s, w, x)}/>`;
const pa = (d, f = 'none', s = K, w = 1.2, x) => `<path d="${d}" ${att(f, s, w, x)}/>`;
const ci = (cx, cy, r, f = 'none', s = K, w = 1.2, x) => `<circle cx="${r1(cx)}" cy="${r1(cy)}" r="${r1(r)}" ${att(f, s, w, x)}/>`;
const el = (cx, cy, rx, ry, f = 'none', s = K, w = 1.2, x) => `<ellipse cx="${r1(cx)}" cy="${r1(cy)}" rx="${r1(rx)}" ry="${r1(ry)}" ${att(f, s, w, x)}/>`;
const rc = (x0, y0, w0, h0, f = L, s = K, w = 1.2, rx = 0, x) => `<rect x="${r1(x0)}" y="${r1(y0)}" width="${r1(w0)}" height="${r1(h0)}"${rx ? ` rx="${rx}"` : ''} ${att(f, s, w, x)}/>`;
const ln = (x1, y1, x2, y2, s = K, w = 1.2, x) => `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" ${att('none', s, w, x)}/>`;
const grp = (b, t) => `<g transform="${t}">${b}</g>`;

const head = (bx, by, tx, ty, c, hw = 2.6) => {
  const dx = tx - bx, dy = ty - by, d = Math.hypot(dx, dy) || 1, nx = -dy / d * hw, ny = dx / d * hw;
  return pg([[tx, ty], [bx + nx, by + ny], [bx - nx, by - ny]], c, c, 1);
};
/** Straight arrow with filled head at (x2,y2). */
function ar(x1, y1, x2, y2, c = O, w = 2, hs = 4.4) {
  const d = Math.hypot(x2 - x1, y2 - y1) || 1, bx = x2 - (x2 - x1) / d * hs, by = y2 - (y2 - y1) / d * hs;
  return ln(x1, y1, bx, by, c, w) + head(bx, by, x2, y2, c, hs * 0.62);
}
const ar2 = (x1, y1, x2, y2, c, w, hs) => ar(x1, y1, x2, y2, c, w, hs) + ar(x2, y2, x1, y1, c, w, hs);
const arcD = (cx, cy, r, a0, a1) => {
  const t = (a) => [cx + r * Math.cos(a * Math.PI / 180), cy - r * Math.sin(a * Math.PI / 180)];
  return `M${xy(t(a0))}A${r},${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 0 : 1} ${xy(t(a1))}`;
};
function arcAr(cx, cy, r, a0, a1, c = O, w = 2, hs = 4.4) {
  const dir = a1 > a0 ? 1 : -1, a1b = a1 - dir * (hs / r) * 180 / Math.PI;
  const t = (a) => [cx + r * Math.cos(a * Math.PI / 180), cy - r * Math.sin(a * Math.PI / 180)];
  const b = t(a1b), e = t(a1);
  return pa(arcD(cx, cy, r, a0, a1b), 'none', c, w) + head(b[0], b[1], e[0], e[1], c, hs * 0.62);
}

const dt = (x, y, c = B) => ci(x, y, 2, W, c, 1.4);
const xmark = (x, y, c = R, r = 6) => ci(x, y, r, c, W, 1.2) + ln(x - r * 0.38, y - r * 0.38, x + r * 0.38, y + r * 0.38, W, 1.9) + ln(x + r * 0.38, y - r * 0.38, x - r * 0.38, y + r * 0.38, W, 1.9);
const plusB = (x, y, c = O, r = 6) => ci(x, y, r, c, W, 1.2) + ln(x - r * 0.5, y, x + r * 0.5, y, W, 1.9) + ln(x, y - r * 0.5, x, y + r * 0.5, W, 1.9);

/** Page with a folded corner. */
const pageD = (x, y, w, h, f) => `M${x},${y}H${x + w - f}L${x + w},${y + f}V${y + h}H${x}Z`;
const page = (x, y, w, h, f = 5, fill = PAPER, st = K) =>
  pa(pageD(x, y, w, h, f), fill, st, 1.3) + pa(`M${x + w - f},${y}V${y + f}H${x + w}`, M, st, 1.1);
/** n text lines starting at (x,y), width w, spacing g (last one shorter). */
const tl = (x, y, w, n, g, c = S, sw = 1.4) => Array.from({ length: n }, (_, i) => ln(x, y + i * g, x + (i === n - 1 && n > 1 ? w * 0.6 : w), y + i * g, c, sw)).join('');

/** Pen / marker body, tip at the origin of its group, leaning right by ang degrees. */
const penG = (tx, ty, ang, body = L, tip = R, len = 15) =>
  grp(pg([[0, 0], [-2.5, -5.5], [2.5, -5.5]], tip, K, 1.1) + rc(-2.5, -len, 5, len - 5.5, body, K, 1.1) + rc(-2.5, -len - 2.4, 5, 3, M, K, 1.1, 1), `translate(${tx} ${ty}) rotate(${ang})`);

/** Magnifier: lens centre (cx,cy), radius r, handle to lower right. */
const mag = (cx, cy, r, fill = BT) => {
  const a = Math.PI / 4, x1 = cx + (r + 0.6) * Math.cos(a), y1 = cy + (r + 0.6) * Math.sin(a);
  return ln(x1, y1, x1 + 7.4, y1 + 7.4, K, 3.8) + ci(cx, cy, r, fill, K, 2) + pa(`M${r1(cx - r * 0.55)},${r1(cy - r * 0.15)}A${r1(r * 0.6)},${r1(r * 0.6)} 0 0 1 ${r1(cx - r * 0.1)},${r1(cy - r * 0.58)}`, 'none', W, 1.5);
};

const floppy = () =>
  pg([[5, 5], [23, 5], [27, 9], [27, 27], [5, 27]], B, K, 1.3) + rc(10, 5, 11, 7, L, K, 1.1) + rc(16.5, 6.4, 2.6, 4.2, K, K, 0.8) +
  rc(9, 16, 14, 11, PAPER, K, 1.1) + ln(11.5, 20, 20.5, 20, S, 1.2) + ln(11.5, 23.4, 20.5, 23.4, S, 1.2);

/** Dual-page "stack" icons helpers. */
const gearPath = (cx, cy, ro, ri, n) => {
  const st = 360 / n, pts = [];
  for (let i = 0; i < n; i++) {
    for (const [da, r] of [[-0.3, ri], [-0.15, ro], [0.15, ro], [0.3, ri]]) {
      const a = (i + da) * st * Math.PI / 180;
      pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
    }
  }
  return 'M' + pts.map(xy).join('L') + 'Z';
};

const target = (x, y, c = O) => ci(x, y, 3.3, W, c, 1.7) + ln(x - 6, y, x + 6, y, c, 1.4) + ln(x, y - 6, x, y + 6, c, 1.4);

const gl = (b, w = 2.6) => svg0(`<g fill="none" stroke="currentColor" stroke-width="${w}">${b}</g>`);
const gp = (d) => `<path d="${d}"/>`;

const ICONS = {
  // ---------------------------------------------------------------- file
  'new': svg(page(5, 3, 18, 24, 5) + plusB(23, 23.5, O, 6.5)),
  'open': svg(pa('M3,11H11L13.2,13.5H26V26H3Z', M, K, 1.3) + pg([[3, 26], [6.2, 16.5], [29, 16.5], [25.8, 26]], L, K, 1.3) + ar(20, 13, 20, 2.5, O, 2.4, 5.2)),
  'save': svg(floppy()),
  'saveas': svg(grp(floppy(), 'translate(-1.5 -1.5) scale(.82)') + penG(17.5, 29.5, 34, O, K, 13)),
  'close': gl(gp('M8,8L24,24M24,8L8,24'), 2.8),
  'undo': svg(pa('M10,13H19A6.5,6.5 0 0 1 19,26H11', 'none', K, 2.6) + head(14.5, 13, 5.5, 13, K, 4)),
  'redo': svg(pa('M22,13H13A6.5,6.5 0 0 0 13,26H21', 'none', K, 2.6) + head(17.5, 13, 26.5, 13, K, 4)),
  'settings': svg(pa(gearPath(16, 16, 12.5, 9.6, 8) + `M16,11.2A4.8,4.8 0 1 0 16,20.8A4.8,4.8 0 1 0 16,11.2Z`, M, K, 1.4, 'fill-rule="evenodd"')),
  'info': svg(ci(16, 16, 12, B, K, 1.3) + ci(16, 9.6, 1.9, W, 'none', 0) + ln(16, 14, 16, 23, W, 3)),
  'keyboard': svg(rc(2.5, 8, 27, 16, PAPER, K, 1.4, 2.5) + [[6, 12], [11, 12], [16, 12], [21, 12], [8.5, 16.5], [13.5, 16.5], [18.5, 16.5], [23.5, 16.5]].map(([x, y]) => rc(x, y, 3.2, 2.8, M, K, 0.8, 0.6)).join('') + rc(9, 20.2, 14, 2, L, K, 0.8, 0.6)),

  // ---------------------------------------------------------------- tools
  'select': svg(pg([[8, 3.5], [8, 25], [13.2, 20.3], [16.8, 28.2], [20.6, 26.4], [17, 18.8], [23.8, 18.8]], PAPER, K, 1.5) + rc(21.5, 4.5, 5, 5, W, B, 1.4)),
  'pan': svg(pa('M11,28C8.5,26.5 6.6,23 5,19A1.8,1.8 0 0 1 8.3,17.8L11,21.5V8A1.8,1.8 0 0 1 14.6,8V5A1.8,1.8 0 0 1 18.2,5V7A1.8,1.8 0 0 1 21.8,7V11A1.8,1.8 0 0 1 25.4,11V21C25.4,25 23,28 19,28Z', PAPER, K, 1.4) +
    ln(14.6, 8, 14.6, 17, S, 1.1) + ln(18.2, 6.5, 18.2, 17, S, 1.1) + ln(21.8, 9, 21.8, 17, S, 1.1)),
  'zoom': svg(mag(13, 13, 9.5)),
  'zoom-in': svg(mag(13, 13, 9.5) + ln(8.5, 13, 17.5, 13, B, 2.4) + ln(13, 8.5, 13, 17.5, B, 2.4)),
  'zoom-out': svg(mag(13, 13, 9.5) + ln(8.5, 13, 17.5, 13, B, 2.4)),
  'fit-page': svg(pa('M3,10V3H10M22,3H29V10M29,22V29H22M10,29H3V22', 'none', B, 2.4) + page(10, 8, 12, 16, 4) + tl(12.5, 15, 7, 2, 3.6)),
  'fit-all': svg(pa('M3,10V3H10M22,3H29V10M29,22V29H22M10,29H3V22', 'none', B, 2.4) + page(7, 9, 10, 13, 4) + ci(22.5, 19.5, 3.4, OT, K, 1.3) + pg([[19, 11.5], [24.5, 11.5], [24.5, 14.5], [19, 14.5]], BT, K, 1.1)),
  'zoom-selection': svg(pa('M3,10V3H10M22,3H29V10M29,22V29H22M10,29H3V22', 'none', B, 2.4) + ci(16, 16, 4, OT, K, 1.3) + rc(10, 10, 12, 12, 'none', B, 1.1) + [[10, 10], [22, 10], [22, 22], [10, 22]].map(([x, y]) => rc(x - 1.6, y - 1.6, 3.2, 3.2, W, B, 1.1)).join('')),
  'actual-size': svg(rc(2.5, 4.5, 27, 23, 'none', S, 1.3, 3) + pl([[5.5, 13.5], [9.2, 10], [9.2, 22]], K, 2.5) + ci(16, 13.5, 1.5, K, K, 0.8) + ci(16, 19.5, 1.5, K, K, 0.8) + pl([[22.8, 13.5], [26.5, 10], [26.5, 22]], K, 2.5)),

  // ---------------------------------------------------------------- edit and object
  'copy': svg(page(3.5, 3, 16, 21, 5, M) + page(12, 8.5, 16.5, 21, 5) + tl(16, 17.5, 8.5, 3, 3.6)),
  'paste': svg(rc(5, 5.5, 22, 23, M, K, 1.4, 2.5) + rc(10.5, 2.5, 11, 6, O, K, 1.3, 1.5) + page(10, 12, 15, 16, 4) + tl(13, 18.5, 8, 2, 3.6)),
  'delete': svg(rc(12.5, 3.5, 7, 4, 'none', K, 1.6, 1) + ln(5.5, 8.5, 26.5, 8.5, K, 2.4) + pg([[8, 11.5], [24, 11.5], [22.4, 28], [9.6, 28]], R, K, 1.4) +
    ln(13, 15, 13.5, 25, W, 1.5) + ln(16, 15, 16, 25, W, 1.5) + ln(19, 15, 18.5, 25, W, 1.5)),
  'properties': svg(ln(4, 8, 28, 8, S, 2) + ln(4, 16, 28, 16, S, 2) + ln(4, 24, 28, 24, S, 2) + ci(21, 8, 3.4, PAPER, K, 1.5) + ci(10, 16, 3.4, B, K, 1.5) + ci(18, 24, 3.4, O, K, 1.5)),
  'bring-front': svg(rc(3.5, 3.5, 17, 17, M, K, 1.4, 1) + rc(11.5, 11.5, 17, 17, B, K, 1.4, 1) + ln(15.5, 20, 24.5, 20, W, 1.6)),
  'send-back': svg(rc(3.5, 3.5, 17, 17, B, K, 1.4, 1) + rc(11.5, 11.5, 17, 17, M, K, 1.4, 1) + ln(15.5, 20, 24.5, 20, S, 1.6)),
  'group': svg(rc(3.5, 3.5, 25, 25, 'none', S, 1.3, 1.5, DASH) + rc(7.5, 8, 9, 9, B, K, 1.3, 1) + rc(14.5, 15, 10, 9, L, K, 1.3, 1)),
  'ungroup': svg(rc(3.5, 3.5, 11, 11, B, K, 1.3, 1) + rc(17.5, 17.5, 11, 11, L, K, 1.3, 1) + ar(15.5, 12.5, 20, 8.5, O, 2, 4) + ar(16.5, 19.5, 12, 23.5, O, 2, 4)),
  'layers': svg(pg([[16, 4], [29, 10.5], [16, 17], [3, 10.5]], BT, K, 1.3) + pa('M3,16L16,22.5L29,16', 'none', K, 1.3) + pa('M3,21.5L16,28L29,21.5', 'none', K, 1.3)),
  'new-layer': svg(pg([[14, 4], [26, 10], [14, 16], [2, 10]], BT, K, 1.3) + pa('M2,15L14,21L26,15', 'none', K, 1.3) + pa('M2,20L14,26L26,20', 'none', K, 1.3) + plusB(24.5, 24.5, O, 6)),
  'eye': svg(pa('M2.5,16C7,8.5 25,8.5 29.5,16C25,23.5 7,23.5 2.5,16Z', PAPER, K, 1.4) + ci(16, 16, 5, B, K, 1.2) + ci(16, 16, 2.1, K, 'none', 0) + ci(14.6, 14.6, 0.9, W, 'none', 0)),
  'eye-off': svg(pa('M2.5,16C7,8.5 25,8.5 29.5,16C25,23.5 7,23.5 2.5,16Z', PAPER, K, 1.4) + ci(16, 16, 5, B, K, 1.2) + ci(16, 16, 2.1, K, 'none', 0) +
    ln(6, 27, 26, 5, W, 5) + ln(6, 27, 26, 5, R, 2.6)),
  'lock': svg(pa('M10.5,14.5V10.5A5.5,5.5 0 0 1 21.5,10.5V14.5', 'none', K, 2.4) + rc(6.5, 14, 19, 14, O, K, 1.4, 2.5) + ci(16, 20, 2.1, K, 'none', 0) + ln(16, 20.5, 16, 24.2, K, 2)),
  'unlock': svg(pa('M10.5,14.5V10.5A5.5,5.5 0 0 1 21.5,10.5V12', 'none', K, 2.4) + rc(6.5, 14, 19, 14, M, K, 1.4, 2.5) + ci(16, 20, 2.1, K, 'none', 0) + ln(16, 20.5, 16, 24.2, K, 2)),
  'path': svg(pa('M5,24C8,8 20,8 27,22', 'none', K, 2) + rc(3, 22, 4, 4, W, B, 1.4) + rc(25, 20, 4, 4, W, B, 1.4) + rc(14, 9.5, 4, 4, W, B, 1.4)),
  'folder-group': svg(pa('M3,8H12L14.2,10.5H29V26H3Z', M, K, 1.3)),

  // ---------------------------------------------------------------- align and distribute (a guide line in grey, two or three bars in blue)
  'align-left': svg(ln(5, 3.5, 5, 28.5, S, 1.8) + rc(5, 8, 20, 6, B, K, 1.2, 0.6) + rc(5, 18, 12, 6, L, K, 1.2, 0.6)),
  'align-hcenter': svg(ln(16, 3.5, 16, 28.5, S, 1.8) + rc(5, 8, 22, 6, B, K, 1.2, 0.6) + rc(9, 18, 14, 6, L, K, 1.2, 0.6)),
  'align-right': svg(ln(27, 3.5, 27, 28.5, S, 1.8) + rc(7, 8, 20, 6, B, K, 1.2, 0.6) + rc(15, 18, 12, 6, L, K, 1.2, 0.6)),
  'align-top': svg(ln(3.5, 5, 28.5, 5, S, 1.8) + rc(8, 5, 6, 20, B, K, 1.2, 0.6) + rc(18, 5, 6, 12, L, K, 1.2, 0.6)),
  'align-vcenter': svg(ln(3.5, 16, 28.5, 16, S, 1.8) + rc(8, 5, 6, 22, B, K, 1.2, 0.6) + rc(18, 9, 6, 14, L, K, 1.2, 0.6)),
  'align-bottom': svg(ln(3.5, 27, 28.5, 27, S, 1.8) + rc(8, 7, 6, 20, B, K, 1.2, 0.6) + rc(18, 15, 6, 12, L, K, 1.2, 0.6)),
  'distribute-left': svg(ln(4, 3.5, 4, 28.5, S, 1.6) + ln(14, 3.5, 14, 28.5, S, 1.6) + ln(25, 3.5, 25, 28.5, S, 1.6) + rc(4, 8, 7, 16, B, K, 1.2, 0.6) + rc(14, 11, 4, 10, L, K, 1.2, 0.6) + rc(25, 8, 4, 16, B, K, 1.2, 0.6)),
  'distribute-hcenter': svg(ln(6.5, 3.5, 6.5, 28.5, S, 1.6) + ln(16, 3.5, 16, 28.5, S, 1.6) + ln(25.5, 3.5, 25.5, 28.5, S, 1.6) + rc(3.5, 8, 6, 16, B, K, 1.2, 0.6) + rc(13, 11, 6, 10, L, K, 1.2, 0.6) + rc(22.5, 8, 6, 16, B, K, 1.2, 0.6)),
  'distribute-right': svg(ln(7, 3.5, 7, 28.5, S, 1.6) + ln(18, 3.5, 18, 28.5, S, 1.6) + ln(28, 3.5, 28, 28.5, S, 1.6) + rc(3, 8, 4, 16, B, K, 1.2, 0.6) + rc(14, 11, 4, 10, L, K, 1.2, 0.6) + rc(21, 8, 7, 16, B, K, 1.2, 0.6)),
  'distribute-top': svg(ln(3.5, 4, 28.5, 4, S, 1.6) + ln(3.5, 14, 28.5, 14, S, 1.6) + ln(3.5, 25, 28.5, 25, S, 1.6) + rc(8, 4, 16, 7, B, K, 1.2, 0.6) + rc(11, 14, 10, 4, L, K, 1.2, 0.6) + rc(8, 25, 16, 4, B, K, 1.2, 0.6)),
  'distribute-vcenter': svg(ln(3.5, 6.5, 28.5, 6.5, S, 1.6) + ln(3.5, 16, 28.5, 16, S, 1.6) + ln(3.5, 25.5, 28.5, 25.5, S, 1.6) + rc(8, 3.5, 16, 6, B, K, 1.2, 0.6) + rc(11, 13, 10, 6, L, K, 1.2, 0.6) + rc(8, 22.5, 16, 6, B, K, 1.2, 0.6)),
  'distribute-bottom': svg(ln(3.5, 7, 28.5, 7, S, 1.6) + ln(3.5, 18, 28.5, 18, S, 1.6) + ln(3.5, 28, 28.5, 28, S, 1.6) + rc(8, 3, 16, 4, B, K, 1.2, 0.6) + rc(11, 14, 10, 4, L, K, 1.2, 0.6) + rc(8, 21, 16, 7, B, K, 1.2, 0.6)),
  'distribute-hspace': svg(rc(3.5, 7, 5, 18, B, K, 1.2, 0.6) + rc(13.5, 7, 5, 18, L, K, 1.2, 0.6) + rc(23.5, 7, 5, 18, B, K, 1.2, 0.6) + ar2(9, 16, 13, 16, O, 1.4, 2.4) + ar2(19, 16, 23, 16, O, 1.4, 2.4)),
  'distribute-vspace': svg(rc(7, 3.5, 18, 5, B, K, 1.2, 0.6) + rc(7, 13.5, 18, 5, L, K, 1.2, 0.6) + rc(7, 23.5, 18, 5, B, K, 1.2, 0.6) + ar2(16, 9, 16, 13, O, 1.4, 2.4) + ar2(16, 19, 16, 23, O, 1.4, 2.4)),

  // ---------------------------------------------------------------- stroke caps and joins (thick line with its centre line in white)
  'cap-butt': svg(pa('M6,16H22', 'none', K, 9, 'stroke-linecap="butt"') + ln(6, 16, 22, 16, W, 1.2) + ci(22, 16, 1.4, W, 'none', 0)),
  'cap-round': svg(pa('M8,16H22', 'none', K, 9, 'stroke-linecap="round"') + ln(8, 16, 22, 16, W, 1.2) + ci(22, 16, 1.4, W, 'none', 0)),
  'cap-square': svg(pa('M6,16H20', 'none', K, 9, 'stroke-linecap="square"') + ln(6, 16, 20, 16, W, 1.2) + ci(20, 16, 1.4, W, 'none', 0)),
  'join-miter': svg(pa('M5,26L14,6L23,26', 'none', K, 7, 'stroke-linejoin="miter" stroke-linecap="butt"') + pl([[5, 26], [14, 6], [23, 26]], W, 1.2)),
  'join-round': svg(pa('M5,26L14,6L23,26', 'none', K, 7, 'stroke-linejoin="round" stroke-linecap="butt"') + pl([[5, 26], [14, 6], [23, 26]], W, 1.2)),
  'join-bevel': svg(pa('M5,26L14,6L23,26', 'none', K, 7, 'stroke-linejoin="bevel" stroke-linecap="butt"') + pl([[5, 26], [14, 6], [23, 26]], W, 1.2)),

  // ---------------------------------------------------------------- glyphs
  'chevron-down': gl(gp('M7,12L16,21L25,12'), 2.8),
  'chevron-right': gl(gp('M12,7L21,16L12,25'), 2.8),
  'plus': gl(gp('M16,7V25M7,16H25'), 2.8),
  'minus': gl(gp('M7,16H25'), 2.8),
  'check': svg0(pa('M6,17L13,24L26,8', 'none', G, 3.6)),
  'missing': svg(rc(5, 5, 22, 22, 'none', S, 1.7, 3, DASH) + ci(16, 16, 2, S, 'none', 0)),
};

export { ICONS };

/** Returns the SVG string for a name; unknown names give the dashed "missing" square. */
export function icon(name) { return ICONS[name] || ICONS.missing; }

/** Adds icons (part B's tools, panels): registerIcons({ pen: svgString }). A name that exists is kept. */
export function registerIcons(map) {
  for (const [name, svgText] of Object.entries(map || {})) if (!(name in ICONS) && typeof svgText === 'string') ICONS[name] = svgText;
}

/** The drawing helpers, so a new icon can be built in the same style (see the top of this file for the palette). */
export const draw = { svg, svg0, pg, pl, pa, ci, el, rc, ln, grp, ar, ar2, arcAr, head, dt, xmark, plusB, page, tl, penG, mag, target, gl, gp, colors: { K, L, M, D, S, B, O, R, G, Y, W, PAPER, BT, OT, RT, GT, YT } };
