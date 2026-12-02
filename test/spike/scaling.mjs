// Spike 5 · how the engines cope with size: a star-shaped polygon of n edges united with a circle and with a copy of itself
// moved a little, n from 20 to 4000. Prints time and whether the area agrees with the Clipper2 polygon reference.
// `node test/spike/scaling.mjs` (does nothing under `node --test`).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prng } from '../helpers.mjs';
import { createEngines } from './engines.mjs';
import { paramsFor } from './measure.mjs';
import { circle, polygon } from './shapes.mjs';
import { moved } from './cases.mjs';

/** A star-shaped polygon with n corners: radius 1.2 to 2 around the origin, never self-crossing. */
export function bigPolygon(n, seed = 7) {
  const rng = prng(seed);
  return polygon(Array.from({ length: n }, (_, i) => {
    const a = (i / n) * Math.PI * 2;
    const r = 1.2 + 0.8 * rng();
    return [r * Math.cos(a), r * Math.sin(a)];
  }));
}

async function main() {
  const cur = { tol: 2e-6, scale: 4e6 };
  const { engines, kit } = await createEngines(() => cur);
  const rows = [];
  for (const n of [20, 100, 400, 1000, 2000, 4000]) {
    const poly = { subpaths: [bigPolygon(n)], fillRule: 'nonzero' };
    const pairs = [
      ['polygon + circle', [poly, { subpaths: [circle(0.3, 0.1, 1.5)], fillRule: 'nonzero' }]],
      ['polygon + shifted copy', [poly, moved(poly, 1, 0.05, 0.02)]],
    ];
    for (const [label, shapes] of pairs) {
      Object.assign(cur, paramsFor(shapes));
      const regs = shapes.map((s) => kit.region(s, cur.tol, cur.scale));
      const refArea = kit.area(kit.combine('unite', regs[0], regs[1]), cur.scale);
      const cells = [];
      for (const e of engines) {
        const t0 = performance.now();
        let text;
        try {
          const out = await e.run('unite', shapes);
          const ms = performance.now() - t0;
          const a = kit.outputArea(out, cur.tol, cur.scale);
          const err = Math.abs(a - refArea) / refArea;
          text = `${ms.toFixed(0)} ms${err > 1e-4 ? ` WRONG (${err.toExponential(1)})` : ''}`;
        } catch (err) {
          text = `${(performance.now() - t0).toFixed(0)} ms THROWS (${String(err.message).slice(0, 30)})`;
        }
        cells.push(text);
      }
      rows.push(`| ${n} | ${label} | ${cells.join(' | ')} |`);
    }
  }
  console.log(`| edges | pair | ${engines.map((e) => e.id).join(' | ')} |`);
  console.log(`|---|---|${engines.map(() => '---').join('|')}|`);
  console.log(rows.join('\n'));
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
