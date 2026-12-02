// Pictures for the file tests: SVG drawn with resvg (a real renderer, not our code), PDF drawn with poppler's pdftoppm, and the
// comparison of two pictures. A picture is { width, height, pixels (RGBA, 4 bytes a pixel, top row first), at(x, y) }.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Resvg } from '@resvg/resvg-js';

// pictures ---------------------------------------------------------------------------------------------------------

/** Draws SVG text with resvg, white behind, `zoom` pixels per 1/96 inch. Pixel (x, y) counts from the top left. */
export function render(svg, zoom = 1) {
  const img = new Resvg(svg, { background: '#ffffff', fitTo: { mode: 'zoom', value: zoom } }).render();
  const { width, height, pixels } = img;
  return {
    width,
    height,
    at(x, y) {
      const xi = Math.min(width - 1, Math.max(0, Math.floor(x)));
      const yi = Math.min(height - 1, Math.max(0, Math.floor(y)));
      const i = (yi * width + xi) * 4;
      return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
    },
    pixels,
  };
}
export const dark = (p) => p[0] + p[1] + p[2] < 240;
export const white = (p) => p[0] > 235 && p[1] > 235 && p[2] > 235;
export const close = (p, rgb, tol = 3) => rgb.every((v, i) => Math.abs(p[i] - v) <= tol);
/** Document inches -> pixel of a picture of `ab` drawn at `zoom`. */
export const toPx = (ab, zoom = 1) => (x, y) => [(x - ab.x) * 96 * zoom, (ab.y + ab.h - y) * 96 * zoom];

/**
 * Pixels that differ by more than `tol` and have no similar pixel within `r` pixels in the other picture, both ways. The tolerance
 * lets the edges of shapes differ: a renderer that clips to a viewport multiplies the coverage of an edge that lies on the clip.
 */
export function pictureDiff(a, b, tol = 70, r = 1) {
  assert.equal(a.width, b.width, 'pictures are the same width');
  assert.equal(a.height, b.height, 'pictures are the same height');
  const w = a.width;
  const h = a.height;
  const px = (img, x, y) => {
    const i = (y * w + x) * 4;
    return [img.pixels[i], img.pixels[i + 1], img.pixels[i + 2]];
  };
  const similar = (p, q) => Math.abs(p[0] - q[0]) <= tol && Math.abs(p[1] - q[1]) <= tol && Math.abs(p[2] - q[2]) <= tol;
  const found = (x, y, from, to) => {
    const p = px(from, x, y);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && similar(p, px(to, xx, yy))) return true;
      }
    }
    return false;
  };
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (similar(px(a, x, y), px(b, x, y))) continue;
      if (!found(x, y, a, b) || !found(x, y, b, a)) n++;
    }
  }
  return n;
}

/** True when poppler's pdftoppm is installed (the PDF pictures need it). */
export const hasPoppler = spawnSync('pdftoppm', ['-v'], { encoding: 'utf8' }).status === 0;

/**
 * Draws the first page of PDF bytes with pdftoppm at `dpi` dots to the inch, white behind (a picture of the same kind as render's).
 * Throws when pdftoppm fails or says anything on stderr.
 */
export function renderPDF(bytes, dpi = 96) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jdv-pdf-'));
  try {
    const file = path.join(dir, 'in.pdf');
    fs.writeFileSync(file, bytes);
    const r = spawnSync('pdftoppm', ['-r', String(dpi), '-singlefile', file, path.join(dir, 'out')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `pdftoppm failed: ${r.stderr}`);
    assert.equal(r.stderr, '', `pdftoppm has something to say: ${r.stderr}`);
    const buf = fs.readFileSync(path.join(dir, 'out.ppm'));
    // P6 <width> <height> 255 <rgb bytes>
    const m = /^P6\s+(\d+)\s+(\d+)\s+255\s/.exec(buf.subarray(0, 40).toString('latin1'));
    assert.ok(m, 'a binary PPM picture');
    const width = Number(m[1]);
    const height = Number(m[2]);
    const rgb = buf.subarray(m[0].length);
    assert.equal(rgb.length, width * height * 3, 'the picture has all its pixels');
    const pixels = new Uint8Array(width * height * 4);
    for (let i = 0, k = 0; i < width * height; i++, k += 3) {
      pixels[i * 4] = rgb[k];
      pixels[i * 4 + 1] = rgb[k + 1];
      pixels[i * 4 + 2] = rgb[k + 2];
      pixels[i * 4 + 3] = 255;
    }
    return {
      width,
      height,
      at(x, y) {
        const xi = Math.min(width - 1, Math.max(0, Math.floor(x)));
        const yi = Math.min(height - 1, Math.max(0, Math.floor(y)));
        const i = (yi * width + xi) * 4;
        return [pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]];
      },
      pixels,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
