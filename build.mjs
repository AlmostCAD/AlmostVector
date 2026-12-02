// JD Vector build: bundles the app (src/main.js) and the styles into dist/, copies index.html and the icons, and writes the
// license notices of the packages that end up in the bundle (dist/third-party-licenses.txt).
//   node build.mjs [--release] [--watch]       --release minifies and drops the source maps (rebuild dev afterwards)
// esbuild drops legal comments, so tools/notices.mjs rebuilds the duty from the bundle's own file list: every package under
// node_modules that put code into it, with its license text. The build fails (exit 1) when a bundled package has no license file
// or a license that is not on the allowed list (tools/notices.mjs: MIT, Apache-2.0, BSD, ISC, Zlib, Boost, Unlicense, CC0).
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { appBuilds, appNotices, LICENSES_FILE } from './tools/app-bundle.mjs';
import { NoticesError } from './tools/notices.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, 'dist');
const release = process.argv.includes('--release');
const watch = process.argv.includes('--watch');
fs.mkdirSync(dist, { recursive: true });
if (release) for (const f of fs.readdirSync(dist)) if (f.endsWith('.map')) fs.rmSync(path.join(dist, f));
fs.rmSync(path.join(dist, LICENSES_FILE), { force: true }); // never leave the notices of an earlier build next to a bundle they may not describe

fs.copyFileSync(path.join(root, 'src/index.html'), path.join(dist, 'index.html'));
for (const f of ['jdvector.png', 'jdvector.ico', 'jdvector.svg']) if (fs.existsSync(path.join(root, 'assets', f))) fs.copyFileSync(path.join(root, 'assets', f), path.join(dist, f));

/** Writes dist/third-party-licenses.txt from the builds' metafiles, or says what is wrong and stops the build. */
function writeNotices(results) {
  try {
    const { text, entries } = appNotices(results.map((r) => r.metafile), root);
    fs.writeFileSync(path.join(dist, LICENSES_FILE), text);
    console.log(`wrote dist/${LICENSES_FILE}: ${entries.length} ${entries.length === 1 ? 'package' : 'packages'} (${entries.map((e) => `${e.name} ${e.version}`).join(', ')})`);
  } catch (err) {
    if (!(err instanceof NoticesError)) throw err;
    console.error(`\nThe license check failed, so this build cannot be shipped:\n  ${err.problems.join('\n  ')}\n`);
    process.exit(1);
  }
}

const builds = appBuilds({ root, dist, release });
if (watch) {
  writeNotices(await Promise.all(builds.map((b) => esbuild.build({ ...b, write: false, logLevel: 'silent' })))); // the dependencies do not change while watching
  for (const b of builds) (await esbuild.context(b)).watch();
  console.log('watching…');
} else {
  const results = await Promise.all(builds.map((b) => esbuild.build(b)));
  writeNotices(results);
  console.log('built dist/');
}
