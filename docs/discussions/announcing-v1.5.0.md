---
version: 1.5.0
permalink: /discussions/announcing-v1.5.0/
layout: default
title: "Announcing prestruct v1.5.0"
description: "prestruct v1.5.0 - the ceiling proof lands: React 19 and Vite 8 are graded, the peer ranges move to match, and the node floor follows vite 8's engine rule."
comments: false
nav_order: 26
---

# prestruct v1.5.0

prestruct is a build-time SEO prerender tool for Vite + React apps. v1.5.0 closes the matrix that 1.2.0 deliberately left open. That release bounded the peer ranges to what had been proven and named the two majors nobody had run: vite 8 and react 19. Both are graded now, on the example lane - the proof vehicle the roadmap fixed in advance - and the ranges move to match.

The engine itself needed no source change. `react-dom/server`'s `renderToString` and the `StaticRouter` seam both hold on React 19, and `createServer` / `ssrLoadModule` still resolve on vite 8. What a cherry-picker has to know is on the consumer side, and it is one build option, covered below.

## What landed

**The example bakes 10/10 pages under the new matrix.** vite 8.3.7, react and react-dom 19.3.1, react-router-dom 7, @vitejs/plugin-react 6 - every page prerendered, `npm audit` clean, zero failures. The e2e scaffold leg (`tests/e2e-fixture.mjs`) runs the same matrix end to end, so the proof is not a one-off local run.

**Peer ceilings moved.** `react` and `react-dom` go from `>=18 <19` to `>=18 <20`, and `vite` from `>=5 <8` to `>=5 <9`. `react-router-dom` stays `>=6 <8`: 6 and 7 are both proven. React 18 and vite 5 through 7 remain supported and still render - this is a ceiling that moved, not a floor.

**The node floor follows vite 8.** `engines.node` goes from `>=20` to `>=20.19`, which is vite 8's own floor (`^20.19.0 || >=22.12.0`). Cherry-pickers on vite 8 need it; a tree still on vite 5 through 7 runs on the older Node 20 it always did.

**One consumer-side break, in the build config rather than the prerender.** vite 8's rolldown options are not the rollup ones: `manualChunks` must be a function (the object form is removed) and `minify: 'esbuild'` fails, because esbuild is no longer bundled and oxc is the default. The example's own `vite.config.js` carries the function form, and the guide snippets now show it, so an upgrade copies the shape that works instead of discovering it at build time.

**The example lane and the template battery move to the new matrix** (`vite ^8.3.7`, `react`/`react-dom` ^19.3.1, `@vitejs/plugin-react` ^6.3.0). An adopter moves on their own schedule: the peer ranges are the contract, and the template is a starting point that happens to be current.

## Upgrading

If you are on the 1.4.x line and want the proven matrix:

```bash
npm i -D prestruct@1.5.0 vite@^8.3.7
npm i react@^19.3.1 react-dom@^19.3.1
```

Then check your `vite.config.js` for a `manualChunks` object and for `minify: 'esbuild'`. Both are consumer config, both are named above, and neither is something prestruct can fix from inside the engine.

## Why the ceiling matters

A peer range is a promise about what has been run. The 1.2.0 ladder made the ranges honest by narrowing them to the proven set and writing down what was unproven; leaving them narrow indefinitely would have made prestruct a tool that only works on last year's stack. This release spends the proof: the two majors are graded, the ranges widen to include them, and the floor that vite 8 requires is declared rather than discovered by a consumer whose install refuses.
