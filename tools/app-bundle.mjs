/**
 * The esbuild builds that make dist/ (build.mjs runs them; test/licenses.test.mjs runs them in memory to see which packages the
 * bundle really holds) and the heading of the notices file written from them (tools/notices.mjs).
 */
import path from 'node:path';
import { buildNotices, EXTRAS } from './notices.mjs';

/** The notices file in dist/: the About box's "Open-Source Licenses" reads it (src/app/dialogs/about.js). */
export const LICENSES_FILE = 'third-party-licenses.txt';

/** esbuild options for the app (src/main.js), the theme + module styles (app.css) and the module styles alone (jdvector.css, for the JDcad hub). */
export function appBuilds({ root, dist = path.join(root, 'dist'), release = false }) {
  const common = {
    absWorkingDir: root, bundle: true, format: 'esm', target: ['chrome120'], sourcemap: release ? false : 'linked', minify: release, logLevel: 'info',
    loader: { '.json': 'json' }, legalComments: 'none', metafile: true,
  };
  return [
    { ...common, entryPoints: [path.join(root, 'src/main.js')], outfile: path.join(dist, 'app.js') },
    // app.css = theme (standalone only) + the module's own scoped styles; jdvector.css = module styles alone (for the JDcad hub)
    { ...common, entryPoints: [path.join(root, 'src/styles/app.css')], outfile: path.join(dist, 'app.css'), sourcemap: false, format: undefined },
    { ...common, entryPoints: [path.join(root, 'src/styles/jdvector.css')], outfile: path.join(dist, 'jdvector.css'), sourcemap: false, format: undefined },
  ];
}

/** The notices for the packages in the output of those builds, and for the works that are not npm packages (EXTRAS): { text, entries, extras }, or a NoticesError that lists what is wrong. */
export function appNotices(metafiles, root) {
  return buildNotices({
    metafiles,
    base: root,
    title: 'AlmostVector: open-source licenses',
    intro: 'AlmostVector is built with the open-source packages listed below, and uses the other works named after them. Each one is used under the license shown, and its license text is repeated here as that license asks.',
    extras: EXTRAS,
  });
}
