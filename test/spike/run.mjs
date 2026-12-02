// Spike 5 · the runner. `node test/spike/run.mjs --pairs 2000` runs the whole comparison (about ten minutes on two CPUs);
// `node --test` imports this file too and it does nothing then (NODE_TEST_CONTEXT is set).
//
//   --pairs N     random pairs (default 2000), seeds 1..N
//   --jobs J      worker processes (default 2)
//   --out FILE    write the raw numbers as JSON
//   --md          print the results as markdown tables
//   --shard k/n   (used by the workers) only the seeds with seed % n == k
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { OPS, createEngines } from './engines.mjs';
import { addToStats, evalCase, mergeStats, newStats, paramsFor, statsTable } from './measure.mjs';
import { degenerateCases, randomCase } from './cases.mjs';

const SHORT = { unite: 'U', minusFront: 'D', intersect: 'I', exclude: 'X' };

/** What went wrong for one engine on one case, as a short string ('' when nothing). */
export function problemCode(rec) {
  const parts = [];
  const by = (pred) => OPS.filter((op) => rec.ops[op] && pred(rec.ops[op])).map((op) => SHORT[op]).join('');
  const add = (letter, ops) => ops && parts.push(`${letter}:${ops}`);
  add('E', by((o) => o.exception !== undefined));
  add('N', by((o) => o.nan));
  add('O', by((o) => o.open));
  add('X', by((o) => o.crossings > 0));
  add('R', by((o) => o.refBad));
  add('W', by((o) => o.expBad));
  if (rec.identityBad.length) parts.push(`I:${rec.identityBad.map((s) => s[0]).join('')}`);
  return parts.join(' ');
}

/** Runs cases through every engine and returns { stats: { [id]: stats }, rows: [{ name, codes: { [id]: string } }], suspects }. */
export async function runCases(cases, { engines, kit, cur, progress }) {
  const stats = Object.fromEntries(engines.map((e) => [e.id, newStats()]));
  const rows = [];
  const suspects = [];
  let n = 0;
  for (const c of cases) {
    Object.assign(cur, paramsFor(c.shapes));
    const r = await evalCase(kit, engines, c.shapes, { expected: c.expected });
    const codes = {};
    for (const e of engines) {
      addToStats(stats[e.id], r.engines[e.id], c.name);
      codes[e.id] = problemCode(r.engines[e.id]);
    }
    rows.push({ name: c.name, codes });
    if (r.suspect.length) suspects.push(`${c.name}: ${r.suspect.join(',')}`);
    if (progress && ++n % 100 === 0) progress(n);
  }
  return { stats, rows, suspects };
}

function parseArgs(argv) {
  const a = { pairs: 2000, jobs: 2, out: null, md: false, shard: null, degenerate: true };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--pairs') a.pairs = Number(argv[++i]);
    else if (k === '--jobs') a.jobs = Number(argv[++i]);
    else if (k === '--out') a.out = argv[++i];
    else if (k === '--md') a.md = true;
    else if (k === '--shard') a.shard = argv[++i].split('/').map(Number);
    else if (k === '--no-degenerate') a.degenerate = false;
  }
  return a;
}

async function work(args) {
  const cur = { tol: 2e-6, scale: 4e6 };
  const { engines, kit } = await createEngines(() => cur);
  const ctx = { engines, kit, cur, progress: (n) => process.stderr.write(`  ${n} cases\n`) };
  const seeds = [];
  for (let s = 1; s <= args.pairs; s++) if (!args.shard || s % args.shard[1] === args.shard[0]) seeds.push(s);
  const random = await runCases(seeds.map(randomCase), ctx);
  const degenerate = args.degenerate && (!args.shard || args.shard[0] === 0) ? await runCases(degenerateCases(), ctx) : { stats: Object.fromEntries(engines.map((e) => [e.id, newStats()])), rows: [], suspects: [] };
  return { random, degenerate };
}

function merge(parts) {
  const ids = Object.keys(parts[0].random.stats);
  const m = (key) => Object.fromEntries(ids.map((id) => [id, mergeStats(parts.map((p) => p[key].stats[id]))]));
  return {
    random: m('random'),
    degenerate: m('degenerate'),
    rows: parts.flatMap((p) => p.degenerate.rows),
    suspects: parts.flatMap((p) => [...p.random.suspects.map((s) => `random ${s}`), ...p.degenerate.suspects.map((s) => `hand-made ${s}`)]),
  };
}

function render(all) {
  const ids = Object.keys(all.random);
  const total = Object.fromEntries(ids.map((id) => [id, mergeStats([all.random[id], all.degenerate[id]])]));
  const out = [];
  out.push('### Random pairs\n', statsTable(all.random), '\n### Hand-made degenerate cases\n', statsTable(all.degenerate), '\n### Everything\n', statsTable(total));
  out.push('\n### Hand-made cases, one by one\n');
  out.push(`| case | ${ids.join(' | ')} |`, `|---|${ids.map(() => '---').join('|')}|`);
  for (const r of all.rows) out.push(`| ${r.name} | ${ids.map((id) => r.codes[id] || 'ok').join(' | ')} |`);
  out.push('\nLetters: E exception or no result, N NaN, O not closed, X crosses itself, R area differs from the polygon reference, W area differs from the exact area, I area identity broken (U, D or X identity). The letters after the colon are the operations (U unite, D minus front, I intersect, X exclude).');
  out.push('\n### Failing examples (first 12 of each kind)\n');
  for (const id of ids) {
    for (const key of ['random', 'degenerate']) {
      const s = all[key][id];
      for (const [k, v] of Object.entries(s.samples)) out.push(`- ${id}, ${key}, ${k}: ${v.join('; ')}`);
    }
  }
  if (all.suspects.length) out.push('\n### Runs where the polygon reference disagrees with three other engines that agree with each other\n', ...all.suspects.map((s) => `- ${s}`));
  return out.join('\n');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.shard) {
    const r = await work(args);
    fs.writeFileSync(args.out, JSON.stringify(r));
    return;
  }
  const t0 = Date.now();
  const self = fileURLToPath(import.meta.url);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spike5-'));
  const jobs = Math.max(1, args.jobs);
  const parts = await Promise.all(
    Array.from({ length: jobs }, (_, k) => new Promise((resolve, reject) => {
      const file = path.join(tmp, `part${k}.json`);
      const child = spawn(process.execPath, [self, '--pairs', String(args.pairs), '--shard', `${k}/${jobs}`, '--out', file], { stdio: ['ignore', 'inherit', 'inherit'] });
      child.on('exit', (code) => (code === 0 ? resolve(JSON.parse(fs.readFileSync(file, 'utf8'))) : reject(new Error(`worker ${k} exited with ${code}`))));
    })),
  );
  const all = merge(parts);
  if (args.out) fs.writeFileSync(args.out, JSON.stringify(all));
  console.log(`${args.pairs} random pairs and ${all.rows.length} hand-made cases in ${((Date.now() - t0) / 1000).toFixed(0)} s\n`);
  console.log(render(all));
}

if (!process.env.NODE_TEST_CONTEXT && process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
