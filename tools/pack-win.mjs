#!/usr/bin/env node
/**
 * Builds the Windows x64 JD Vector app with @electron/packager (same Electron as JDCAD) and the small update kit.
 *
 *   node build.mjs --release && node tools/pack-win.mjs      (node tools/pack-win.mjs [--root <project dir>] [--no-zip])
 *   node build.mjs                                           (rebuild the dev build afterwards)
 *
 *   release/JD Vector-win32-x64/JD Vector.exe      unzip anywhere and run; settings live in %APPDATA%\JD Vector
 *   release/JD Vector-win32-x64.zip                the same folder, zipped (pure node writer, no zip tool needed)
 *   release/JDVector-<version>-kit.zip             the small kit for a PC that already has JDCAD: app.asar, jdvector.ico,
 *                                                  patch-exe.cjs, THIRD-PARTY-NOTICES.txt (the license texts of what
 *                                                  patch-exe.cjs bundles), Install-JDVector.ps1, version.txt (JD Vector borrows
 *                                                  JDCAD's identical Electron runtime, so only the kit travels)
 *
 * Only package.json, electron/, dist/ and assets/ go into resources/app.asar: the renderer is fully bundled into dist/,
 * so node_modules is not needed at run time. Needs dist/index.html and dist/third-party-licenses.txt (run the build first;
 * a --release build is the smaller one); the packer checks that app.asar really holds the license file the About box shows. The Windows Electron zip is downloaded from GitHub on first use and cached. Icon: assets/jdvector.ico,
 * or made from a square assets/jdvector.png of at most 256 px (a bigger PNG needs resizing: supply the .ico instead).
 * Executable metadata is written by the packager (resedit, pure JS), so building on Linux or macOS works without Wine.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildNotices } from './notices.mjs';
import { LICENSES_FILE } from './app-bundle.mjs';

const deflateRaw = promisify(zlib.deflateRaw);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argValue = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const ROOT = path.resolve(argValue('--root') || path.join(HERE, '..'));
const OUT = path.join(ROOT, 'release');
const KEEP = ['/package.json', '/electron', '/dist', '/assets']; // everything else stays out of app.asar

const log = (...a) => console.log('[pack]', ...a);
const mb = (bytes) => `${(bytes / 1048576).toFixed(1)} MB`;
const fail = (msg) => {
  console.error(`[pack] ${msg}`);
  process.exit(1);
};

// ───────────────────────────── icon ─────────────────────────────

/** Wraps one PNG (square, at most 256 px) in an .ico container; Windows Vista+ reads PNG-compressed icon images. */
export function pngToIco(png) {
  if (png.length < 24 || png.readUInt32BE(0) !== 0x89504e47 || png.toString('ascii', 12, 16) !== 'IHDR') throw new Error('not a PNG file');
  const w = png.readUInt32BE(16);
  const h = png.readUInt32BE(20);
  if (w !== h || w > 256) throw new Error(`needs a square PNG of at most 256 x 256 px (this one is ${w} x ${h})`);
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(1, 4); // one image
  head[6] = w === 256 ? 0 : w; // 0 means 256
  head[7] = h === 256 ? 0 : h;
  head.writeUInt16LE(1, 10); // colour planes
  head.writeUInt16LE(32, 12); // bits per pixel
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18); // image data follows the header + one entry
  return Buffer.concat([head, png]);
}

/** assets/jdvector.ico if present; else build it from assets/jdvector.png; else null (the exe keeps Electron's icon). */
function findIcon() {
  const ico = path.join(ROOT, 'assets', 'jdvector.ico');
  const png = path.join(ROOT, 'assets', 'jdvector.png');
  if (fs.existsSync(ico)) return ico;
  if (!fs.existsSync(png)) return null;
  try {
    fs.writeFileSync(ico, pngToIco(fs.readFileSync(png)));
    log(`made ${path.relative(ROOT, ico)} from jdvector.png`);
    return ico;
  } catch (err) {
    log(`warning: no icon, assets/jdvector.png ${err.message}`);
    return null;
  }
}

// ───────────────────────────── zip (pure node: store/deflate, UTF-8 names) ─────────────────────────────

function dosDateTime(d) {
  const year = Math.max(d.getFullYear(), 1980);
  return { time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() };
}

