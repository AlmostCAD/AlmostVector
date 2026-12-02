/**
 * Gives a copied Electron executable JD Vector's own icon and file details (name, version, description), so Windows
 * shows "JD Vector" in Explorer, the taskbar and Task Manager. Pure JS (resedit): bundled by tools/pack-win.mjs into
 * release/patch-exe.cjs and run on the PC with JDCAD.exe as Node (ELECTRON_RUN_AS_NODE=1):
 *   patch-exe.cjs <exe> <icon.ico> <version> [productName]
 */
import fs from 'node:fs';
import path from 'node:path';
import * as ResEdit from 'resedit';
import * as PE from 'pe-library';

export function patchExe(exePath, icoPath, version, productName = 'JD Vector') {
  const exe = PE.NtExecutable.from(fs.readFileSync(exePath), { ignoreCert: true });
  const res = PE.NtExecutableResource.from(exe);
  const ico = ResEdit.Data.IconFile.from(fs.readFileSync(icoPath));
  const groups = ResEdit.Resource.IconGroupEntry.fromEntries(res.entries);
  const lang = groups.length ? groups[0].lang : 1033;
  const groupId = groups.length ? groups[0].id : 1;
  ResEdit.Resource.IconGroupEntry.replaceIconsForResource(res.entries, groupId, lang, ico.icons.map((i) => i.data));
  const vers = ResEdit.Resource.VersionInfo.fromEntries(res.entries);
  const vi = vers[0] || ResEdit.Resource.VersionInfo.createEmpty();
  const [a, b, c] = String(version).split('.').map((n) => parseInt(n, 10) || 0);
  vi.setFileVersion(a, b, c, 0, 1033);
  vi.setProductVersion(a, b, c, 0, 1033);
  const strings = {
    FileDescription: productName, ProductName: productName, InternalName: productName, OriginalFilename: `${productName}.exe`,
    CompanyName: 'AlmostWorks', LegalCopyright: `Copyright (c) ${new Date().getFullYear()} AlmostWorks`,
    FileVersion: `${a}.${b}.${c}`, ProductVersion: `${a}.${b}.${c}`,
  };
  const langs = vi.getAllLanguagesForStringValues();
  for (const l of langs.length ? langs : [{ lang: 1033, codepage: 1200 }]) vi.setStringValues(l, strings);
  vi.outputToResourceEntries(res.entries);
  res.outputResource(exe);
  const out = Buffer.from(exe.generate());
  const tmp = `${exePath}.patching`;
  fs.writeFileSync(tmp, out);
  fs.renameSync(tmp, exePath);
  return out.length;
}

// Runs only as the command (patch-exe.cjs / patch-exe.mjs on the command line), never when something imports patchExe.
const [, script, exePath, icoPath, version, name] = process.argv;
if (/^patch-exe\.(cjs|mjs)$/.test(path.basename(script || '')) && exePath && icoPath && version) {
  try {
    const n = patchExe(exePath, icoPath, version, name || 'JD Vector');
    console.log(`patched ${exePath} (${n} bytes)`);
  } catch (err) {
    console.error(`patch failed: ${err.stack || err}`);
    process.exit(1);
  }
}
