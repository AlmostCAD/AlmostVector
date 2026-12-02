/**
 * AlmostVector standalone app (AlmostVector.exe / a browser tab): theme, full-window workspace, files from the shell.
 */
import { createVectorWorkspace } from './index.js';
import { defaultHost } from './host.js';
import { errorText } from './app/format.js';

function applyTheme() {
  const dark = !window.matchMedia || window.matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
}
applyTheme();
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);

const host = defaultHost();
const app = document.getElementById('app');
let api;
try {
  api = await createVectorWorkspace({ root: app, host });
} catch (err) {
  // the boot logo stays; say why the editor did not come up (and leave the error in the console)
  const note = document.createElement('div');
  note.style.cssText = 'position:absolute;left:0;right:0;bottom:24px;text-align:center;color:var(--red);font:12px "Segoe UI",system-ui,sans-serif;padding:0 16px';
  note.textContent = `AlmostVector could not start: ${errorText(err)}`;
  app.appendChild(note);
  throw err;
}
app.classList.remove('booting');
document.getElementById('boot')?.remove();
window.jdvector = api; // tests and the console

// the calls look the methods up when they fire, so a test (or a hub) can replace them on `window.jdvector`
host.onOpenFile?.((p) => api.openPath(p));
host.onRequestDirtyState?.(() => ({ dirty: !!api.isDirty(), name: typeof api.dirtyName === 'function' ? String(api.dirtyName() || '') : '' }));
host.onRequestSave?.(() => api.save());
// the hub (or this program's own window): a recovery copy now / none (closed with Don't Save)
host.onRecoveryRequest?.((kind) => api.recovery?.(kind));
// the hub's command palette (Ctrl+K), F1 and Show me: what can be run here, a pick run, what the person is doing, a button rung
host.onPaletteRequest?.((req) => api.paletteRequest(req));
host.rendererReady?.();
// the web suite's hub asks every program the same few things
window.__almostProgram = {
  dirtyNames: () => api.dirtyNames(),
  palette: (req) => api.paletteRequest(req),
  recovery: (kind) => api.recovery(kind),
  openFile: (p) => api.openPath(p), // a tab of its own; an open file's tab comes up
};
if (!host.isDesktop) {
  window.addEventListener('beforeunload', (e) => {
    if (api.isDirty()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