/** Zips `srcDir` into `zipFile` with `rootName/` as the single top-level folder. Returns the number of files. */
export async function zipFolder(srcDir, zipFile, rootName) {
  const fd = fs.openSync(zipFile, 'w');
  const entries = [];
  let offset = 0;
  const put = (buf) => {
    for (let done = 0; done < buf.length; ) done += fs.writeSync(fd, buf, done, buf.length - done);
    offset += buf.length;
  };

  /** data === null adds a directory entry. */
  async function add(name, data, mtime) {
    const isDir = data === null;
    const nameBuf = Buffer.from(isDir ? `${name}/` : name, 'utf8');
    const raw = isDir ? Buffer.alloc(0) : data;
    let body = raw;
    let method = 0;
    if (raw.length > 0) {
      const packed = await deflateRaw(raw, { level: 6 });
      if (packed.length < raw.length) {
        body = packed;
        method = 8;
      }
    }
    if (raw.length > 0xffffffff || offset + body.length + 1024 > 0xffffffff) throw new Error('zip would exceed 4 GiB (no ZIP64 support)');
    const crc = isDir ? 0 : zlib.crc32(raw);
    const { time, date } = dosDateTime(mtime);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 names
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(time, 10);
    lh.writeUInt16LE(date, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(body.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    entries.push({ nameBuf, method, time, date, crc, csize: body.length, usize: raw.length, at: offset, isDir });
    put(lh);
    put(nameBuf);
    put(body);
  }

  async function walk(dir, prefix) {
    const names = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of names) {
      const full = path.join(dir, ent.name);
      const name = `${prefix}/${ent.name}`;
      const st = fs.statSync(full); // follows symlinks
      if (st.isDirectory()) {
        await add(name, null, st.mtime);
        await walk(full, name);
      } else if (st.isFile()) {
        await add(name, fs.readFileSync(full), st.mtime);
      }
    }
  }

  try {
    await add(rootName, null, fs.statSync(srcDir).mtime);
    await walk(srcDir, rootName);
    if (entries.length > 0xffff) throw new Error('too many files for a plain zip');
    const start = offset;
    for (const e of entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(20, 4); // made by: 2.0 / MS-DOS
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(0x0800, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc, 16);
      h.writeUInt32LE(e.csize, 20);
      h.writeUInt32LE(e.usize, 24);
      h.writeUInt16LE(e.nameBuf.length, 28);
      h.writeUInt32LE(e.isDir ? 0x10 : 0, 38); // MS-DOS directory attribute
      h.writeUInt32LE(e.at, 42);
      put(h);
      put(e.nameBuf);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(offset - start, 12);
    end.writeUInt32LE(start, 16);
    put(end);
  } finally {
    fs.closeSync(fd);
  }
  return entries.filter((e) => !e.isDir).length;
}

// ───────────────────────────── license notices ─────────────────────────────

/** The kit's notices file: the license texts of the packages that tools/patch-exe.mjs bundles into patch-exe.cjs. */
export const KIT_NOTICES = 'THIRD-PARTY-NOTICES.txt';

/**
 * Bundles tools/patch-exe.mjs into <kitDir>/patch-exe.cjs and writes <kitDir>/THIRD-PARTY-NOTICES.txt for the packages that went
 * into it (resedit, pe-library): the kit travels without node_modules, so the license texts travel in the kit. Resolves the
 * notices' entries; throws a NoticesError (tools/notices.mjs) when one of those packages has no license file or a license that
 * is not on the allowed list (tools/notices.mjs: MIT, Apache-2.0, BSD, ISC, Zlib, Boost, Unlicense, CC0).
 */
export async function bundlePatchExe(root, kitDir) {
  const esbuild = await import('esbuild');
  const result = await esbuild.build({
    absWorkingDir: root, entryPoints: [path.join(root, 'tools/patch-exe.mjs')], outfile: path.join(kitDir, 'patch-exe.cjs'),
    bundle: true, platform: 'node', format: 'cjs', target: ['node18'], logLevel: 'warning', metafile: true,
  });
  const { text, entries } = buildNotices({
    metafiles: [result.metafile],
    base: root,
    title: 'AlmostVector installer kit: third-party notices',
    intro: "patch-exe.cjs, the small program that gives the copied program JD Vector's icon and name, is built with the open-source packages listed below. Each one is used under the license shown, and its license text is repeated here as that license asks.",
  });
  fs.writeFileSync(path.join(kitDir, KIT_NOTICES), text);
  return entries;
}

/** Throws unless the app.asar file holds `inner` (a path such as 'dist/third-party-licenses.txt') with exactly the bytes of the file `source`. */
export async function checkAsarHolds(asarFile, inner, source) {
  const asar = await import('@electron/asar'); // the packager's own dependency
  let got;
  try {
    got = asar.extractFile(asarFile, inner);
  } catch {
    throw new Error(`${path.basename(asarFile)} does not hold ${inner}`);
  }
  if (!got.equals(fs.readFileSync(source))) throw new Error(`${inner} in ${path.basename(asarFile)} is not the file that was built`);
}

// ───────────────────────────── build ─────────────────────────────

function dirStats(dir) {
  let files = 0;
  let bytes = 0;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      const s = dirStats(full);
      files += s.files;
      bytes += s.bytes;
    } else {
      files++;
      bytes += fs.statSync(full).size;
    }
  }
  return { files, bytes };
}

