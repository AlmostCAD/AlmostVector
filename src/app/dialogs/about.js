/**
 * Help > About AlmostVector, and its "Open-Source Licenses" box.
 *
 * The About box is paragraphs, as JD PDF's is: the logo, what the program is, its version, the family it belongs to, and one line
 * that points to the full list of libraries. "Open-Source Licenses" opens a second box on top of it with the whole list:
 * the license text of every package inside the program, read from the file the build writes next to the page
 * (third-party-licenses.txt, made by build.mjs from the bundle itself, see tools/notices.mjs), in an area that scrolls and whose
 * text can be selected.
 */
import { dialog, h } from '../dom.js';

/** The build writes the notices next to index.html (the desktop shell serves dist/ as app://jdvector/, a browser tab as /). */
export const LICENSES_URL = 'third-party-licenses.txt';
/** One line that points to the full list (the button below it opens the list). test/licenses.test.mjs keeps it honest: it names no license and no short list of libraries. */
export const LIBRARIES_LINE = 'Built with open-source libraries. The full list, with each license, is under Open-Source Licenses.';

/** The text of the notices file; '' when it cannot be read (a page that was not built by build.mjs). */
export async function readLicenses() {
  try {
    const res = await fetch(LICENSES_URL);
    return res.ok ? (await res.text()).trim() : '';
  } catch {
    return '';
  }
}

/** The licenses box: every package in the program with the license it is used under, the file's own text. Resolves true when it was shown. */
export async function openLicenses(app) {
  const text = await readLicenses();
  if (!text) {
    app.toast('The license list could not be read', 'error');
    return false;
  }
  const body = h('div.jdv-dlg-text.jdv-licenses', { tabindex: '0', role: 'document', 'aria-label': 'Licenses of the open-source packages' }, text);
  await dialog({ title: 'OPEN-SOURCE LICENSES', body, width: 640, buttons: [{ label: 'OK', value: true, primary: true }] });
  return true;
}

export async function openAbout(app) {
  let info = null;
  try {
    info = await app.host?.appInfo?.();
  } catch {
    info = null;
  }
  const version = info && typeof info.version === 'string' && /^\d/.test(info.version) ? `Version ${info.version}` : '';
  let opening = false; // a second click while the first box is still on its way would open two
  const licenses = h('button.jdv-btn', {
    type: 'button',
    onclick: async () => {
      if (opening) return;
      opening = true;
      try {
        await openLicenses(app);
      } finally {
        opening = false;
      }
    },
  }, 'Open-Source Licenses');
  const body = h('div.jdv-about.jdv-dlg-text',
    h('div.jdv-about-logo', { 'aria-label': 'AlmostVector' }, 'Almost', h('span', 'Vector')),
    h('p', 'Vector drawing for the sheet metal shop'),
    version ? h('p', version) : null,
    h('p.small', 'Part of the AlmostCAD suite.'),
    h('p.small', LIBRARIES_LINE),
    h('p', licenses));
  return dialog({ title: 'ABOUT ALMOSTVECTOR', body, width: 380, buttons: [{ label: 'OK', value: true, primary: true }] });
}
