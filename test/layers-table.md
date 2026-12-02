# Layers of the source

`test/layers.test.mjs` reads the table below. Every script under `src/` and `electron/` must be listed in exactly one layer,
and a file may import only its own layer or a lower one (`src/data/*.json` may be imported from anywhere). Nothing under `src/`
may import a Node built-in or Electron: it all runs in the page, and `src/core` also runs unchanged in the Node tests.

## Layering

| Layer | Files |
|---|---|
| L0 | `src/core/geom/{vec,mat,arc,seg,path,arcfit,biarc,fit,intersect}.js`, `src/core/{units,color}.js` |
| L1 | `src/core/doc/*.js` |
| L2 | `src/core/{history,engine}.js`, `src/core/commands/*.js`, `src/core/geom/{offset,boolean,pathfinder,stroke}.js` |
| L3 | `src/core/io/*.js` |
| L4 | `src/app/**`, `src/host.js` |
| L5 | `src/index.js`, `src/main.js`, `electron/**` |