async function main() {
  const { packager } = await import('@electron/packager'); // loaded here so tests can import pngToIco / zipFolder cheaply
  for (const f of ['package.json', 'electron/main.cjs', 'electron/preload.cjs', 'dist/index.html', `dist/${LICENSES_FILE}`]) {
    if (!fs.existsSync(path.join(ROOT, f))) fail(`${f} not found in ${ROOT}${f.startsWith('dist') ? ' (run "node build.mjs --release" first)' : ''}`);
  }
  if (fs.existsSync(path.join(ROOT, 'dist', 'app.js.map'))) log('warning: dist/ holds a dev build (source maps): "node build.mjs --release" makes the smaller app.asar to ship');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  let electronVersion;
  for (const base of [path.join(ROOT, 'node_modules'), path.join(HERE, '..', 'node_modules')]) {
    try {
      electronVersion = JSON.parse(fs.readFileSync(path.join(base, 'electron', 'package.json'), 'utf8')).version;
      break;
    } catch {
      /* try the next location */
    }
  }
  const icon = findIcon();
  if (!icon) fail('assets/jdvector.ico (or a square assets/jdvector.png of at most 256 px) is needed: the kit and the installer put the JD Vector icon on the program');
  log(`${pkg.productName || pkg.name} ${pkg.version}, Electron ${electronVersion || '(from package.json)'}, win32-x64, icon: ${path.relative(ROOT, icon)}`);
  log('packaging (the Windows Electron zip is downloaded on first use) ...');

  const [appDir] = await packager({
    dir: ROOT,
    out: OUT,
    name: 'JD Vector',
    executableName: 'JD Vector',
    platform: 'win32',
    arch: 'x64',
    overwrite: true,
    asar: true,
    prune: false, // node_modules is excluded below, so there is nothing to prune
    ignore: (rel) => rel !== '' && !KEEP.some((k) => rel === k || rel.startsWith(`${k}/`)),
    ...(electronVersion ? { electronVersion } : {}),
    icon,
    appVersion: pkg.version,
    appCopyright: `Copyright (c) ${new Date().getFullYear()} AlmostWorks`,
    win32metadata: { CompanyName: 'AlmostWorks', FileDescription: 'JD Vector', ProductName: 'JD Vector', InternalName: 'JD Vector', OriginalFilename: 'JD Vector.exe' },
  });

  const { files, bytes } = dirStats(appDir);
  const asar = path.join(appDir, 'resources', 'app.asar');
  log(`app folder  ${path.relative(ROOT, appDir)}  ${files} files, ${mb(bytes)}`);
  if (!fs.existsSync(asar)) fail(`${path.relative(ROOT, asar)} was not made`);
  log(`app.asar    ${mb(fs.statSync(asar).size)}  (package.json + electron/ + dist/ + assets/)`);
  try {
    await checkAsarHolds(asar, `dist/${LICENSES_FILE}`, path.join(ROOT, 'dist', LICENSES_FILE)); // what Help > About > Open-Source Licenses reads
    log(`licenses    dist/${LICENSES_FILE} is inside app.asar`);
  } catch (err) {
    fail(err.message);
  }

  // the small kit for a PC that already has JDCAD (same Electron): app.asar + icon + exe patcher + installer
  const kit = path.join(OUT, `JDVector-${pkg.version}-kit`);
  fs.rmSync(kit, { recursive: true, force: true });
  fs.mkdirSync(kit, { recursive: true });
  fs.copyFileSync(asar, path.join(kit, 'app.asar'));
  fs.copyFileSync(icon, path.join(kit, 'jdvector.ico'));
  try {
    const bundled = await bundlePatchExe(ROOT, kit);
    log(`notices     ${KIT_NOTICES}: ${bundled.map((e) => `${e.name} ${e.version} (${e.license})`).join(', ')}`);
  } catch (err) {
    fail(err.problems ? `the license check of patch-exe.cjs failed:\n  ${err.problems.join('\n  ')}` : err.stack || String(err));
  }
  fs.copyFileSync(path.join(ROOT, 'tools/Install-JDVector.ps1'), path.join(kit, 'Install-JDVector.ps1'));
  fs.writeFileSync(path.join(kit, 'version.txt'), `${pkg.version}\n${electronVersion || ''}\n`);
  const kitZip = path.join(OUT, `JDVector-${pkg.version}-kit.zip`);
  fs.rmSync(kitZip, { force: true });
  await zipFolder(kit, kitZip, path.basename(kit));
  log(`kit         ${path.relative(ROOT, kitZip)}  ${mb(fs.statSync(kitZip).size)}`);

  if (!args.includes('--no-zip')) {
    const zipFile = path.join(OUT, `${path.basename(appDir)}.zip`);
    fs.rmSync(zipFile, { force: true });
    log('zipping ...');
    const n = await zipFolder(appDir, zipFile, path.basename(appDir));
    log(`zip         ${path.relative(ROOT, zipFile)}  ${n} files, ${mb(fs.statSync(zipFile).size)}`);
  }
  log('done. Unzip anywhere and run JD Vector.exe (or use the kit on a PC that has JDCAD).');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => fail(err && err.stack ? err.stack : String(err)));
}
