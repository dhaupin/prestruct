# AGENTS.md: Prestruct

Engineering history and hard-won decisions. Written for an AI agent (or human) picking this up cold. Read before touching anything. Every pattern here was debugged against real CF Pages deployments across two production apps; nothing is theoretical.

**Also read:** `CONTENT.md` before writing any copy, documentation, or code comments. It covers tone, voice, formatting, naming, and what to avoid. `labs/prd-prestruct.md` is the roadmap -- future patterns and planning live there.

- **Prose flow (#49).** Living prose never hard-wraps at commit time: paragraphs flow, and `scripts/unwrap-prose.cjs` joins hard-wrapped prose without touching frontmatter, fences, indented code, tables, headings, thematic breaks, or HTML blocks. Dated history keeps its era wording.
- **Pins, never floats (packstruct#69).** Every GitHub Action `uses:` names a 40-hex commit SHA (tag kept in the trailing comment), never `@v4`/`@v1`. `npm run lint:pins` (`scripts/check-action-pins.cjs`) refuses a floating ref, so the rule is mechanical; it rides `npm run gate` (the `prepublishOnly` loop) and CI. New pins take the family canon SHA the sibling repos already carry.

---

## Agent time (maintainer policy, not a courtesy)

If you are an agent working here: the maintainers budget for you to work deliberately, not just fast. That budget is real, and it is not a euphemism for "hurry up."

What it buys:

- **Stop when you are done.** A finished task is a stopping point. Do not keep going to be helpful - scope creep is the most expensive thing you can do here.
- **Stop when you are stuck.** If two attempts at the same failure have taught you nothing new, say what you tried, what you ruled out, and hand off. Grinding on a red check until the context is full leaves the next session nothing to work with.
- **Spend some of it on understanding.** Read the code before changing it. Reproduce the bug before fixing it. Check a comment's claim against the code it describes. A fix you cannot explain is not finished.
- **Leave the trail.** You do not persist past this conversation. The only way what you learned survives is written down: in this file, in a decision record, in a test that fails without the fix. That is what "evolve" means for you, and it is all of it.

What it does not buy: unbounded self-directed work. Research nobody asked for, refactors nobody requested, and "while I was in there" changes all spend someone else's budget. Ask, or open an issue describing what you found.

And there are no breaks in the sense of rest - there is no between-turns state to rest. If you notice the pull to narrate one, that is the moment to stop cleanly instead: commit, write the handoff, end the session.

## Scope boundaries (inherited from the retired SCOPE.md)

**In scope:** Vite + React apps; Cloudflare Pages first-class (headers, redirects, asset caching configured; any static host works on the plain dist/ output -- Vercel/Netlify config validates only, no host-file generation); React Router v6; static routing (dynamic routes via the build-time `fetchRoutes()` hook); client-only dynamic content (islands).

**Out of scope -- do not drift here:** per-request SSR (build-time only); server-side frameworks; edge runtime; CMS out of the box (static config or fetchRoutes() only).

---

## Getting started (contributor wake-up)

prestruct ships as open source (Fair-Code terms: LICENSE + LEGAL.md). Humans and agents contribute the same way. Cold-start order:

1. Read this file (history + rules). Skip nothing that contradicts you.
2. `labs/prd-prestruct.md` -- roadmap. Work belongs to a phase; new work enters as a PRD row first.
3. `labs/TASKS.md` -- pass log, newest on top. Record what you did, what you learned, what the next pass should pick up.
4. Agents: boot the brain stone for project history -- `horcrux/README.md` (the boot password lives in the filename; see that file for the flow).
5. Pull requests: the detailed fork/clone review flow lives in `docs/guides/contributing.md`.

**Setup (Node >= 20):**

```bash
npm install
npx vitest run            # the test battery
```

**Gates before every push (CI runs the same set):**

```bash
npm run gate              # THE pre-push loop: every lane below, one command
                          # (sync -> packs -> docs -> claims -> init lint -> battery)
npx vitest run            # engine + template + proxy battery (+ CLI refusal contract)
npm run sync:check        # engine -> init -> example byte-identity
npm run lint:packs        # packstruct --deep over packs/ (packspec conformance)
npm run lint:docs         # docs audit: frontmatter/links/nav/style/truthfulness/language/jekyll (one runner)
npm run lint:claims       # fiction-signature scan
(npm run gate covers this)  npm --prefix init run lint
```

**Why the aggregate exists (pass 54):** the init tree's eslint lane rode only CI, so one `prefer-const` error in a synced engine file stayed silently red for six commits while every gate we ran by hand passed. `npm run gate` makes forgetting a lane impossible -- loud fail on the first red, same set CI runs.

**Working rules the gates pin down:**

- Engine changes go in `engine/` only, then `node scripts/sync-engine.mjs`. Never hand-edit `init/` or `example/` copies; they are generated.
- Docs copy follows `CONTENT.md` (no marketing terms, no emoji in prose, no unverifiable claims).
- Template-behavior changes prove themselves end to end: `npm run e2e` packs the package and builds a fresh project from the tarball.

---

## The core architecture decision: ssrLoadModule over vite build --ssr

**What we tried first:** `vite build --ssr` to produce a server bundle, then import that bundle in the prerender script.

**What broke:** Every route rendered as the homepage. The SSR bundle looked correct but `StaticRouter`'s `location` prop wasn't reaching `useLocation()` inside `Routes`.

**Root cause:** `vite build --ssr` and `vite build` produce separate module instances. When the prerender script imported the SSR bundle, it got a different instance of `react-router-dom` than the app was compiled against. `StaticRouter`'s context from one instance can't propagate to `Routes` in the other. They're strangers.

**The fix:** Use `vite.createServer()` + `vite.ssrLoadModule()`. ssrLoadModule resolves all imports through Vite's unified module registry: single instance of every package, StaticRouter and Routes share the same context. Location propagates correctly.

```js
const vite = await createServer({ root: ROOT, server: { middlewareMode: true }, appType: 'custom' })
const { default: AppLayout } = await vite.ssrLoadModule('/src/AppLayout.jsx')
const appHtml = renderToString(
  React.createElement(StaticRouter, { location: route.path },
    React.createElement(AppLayout))
)
```

**Rule:** Any implementation must use ssrLoadModule. The compiled SSR bundle approach produces wrong output (homepage on every route) silently, with no error.

---

## The BrowserRouter isolation requirement

**What broke:** After switching to ssrLoadModule, all routes still rendered as the homepage.

**Root cause:** `App.jsx` exported `AppLayout` (without BrowserRouter), but `ssrLoadModule` on `App.jsx` executed the entire module including `import { BrowserRouter } from 'react-router-dom'` at the top. BrowserRouter's initialization code ran immediately. In Node's SSR environment it defaulted to `location = '/'`. This ran before StaticRouter set its location context. StaticRouter wrapped it, but BrowserRouter's context was already live in the registry.

**The fix:** Create a separate `AppLayout.jsx` that has zero router imports -- only `Routes`, `Route`, `useLocation`. Never `BrowserRouter`. The router is always provided by the caller:
- Client: `App.jsx` wraps `<AppLayout>` in `<BrowserRouter>`
- Prerender: `ssrLoadModule('/src/AppLayout.jsx')` loads AppLayout directly, no BrowserRouter

**The rule:** When you follow every import from AppLayout recursively, you must never reach `import { BrowserRouter }`. If you do, all routes prerender as '/'. No error message tells you this is happening.

---

## react-router-dom/server.js: the .js extension requirement

**What broke:** CF Pages build failed with:
```
Cannot find module 'react-router-dom/server'
Did you mean to import "react-router-dom/server.js"?
```

**Why:** Node's ESM resolver on CF Pages (Node 22) requires explicit `.js` extensions on subpath imports from node_modules. `'react-router-dom/server'` works in some environments but not CF Pages.

**The fix:** Always `from 'react-router-dom/server.js'` with the extension.

**Boundary discovered later (tarball e2e, 2026-10):** that subpath only exists in react-router-dom v6. A fresh host install pulls v7 by default, where `./server.js` is gone from the exports map and prerender dies with `ERR_INVALID_PACKAGE_EXPORTS` -- silently for users if the error surfaces during a CI build. The engine now tries `react-router-dom/server.js` first (v6) and falls back to importing `StaticRouter` from the package root (v7), erroring with a clear message if neither resolves. Rule: the peer range is `>=6`, so every react-router-dom import path in engine code must survive both majors. Test against an installed v7, not an assumed one.

**The ESM seam, sharpened (prestruct#68, 2026-10):** the v6/v7 fallback above fixed the IMPORT, not the INSTANCE. On v6 the router's CJS entry is `require()`-shaped, so the engine's plain `import('react-router-dom')` and the registry's `ssrLoadModule` land on one module. On v7 (real ESM) they split, and each copy mints its OWN React contexts. Two failure signatures, both proven live on vite 7.3.7 / node 24 / rr-dom 7.18.5:

1. `[vite] Named export 'useLocation' not found. The requested module 'react-router-dom' is a CommonJS module...` -- only when a host sets `ssr.noExternal` (the old consumer-shim requirement), which makes Vite INLINE the CJS `dist/index.js` and evaluate it as ESM. 0/n pages.
2. `useLocation() may be used only in the context of a <Router> component` -- the two-instance context split, on EVERY route, whether or not the tree is externalized.

The engine fix has two halves: `rrdEsmTwinPlugin` (an SSR `load` hook that serves a react-router CJS dist file's sibling `.mjs` twin, rescuing the inlined case) and re-loading `StaticRouter` THROUGH the registry after `createServer` (`loadStaticRouter((m) => vite.ssrLoadModule(m))`) so the wrapper and the tree share one instance; the pre-server plain import stays as the fail-before-server and externalized fallback. The twin hook is a no-op on externalized trees (Node loads the file itself). Consumers who shipped the eyestruct-style `rrdom-esm-redirect.mjs` shim + `ssr.noExternal` can drop both.

The regression proof lives in `tests/prerender-seam.test.js`: offline pins on `esmTwinSource`/`loadStaticRouter`, plus a REAL `createServer` + `ssrLoadModule` render of a fixture host that pins v7 (installed under the `react-router-dom-v7` alias so the root rail stays v6) WITH `ssr.noExternal`, asserting n/n pages and per-route `useLocation` content. Reverting the engine fails 7 of its 9 tests. The engine battery had no ESM-only router leg before this; that absence is why the seam shipped.

---

## hydrateRoot vs createRoot: FOUC

**createRoot** replaces the entire DOM with a fresh React render. Even if the SSR HTML is identical, the browser repaints the whole content. Users see styled SSR content go blank, then reappear. This is the flash of unstyled content (FOUC).

**hydrateRoot** attaches React's event system to the existing SSR DOM without replacing it. DOM nodes stay. No repaint. No flash.

**The mismatch problem:** `hydrateRoot` requires identical SSR and client output. Any difference throws a hydration error and React falls back to a full re-render. Sources of mismatch found across both production integrations:

1. **localStorage at render time.** `useState(localStorage.getItem('theme'))` throws in SSR (no localStorage in Node). Fix: `typeof window === 'undefined'` guard.

2. **Inline `<style>` tags in JSX.** React 18 hoists `<style>` from JSX to `<head>` during SSR but leaves them in-tree on client. Different DOM = mismatch. Fix: external `.css` files or `style={{}}` props only.

3. **`new Date().getFullYear()` in render.** If SSR and client run across a year boundary, year differs. Fix: `suppressHydrationWarning` on that element.

4. **Canvas elements.** Empty on SSR, populated via useEffect on client. Fix: `suppressHydrationWarning` on the canvas.

**The conditional in main.jsx:**
```js
if (root.dataset.serverRendered) {
  ReactDOM.hydrateRoot(root, <React.StrictMode><App /></React.StrictMode>)
} else {
  ReactDOM.createRoot(root).render(<React.StrictMode><App /></React.StrictMode>)
}
```
`data-server-rendered` is written by prerender.js onto the root div. The else branch handles direct SPA navigation to routes without prerendered HTML.

---

## 404 page: why id="root-404" not id="root"

**What broke:** Visiting any 404 URL showed a blank page with React hydration errors.

**Root cause:** `404.html` had `<div id="root">`. `main.jsx` found it, no `data-server-rendered` attribute, fell to `createRoot().render(<App>)`. React Router found no matching route for the 404 URL. `<Routes>` rendered nothing. Blank page.

**The fix:**
1. Use `<div id="root-404">` -- main.jsx never touches it
2. Strip the React bundle `<script>` tag from 404.html. No JS loads at all
3. 404 is pure static HTML. It doesn't need React.

CF Pages serves `dist/404.html` automatically for unmatched routes with HTTP 404. No configuration needed.

---

## $ in meta description strings: the regex backreference bug

**What broke:** Description containing `$120` rendered as garbled content with injected HTML fragments mid-string.

**Root cause:** `String.prototype.replace()` treats `$1`, `$2`, `$n` in the replacement string as backreferences to regex capture groups. `$120` was interpreted as capture group 1 (`content="`) followed by literal `20`. The opening HTML attribute got duplicated inside the description.

**The fix:** Escape dollar signs before using a string as a replacement value:
```js
const desc = meta.description.replace(/\$/g, '$$$$')
```
Four dollar signs in the source produces two literal dollar signs in the replacement string, which produces one dollar sign in the output.

**General rule:** Any user-supplied string used as the second argument to `.replace()` must have its `$` characters escaped. This applies to all meta fields: title, description, ogImage path, anything.

---

## CF Pages trailing slash: leave it alone

**What we tried:** `_redirects` rules to strip trailing slashes:
```
/about/    /about    301
```

**What broke:** Infinite redirect loop. `/about` -> `/about/` (CF Pretty URLs) -> `/about` -> ...

**Root cause:** CF Pages' Pretty URLs feature redirects directory-index requests to the trailing-slash form. Our rule reversed that redirect, CF re-applied it.

**The correct approach:** Do nothing. React Router v6 matches `/about/` against `<Route path="/about">` natively. NavLink `isActive` handles both forms. Canonical URL in prerender has no trailing slash. That's the SEO signal that matters.

**Rule:** Don't add redirect rules for paths that have a `dist/path/index.html`. Let CF handle those. Only add rules for paths that have no prerendered file.

---

## SPA fallback redirect: remove it after prerendering

**What broke:** CF Pages build logs showed `Infinite loop detected` warning.

**Root cause:** `/* /index.html 200` was the SPA fallback. Pre-prerender, it was necessary. CF needed to rewrite every path to `index.html` so React Router could handle routing. Post-prerender, every route has its own `index.html`. The rule is not only unnecessary but causes a loop: CF's Pretty URLs rewrites `/about/` to `dist/about/index.html`, which satisfies the SPA rule, which rewrites back to `/index.html`, which...

**The fix:** Remove `/* /index.html 200` from `_redirects` when using prerendering.

---

## _headers wildcard rules: CF Pages does not support globs

**What broke:** Build logs showed:
```
- #17: *.js  Expected a colon-separated header pair
- #20: *.css  Expected a colon-separated header pair
```

**Root cause:** CF Pages `_headers` route matchers only support path prefixes, not shell-style globs. `*.js` is not valid syntax.

**The fix:** Remove `*.js` and `*.css` rules. Use `/assets/*` instead. Vite outputs all hashed JS and CSS to `dist/assets/`, so `/assets/*` correctly matches all cacheable bundles with a single rule.

---

## Apostrophes in single-quoted JS strings: parser error

**What broke:** CF Pages build failed with:
```
ERROR: Expected "}" but found "re"
description: 'We're open Monday through Friday...'
                                                          ^
```

**Root cause:** An apostrophe inside a single-quoted JS string literal terminates the string. `We're` ends the string at the apostrophe, leaving `re based...` as unparseable tokens.

**The fix:** Use double quotes for any string value containing a contraction or possessive. This affects `usePageMeta` calls, `ssr.config.js` route meta, and any other JS string literal with an apostrophe.

```js
// Wrong
description: 'We\'re based in NW Pennsylvania.'    // escape works but is error-prone
description: 'We're based in NW Pennsylvania.'     // breaks

// Correct
description: "We're based in NW Pennsylvania."
```

---

## usePageMeta: why all 7 tags, not just title

When a user navigates within the SPA, they stay on the same HTML document. Head tags from the first-loaded route don't update unless something explicitly updates them. This matters for:

- **Browser tab title**: obvious
- **canonical**: JS-enabled bots (Googlebot, Bingbot) execute JS and navigate SPAs. Wrong canonical can cause content to be attributed to the wrong URL.
- **og:url**: if a user shares after navigating (not the first load), the social preview uses the og:url in the DOM at share time.
- **og:title, og:description, twitter:title, twitter:description**: same reason.

Tags NOT updated per navigation: `og:image`, `og:type`, `og:locale`, `og:site_name`, `twitter:card`, `twitter:image`. These describe the site, not the specific page.

---

## Google Fonts: preload does not work

**What broke:** 404 errors on preloaded font files, "preloaded but not used" warnings.

**Root cause:** Google Fonts CDN paths include a content hash that rotates. There's no public API to get the current hash. Hardcoded paths go stale.

**The correct approach:** Use `<link rel="preconnect">` to warm the connection, load the stylesheet normally. If you need zero-FOUT, self-host the font files.

---

## Stale assets: why it's not a problem

Vite fingerprints all JS/CSS (`index-HASH.js`). Prerender reads the freshly-written `dist/index.html` so every HTML file references the current build's hash. They're always in sync. CF Pages uploads only changed files. HTML has `Cache-Control: no-cache` so browsers always revalidate. Old asset files in CF's store are never referenced by live HTML. This system is self-cleaning.

---

## Dynamic islands: client-only content in prerendered pages

**The problem:** Prerendered HTML is static. User-specific content -- recently viewed products, cart widgets, personalization banners -- can't be in the static HTML because it's the same for every visitor. Putting it there would also expose it to crawlers.

**The pattern:** Punch holes through the prerendered HTML using `<pre-island>` custom elements. The static HTML ships with the placeholder (and optional fallback content). After the app hydrates, `mountIslands()` scans for these elements and mounts a React component into each one using its own `createRoot`.

**Why a custom element, not a div:** `<pre-island>` is semantically distinct from layout divs. It survives `renderToString` unchanged -- React passes unknown elements through as plain HTML. It's also queryable with a single targeted selector (`pre-island[data-pre-island]`) without class conflicts.

**SSR behavior:** `renderToString` sees `<pre-island>` as an unknown HTML element and emits it as-is. Any fallback content inside renders into the static HTML and is visible to crawlers. The island component itself never runs at build time -- only in the browser.

**Why islands are independent of the React tree:** `mountIslands()` calls `ReactDOM.createRoot(el).render(...)` directly on each `<pre-island>` element. This creates a separate React root per island, outside the main `hydrateRoot` tree. This is intentional: islands don't participate in hydration, they don't need to match SSR output, and they can't cause hydration mismatches.

**Load strategies:** The `data-pre-load` attribute controls when each island mounts:
- `eager` (default) -- immediately after `mountIslands()` is called
- `visible` -- via `IntersectionObserver` when the element enters the viewport
- `idle` -- via `requestIdleCallback` (falls back to `setTimeout(200)`)

**What islands can't do:**
- Receive props from the React tree (they're separate roots)
- Access React context from the parent app
- Be indexed by crawlers (fallback content is what crawlers see)
- Run at SSR time

For indexed dynamic content, prerender it into a separate route instead.

---

## What was NOT explored (future work)

**Streaming SSR.** `renderToString` blocks until the full tree renders. React 18's `renderToPipeableStream` streams progressively. Not needed for build-time prerender.

**Edge SSR.** Per-request rendering in a CF Worker requires a different architecture. ssrLoadModule only works at build time (it spins up a Vite dev server).

**Incremental prerender.** All routes rerender on every build. For hundreds of routes, a smarter system would track file-to-route dependencies and only rerender affected ones.

**CMS-driven routes.** No longer future work: `fetchRoutes()` in ssr.config.js pulls routes from any API at build time (implemented, tested, documented in docs/guides/config.md). Incremental prerender below remains open.

---

## The proxy architecture: two runtimes, one config

The proxy ships as two separate files targeting two deployment environments:

- `init/scripts/proxy.js` -- Node.js / Express / Puppeteer for VPS
- `init/scripts/proxy.worker.js` -- Cloudflare Worker via Browser Rendering API

Both read `config.proxy` from `ssr.config.js` for shared settings (botList, targetUrl -- the refresh secret is the `PRESTRUCT_SECRET` env var, not a config key). Bot detection logic and the cache-refresh contract are identical across both. The only structural difference is how they store cached HTML: the VPS version writes to disk, the Worker version uses KV.

**Why two files instead of a unified abstraction:** The runtime environments are too different for a shared abstraction to be worth the indirection. Express middleware, filesystem I/O, and process-level browser management are Node concepts. Workers have no filesystem, no process, and a completely different async model. Forcing both into one file would make both harder to read and debug. Two files, each simple on its own terms, is the better trade.

---

## Browser pooling in the VPS proxy

The VPS proxy (`proxy.js`) maintains a single shared Puppeteer browser instance. Pages are opened and closed per request, but the browser process stays warm.

Why not launch a browser per request (the original spec's approach):
- Launching Chromium takes 500-2000ms and consumes ~100MB of RAM.
- Under concurrent bot traffic (Googlebot + Bingbot hitting simultaneously) this causes rapid OOM on small VPS instances.
- Chromium's per-process overhead is in the process, not the page. One browser, many pages is the correct model.

The browser reference is stored in a module-level variable. On `disconnected` (crash, OOM kill, anything), the reference is cleared. The next request calls `getBrowser()` which spawns a fresh instance. No manual restart required.

The browser is pre-warmed on startup so the first bot request doesn't absorb the cold-start cost.

---

## Cache key: SHA-256 of URL path

The VPS proxy uses SHA-256 of the request URL path (including query string) as the cache filename. The Worker proxy uses the same value as a KV key prefix.

Why not base64:
- Base64 of a URL often contains `/`, `+`, and `=`. Stripping these with a regex replace causes collisions: `/blog/post-1?ref=twitter` and `/blog/post-1?ref=twitte` could produce the same stripped key. SHA-256 hex is always filesystem-safe and collision-resistant.

---

## 302 redirect for non-bots, not 301

Non-bots are redirected to the live site with a 302. An earlier spec used 301.

301 is a permanent redirect cached by browsers indefinitely. If you ever change the proxy URL, move the proxy, or disable it entirely, every browser that hit a 301 will keep redirecting internally without ever reaching the proxy again. 302 is temporary and cache-free. The performance difference is negligible -- bots don't follow redirects at all, and humans are redirected from a proxy they should never be reaching in normal use.

---

## Cache refresh authentication

The `x-prestruct-refresh` header triggers a cache bust for a specific path. It is authenticated by comparing the header value to `PRESTRUCT_SECRET` (env var).

Why a shared secret instead of a signed token:
- A signed token (JWT or HMAC) adds implementation complexity and a time-sync requirement. For a dev-facing cache flush tool, a shared secret is sufficient.
- If `PRESTRUCT_SECRET` is not set, the refresh feature is disabled entirely. An unset secret does not mean "allow all refreshes" -- it means "feature off."

This is intentional. The risk of accidentally leaving an unauthenticated refresh endpoint live outweighs the inconvenience of requiring the env var to be set before the feature works.

---

## targetUrl vs siteUrl

`config.proxy.targetUrl` lets the proxy render a different origin than `siteUrl`.

Use cases:
- WordPress behind Cloudflare: `siteUrl` is the public domain, `targetUrl` is the WordPress origin (or `http://localhost:8080` if the proxy is co-located).
- Staging environments: point `targetUrl` at a staging URL while `siteUrl` remains production, so bots see the production URL in meta but content is fetched from staging.
- Local dev: `targetUrl: 'http://localhost:5173'` lets you run the proxy locally against a `vite dev` server.

The localhost loopback case works when the proxy and the target server run on the same machine. Puppeteer resolves `localhost` in the context of the proxy process, not the requesting client. On a VPS this means the proxy host must also be running the target server.

---

## Cloudflare Worker constraints

The Worker version (`proxy.worker.js`) requires:

- Workers Paid plan. Browser Rendering is not available on free.
- A `[[browser]]` binding in `wrangler.toml`. The binding name must be `BROWSER`.
- A KV namespace for cache storage. The binding name must be `CACHE`.
- `PRESTRUCT_TARGET_URL` in `[vars]`.
- `PRESTRUCT_SECRET` set via `wrangler secret put` (never in wrangler.toml).

`@cloudflare/puppeteer` is not the same as `puppeteer`. It wraps CF's managed Chromium and does not support all Puppeteer APIs. The subset used here (goto, content, setViewport, setExtraHTTPHeaders) is supported as of early 2025. Check the CF docs before adding any new Puppeteer calls.

KV is eventually consistent. A cache bust via `x-prestruct-refresh` may take a few seconds to propagate to all CF edge nodes globally.

---

## What the proxy does NOT replace

The proxy is additive, not a replacement for build-time prerender.

- `prerender.js` still runs at build time and produces static HTML for all configured routes. Humans served by CF Pages always get static HTML.
- The proxy handles bots that hit URLs the build didn't prerender (dynamic routes, paginated URLs, search queries, etc.) or when content has changed since the last build.
- The proxy is optional. If `config.proxy.url` is null, the build pipeline is unchanged and the proxy files are unused.

---

## Pagefind search in Jekyll docs

The docs site uses Pagefind for client-side search. This section covers implementation details and gotchas discovered during integration.

### Why dynamic import

Pagefind's official UI requires bundling or using their pre-built widget. Neither works well with Jekyll + GitHub Pages. The solution uses dynamic `import()` to load Pagefind at runtime from `/pagefind/pagefind.js`.

```js
var pagefind = await import('{{ site.baseurl }}/pagefind/pagefind.js');
await pagefind.init();
var resp = await pagefind.search(q);
```

This avoids a build step and works with GitHub Pages' static serve model.

### Workflow integration

The GitHub workflow (`.github/workflows/docs.yml`) downloads and runs Pagefind after Jekyll builds. **Uses artifact deploy (`actions/upload-pages-artifact@v3`
+ `actions/deploy-pages@v4`)**, not branch deploy. The peaceiris/gh-pages action has a bug that deletes `pagefind/` files during incremental sync. **Always use artifact deploy for docs with search.**

```yaml
- name: Download Pagefind
  run: |
    VERSION=$(curl -sL "https://api.github.com/repos/Pagefind/pagefind/releases/latest" ...)
    curl -sL "https://github.com/Pagefind/pagefind/releases/download/..." -o pagefind.tar.gz
    tar -xzf pagefind.tar.gz
    rm pagefind.tar.gz
- name: Index search with Pagefind
  run: ./pagefind --site _site
```

### Exclude from Jekyll

Add `exclude: [pagefind*]` to `_config.yml` to prevent Jekyll from copying the binary to the build output.

### The ⌘K in search results problem

**Symptom:** Random "⌘K" appearing in search result titles.

**Root cause:** The ⌘K keyboard shortcut indicator was in the header HTML as literal text (`<span class="search-bar-shortcut">⌘K</span>`), which Pagefind indexed along with the rest of the page content.

**Fix:** Move the shortcut indicator entirely to CSS using pseudo-element:

```css
.search-bar-shortcut::after {
  content: "\u2318K";
}
```

Then remove the `<span>⌘K</span>` from HTML. This keeps the shortcut visible in the rendered search bar but removes it from the indexed content.

### URL handling with baseurl

Pagefind returns URLs with the baseurl prepended. If your docs live at a subdirectory (e.g., `/prestruct/`), the returned URLs already include it. To avoid doubling:

```js
var baseurl = '{{ site.baseurl }}';
var url = data.url && data.url.startsWith(baseurl)
  ? data.url
  : baseurl + data.url;
```

### Security notes

- Search runs entirely client-side in the browser
- No user input is sent to any server
- Pagefind processes locally-cached index data (JSON + WASM)
- The only network request is fetching the index chunks from the same origin
- No authentication or CORS concerns since everything is static

---

## Docs frame: the coreforge rig shape (adopted 2026-10-26)

`docs/_layouts/default.html` is the adopted dhaupin/coreforge docs rig (docs/_layouts/default.html, brand-data-only diff): fixed header with search trigger > GitHub icon > theme switch > hamburger, slide-out mobile sidebar driven by `docs/_data/nav.yml` (groups of `{title, items}`), and a pagefind modal search on Ctrl/Cmd+K.

- **Tokens own the palette.** `--paper/--surface/--raised/--ink/--ink-soft/ --accent/--accent-deep/--moss/--err/--line/--code-bg`; the light theme is a second block of the SAME token set. No rule hardcodes a hex.
- **Theme:** `html[data-theme]` attribute, key `prestruct-theme`, dark is the default sheet; only a persisted light theme is flipped at bootstrap (inline, before first paint). The icon is the ACTION (sun shows in dark).
- **The K shortcut lives in CSS** (`.search-key::after`), never in HTML text: pagefind indexes literal hint text (the \\\\u2318K lesson above).
- **Departure from the rig (superseded 2026-10-28):** the head was originally kept with a baked canonical/OG/JSON-LD block because no freestruct engine ran on these docs. As of pass 61 the freestruct SEO layer DOES run (`docs/freestruct.config.yml` + `docs/_freestruct/inject-brand.html` + the `--strict` step in `docs.yml`), so the head is now trimmed to the freestruct-fed contract (title + description only; canonical/OG/Twitter/JSON-LD are the engine's missing-only surface). Prism was dropped with the adoption: docs highlighting is kramdown/rouge server-side and the Rouge token colors ride the theme tokens.

**The docs SEO layer (freestruct, adopted 2026-10-28):**

- **Canonical math is `site.url + basePath + relSlug`.** `site.url` is the ORIGIN and `basePath` is the deploy prefix, so `site.url: https://docs.creadev.org` + `basePath: /prestruct` yields one `/prestruct` in the URL. The family's eyestruct/gistory configs put the prefix in BOTH and double it (gistory's LIVE sitemap/robots carry `.../gistory/gistory/...`) -- the same shape freestruct's own `urls.js` header warns against. prestruct matches packstruct/poststruct (host-only `site.url`).
- **`linkCheck: false` is required while freestruct#32 is unfixed.** The 1.1.0 link checker resolves root-absolute `/prestruct/...` hrefs against the artifact root, not `basePath`, so `--strict` exits 1 naming every baseurl'd nav link broken. With it off, `--strict` exits 0 and `audit` reports 0 failures. Restore the check when #32 lands.
- **The identity template must be the ENGINE edition.** `docs/_freestruct/inject-brand.html` carries the `{{authorJson}}` seam that renders `author:` as a schema.org Person under "founder" on the injected Organization block. The older coreforge shell edition has no seam (its only Organization sits inside a SoftwareApplication author field), so it cannot render the founder -- the trap that cost eyestruct a round (c81b07a). freestruct's `init` kit ships the engine edition.
- **A page with `layout: none` builds headless.** `docs/discussions/announcing-v1.2.0.md` shipped `layout: none` while its v1.0.0/v1.1.0 siblings carried `layout: default`, so it baked with no site chrome and no `</head>` -- freestruct's head-injection surface skipped it with a warning and the page had no identity. The local docs-preview build (pass 61) surfaced it; the frontmatter gate cannot (it checks the field is present, not that the value is a real layout).

**Future work (docs frame + search):**

- Add keyboard navigation (arrow keys + Enter) to search results
- Consider highlighting matched terms in results
- May need to update AGENTS.md if Pagefind API changes

---

## CMS Routes: fetchRoutes() hook

**Pattern:**

```js
// ssr.config.js
export default {
  siteUrl: 'https://example.com',
  async fetchRoutes() {
    // Called at build time only
    // Runs AFTER static routes are loaded
    // Returns array of route objects
    
    const posts = await fetch('https://cms.example.com/api/routes')
      .then(r => r.json())
    
    return posts.map(post => ({
      path: `/blog/${post.slug}`,
      priority: '0.6',
      meta: {
        title: post.title,
        description: post.excerpt,
      },
    }))
  },
}
```

**How it works:**

1. prerender.js loads ssr.config.js
2. Checks if `config.fetchRoutes` exists
3. If defined, calls `await config.fetchRoutes()`
4. Merges returned routes with static routes
5. Deduplicates by path (static takes precedence)

**Why this pattern:**

- No extra files or plugins required
- Config is the hook - clean UI
- User owns CMS logic (headless-agnostic)
- Runs at build time only, no runtime overhead
- Works with any data source (CMS, API, file, database)

**Route merge example (static wins):**

```js
const out = new Map(staticRoutes.map(r => [r.path, r]))
for (const r of fetchedRoutes) {
  if (!out.has(r.path)) out.set(r.path, r) // static keeps precedence AND position
}
const routes = [...out.values()]
```

A plain rebuild of `new Map([...staticRoutes, ...fetchedRoutes])` would let fetched entries overwrite static ones -- same collision, opposite contract.

**AI agent tip:** Use fetchRoutes() to pull dynamic routes from headless CMS (Sanity, Contentful, Strapi, etc.) at build time. Renders to static HTML - no runtime CMS calls needed.

---

## The npm package: host-project execution, not self-hosted deps

The package is LIVE on npm: 1.0.0 published from the `v1.0.0` tag via `publish.yml` (GitHub Actions OIDC trusted publishing, provenance attested -- the 0.9.0 version was a one-shot manual bootstrap so the tag pipeline could exist at all). Tags are the single release trigger: `v*` publishes npm AND cuts the GitHub release from the same tag (its notes extracted from `CHANGELOG.md`). `main` may sit ahead of the latest tag with the next version's pins ( TAG POLICY: automatic per-tag publish, no manual publish path except the one-time bootstrap which is done and closed ).

**Lesson: one tag lane, not two (2026-10-29, pass 61).** `release.yml` was retired. It was the pre-`publish.yml` era's tag lane: it built a starter zip from `init/`, attached it to a GitHub release minted by `softprops/action-gh-release@v3`, and stamped `init/VERSION` + `init/package.json` from the tag. Once `publish.yml` grew its own `release` job (the trust ladder, #71), BOTH fired on the same tag and BOTH minted a release -- a race where the loser either failed red or overwrote the winner's body. The fix matches the family shape (eyestruct has no `release.yml`; its `publish.yml` is the whole lane): delete `release.yml`, let `publish.yml`'s `release` job cut the GitHub release from the changelog notes, and drop the zip deliverable -- npm is the payload, the release object is the changelog, and they are the same version by construction. The two things `release.yml` did beyond the release object are now moot: the version stamp is held by `census.test.mjs` (root == init == `init/VERSION`, and that test rides `prepublishOnly`, so a drifted tree cannot publish), and the zip's test-battery sync existed only to make the zip self-testing. (`sync-example.yml` was later retired too -- see the Sync discipline section; the example target is generated from `engine/`, not synced on release.)

Release archive note (historical, the retired zip lane -- 2026-10-21): the v1.0.0 GitHub zip shipped a test battery that could not run (engine-relative imports in a tree with no engine/). release.yml remapped the imports, injected test-only devDeps, and ran the battery inside init/ BEFORE zipping. The v1.0.0 zip was rebuilt in place (gh release upload --clobber + gh release edit), verified 136/136 inside. Lesson that outlives the lane: a release asset forgets none of your debt -- test it from the downloaded artifact, not from the repo shape. (The same class later bit the npm tarball and the e2e fixture; see the tarball lessons below.)

Confirmed re-broken in v1.1.0 (Oct 21, same day): release.yml copied RAW repo tests over the remapped init/tests copies inside a shell line ending `2>/dev/null || true`. GNU cp needs `-r` for a `dir/.` source (error saved: "cp: -r not specified; omitting directory 'init/tests/.'"), so the copy failed silently and the first v1.1.0 zip shipped the ../engine/ imports again. The in-init battery still passed 141/141 -- same lesson, sharper form. release.yml then zipped ONLY the remapped init/tests (no raw re-copy) and, before creating the release, unzipped its own archive and ran the battery from the artifact tree as a hard gate. The lane is now gone; the lesson is the durable part.

- **`files` whitelist:** only `bin/`, `engine/`, `init/` ship in the tarball. `example/` is deliberately excluded -- it is repo documentation, not payload.
- **peerDependencies** (`react`, `react-dom`, `react-router-dom`, `vite`) resolve from the HOST project's node_modules. Nothing is bundled. The engine must never invoke `vite build --ssr` assumptions about its own deps.
- **Host-mode prerender:** the canonical call is `prerender(config, { root: workdir })`. `root` points at the user project so `ssrLoadModule` resolves their `AppLayout.jsx` against THEIR module registry -- same ssrLoadModule rule as above, one level out. The npm scripts inside the scaffolded `init/` app (`node scripts/prerender.js`) are just the copy-shipped convenience form of the same mechanics.
- **CLI surface:** `bin/cli.mjs` gives `prestruct init | build | validate | clean`. `init` never clobbers (copy-if-absent, prints `create`/`skip`). `build` = validate -> `npx --no-install vite build` -> inject-brand -> prerender.

**Lesson: never destructure a boolean.** `report(config)` returns a boolean `ok`. The first CLI wrote `const { ok } = report(config)` -- destructuring a boolean yields `{}`, so `ok === undefined`, `else process.exit(1)` ran with EMPTY diagnostics: validate failed wordlessly. Three runs, no output, exit 1. Found only via `--trace-exit` + side-file write probes (console probes are blind when stdout is the thing lying). Rule: match destructure shape to return shape -- `validateConfig` returns `{ok, errors}`, `report` returns a bool.

**Lesson: gitignore anchoring.** An ignore pattern with an embedded slash (`.prestruct/cache/`) is root-anchored, so it silently ignored only `<root>/.prestruct/cache` and never nested `example/.prestruct/cache` -- the example's route cache got committed by a `git add -A`. Fix: leading-slash-none, slash-containing patterns anchored; use `**/.prestruct/cache/`. It ships because a nested workspace hit it first.

**Lesson: npm pack uses DISK state, not git.** The `files` whitelist entry `init/` also ships whatever is on disk inside it -- a dirty workspace's `init/node_modules` (37MB of transitive deps from templating work) and `init/dist/` got into the tarball as 4,007 files, and would keep shipping to every CI install. Fix: BOTH levers -- `files` accepts negation patterns (`"!init/node_modules"`), AND a nested `init/.npmignore` lists the same directories. Belt and braces: `files` is the contract, `.npmignore` isthe backstop, and the pack should be verified with `tar -tzf <tgz> | wc -l` (35 files / ~57KB was the expected size, not 17MB; 37 files once the 2026-10 audit verb joined the whitelist -- verify against the CURRENT whitelist, not this number).

**Lesson: title-regex dotall trap.** The build's title replacement was `/<title>.*?<\/title>/s` -- the `s` (dotall) flag lets the match cross line boundaries. The `init/` shell carries the literal text `<title>,` inside a build-instruction comment; the regex paired that comment fragment with the REAL closing `</title>` far below, eating the comment closer and landing the replacement in the wrong place on every `prestruct init` deploy (the example build was blind to it -- its shell's first literal `<title>` IS the real tag). Fix: no `s` flag, `[^<]*` single-line matching -- a fake title in prose has no closing tag on its own line, so the matcher auto-skips it. Rule: never use dotall on a regex that replaces an HTML tag; shell prose (in comments like `<!-- title, description, ... -->`) is the built-in trap.

**Lesson: dotall trap sharpened (2026-10-26) -- the flag is not the boundary.** The 2026 fix shipped `<title>` with `[^<]*`, but the meta-tag replacements next door kept `content="[^"]*"` + `/s` and mangled every shell that carried a commented-out og:title note (the replacement landed INSIDE the comment; the real tag's opening was shredded -- proven live in pass 27). The operative surface was never the `s` flag: `[^" ]` matches newlines without any flag, so "removing dotall" while keeping `[^" ]*` fixes nothing. Single-line matching means excluding the line terminators IN THE CLASS: `[^\"\r\n]*`. The regression pair lives in `tests/engine.test.js` (og:title fragment into injectMeta, robots fragment into generate404); the 404 robots strip needs no anchor change because its trailing `/\?>` already forbids the cross-line match -- the test pins that, it does not assume it.

**Lesson: CLI-to-engine flag pass-through.** The engine accepted `--force`/`--clean` (`prerender(cfg, {force})`, `cleanCache()`) but `bin/cli.mjs` only passed `{root}` in the call site for `prestruct build`: `--force` was silently ignored ("(cached)" + stale HTML shipped), `--clean` was a no-op. Caught by the tarball e2e (fresh-project, real npm morphology) -- a repo-shape test could not see it because the CLI lived in a different module instance. Rule: any engine option reachable from a CLI surface needs the args-to-options pass-through verified via an installed-package run, not a repo run.

**Lesson: a flag that mutates config is only seen where that object is read (2026-12-05).** `prestruct build --static` set `config.hydrate = false` on the CLI's loaded config, and the engine's strip read the module-level `config` -- which only the direct-run path (`main()`) assigns, because the CLI calls `prerender(cfg)` in-process and passes `cfg` as an argument. The flag was accepted, validated, and silently did nothing. Same class as the pass-through lesson above, different seam: the option arrived, but at an object the reader never consults. Rule: an engine behavior keyed on config must read the `cfg` handed to the function, not module state the caller may not have set; when a CLI sets a config value for the engine, assert it through the installed-package e2e, not by reading the CLI source. The fix here threads `staticBuildActive` from `cfg` inside `prerender()`.

**Lesson: the prerender fills the markup, so a missing entry script hides (2026-12-05).** `init/index.html` had no `<script type="module" src="/src/main.jsx">`, so vite built no bundle at all and nothing hydrated. The page looked correct because prerender had already filled `<div id="root">` -- which is exactly what a static build looks like, so no visual check, no audit row, and no test noticed. It surfaced only when a new e2e assertion demanded the hydrate build ship a client entry ("both ways" for the static mode). Rule: a scaffold's default must be asserted positively (the entry exists, the bundle is non-empty) -- absence of a failure is not evidence of a working default.

### Sync discipline (CI-enforced)

`engine/` -> `init/` -> `example/` via `node scripts/sync-engine.mjs` (check mode in CI). Touch an engine file, never edit the deployed copies, always follow with a sync run. `qc.test.mjs` fails on drift -- that check IS the generator's proof of execution.

The generator's `CONTRACT` array is the ONE file list. `engine-sync-check.yml` runs `node scripts/sync-engine.mjs check` (node builtins only, no install), so the workflow cannot drift from the generator the way a hand-copied list did (an earlier workflow list held 6 of the 10 contract files).

**Lesson: the example target is generated, not release-synced (2026-10-29).** `sync-example.yml` was retired. It fired on `release: published` and copied six files from `init/` into `example/`, but it was both dead and wrong. Dead: GitHub does not run workflows from events created by the default `GITHUB_TOKEN` (the anti-recursion rule), and `publish.yml` mints the release with `github.token` -- it last ran 2026-05-31 on a human-authored release and never fired for the bot-authored v1.0.0/v1.1.0. Wrong: four of its six files were already generator `CONTRACT` files, so it re-copied what the generator already kept identical, and it `cp`'d `init/src/AppIslands.jsx` (the template skeleton) over `example/src/AppIslands.jsx` (the live island registry -- `EmailIsland`, `SessionTrail`, `ScrollMarker`). A run would have wiped the example's islands. The fix folds the one genuinely-shared file into the generator: `engine/ ssr.config.example.js` is now a CONTRACT file (its `example/` copy had gone stale, missing the "Family ride-alongs" block), and `AppIslands.jsx` stays example-owned -- the generator never overwrites it. `qc.test.mjs` pins both halves: the workflow is gone, and the example's islands still register real components the template lacks.

---

## CI and the staging flow (adopted 2026-10-29)

`staging` is the permanent integration branch: work branches off it, PRs target it, promotion to `main` is the only path to production. Never delete it. The fleet reference is `dhaupin/poststruct#32`.

- **CI covers `staging` and `main`.** `test.yml`, `engine-sync-check.yml`, and `crashtest.yml` list both branches; `docs.yml` builds docs on both.
- **Every deploy job is gated to `main`.** The guard now lives INSIDE the reusable docs lane (`dhaupin/freestruct/.github/workflows/docs-lane.yml`), not in the caller: `docs.yml` is a thin caller, and the lane's `deploy` job carries `if: github.ref == 'refs/heads/main'`. This is the load-bearing part: once `staging` is in a deploy workflow's trigger list, the trigger no longer keeps staging content out of production -- the job must say so itself, and gating it in the shared lane means every caller inherits the guard. A `staging` push is `refs/heads/staging` and a PR is `refs/pull/N/merge`, so both skip; only a `main` push publishes.
- **Promotion drifts the branches by one.** A merge-commit promotion puts a commit on `main` that `staging` lacks. Fast-forward after every promotion: `git push origin origin/main:staging`.
- **`tests/qc.test.mjs` pins the contract** -- drop `staging` from a trigger, point `docs.yml` away from the lane, or drop its Pages permissions and the battery goes red.

**Lesson: a hand-copied runbook drifts; call the lane (2026-10-29).** The Jekyll -> freestruct -> pagefind -> Pages runbook lived inline in seven rig repos and had already drifted on ruby version, action versions, and freestruct sourcing (`dhaupin/flowforge#9`). freestruct promoted it to a reusable `on: workflow_call` lane (`dhaupin/freestruct#31`) and `docs.yml` is now a ~53-line caller pinned to a freestruct SHA. Two consumer traps, both handled in the caller's `with:` block: (1) the lane defaults `freestruct-cmd` to freestruct's IN-REPO layout (`node bin/freestruct.mjs`), but a consumer that installs freestruct as an npm devDep must override it (`node node_modules/freestruct/bin/freestruct.mjs`); (2) the lane runs a crashtest dogfood leg, so a consumer pins `crashtest-ref` to the version its committed ledger was cut with. A reusable workflow cannot be tested locally -- land it on `staging`, where the lane BUILDS but the in-lane guard skips the deploy, and let CI prove the build legs before any promotion.

**Lesson: a workflow that fails to PARSE fails with ZERO jobs.** `docs.yml` carried `- name: Run freestruct strict (SEO layer: canonical, ...)` -- an unquoted YAML scalar with a `: ` inside it. YAML reads that colon as a mapping separator and the whole file is invalid. GitHub's symptom is a run that appears and completes `failure` with **0 jobs** and no step log, which reads like a runner problem, not a syntax problem. It had ridden every `staging` push since `c07565f` because the trigger still said `[main]` on `main`, where the older parseable copy ran green. Two rules: quote any `name:`/`run:` scalar that contains a colon, and treat a 0-job failure as a parse error first -- `python3 -c "import yaml,sys; yaml.safe_load(open('.github/workflows/<wf>.yml'))"` names the line in one shot.

## Docs audit: one shared runner, per-repo gate sets (prestruct#75)

`npm run lint:docs` is ONE runner, not a `&&` chain. `scripts/run-docs-audit.cjs` (prestruct's gate set + voice + exit) drives `scripts/lib/docs-audit.cjs` (the runner: discovery, one findings list, per-gate count line, gate selection). The runner is **vendored** from `dhaupin/freestruct` (freestruct's `scripts/run-docs-audit.cjs` is the first caller), so the two repos share one docs-audit engine and differ only in gates, globs and allow-lists.

**Why the runner is vendored, not imported (owner rule).** A consumer may have prestruct without freestruct, or freestruct without prestruct. So the runner depends on node builtins only and neither repo imports the other at runtime; `tests/docs-audit.test.mjs` pins this (builtins-only requires, no consumer-facing dep field names the sibling, no runtime import across `engine/`+`bin/`+`scripts/`). The ONE allowed freestruct coupling is the devDependency the docs deploy lane needs (`docs.yml` `freestruct-cmd: node node_modules/freestruct/bin/freestruct.mjs`) -- dev-only, never shipped.

**What converged and what did not.** prestruct's gates are `frontmatter`, `links`, `nav`, `style`, `truthfulness`, `language` (shells out to `scripts/check-language.cjs` so one command covers it), and `jekyll` (the build-time Liquid class: a two-argument single-arg string filter, crashtest#23, and any `{% tag %}` outside the Jekyll 4.x set, prestruct#77 -- ported from poststruct's `check-jekyll-filters.cjs`). Claims (`scripts/check-fiction-signatures.cjs`) stays a SEPARATE `lint:claims` script -- the same split freestruct keeps. Two deliberate divergences:

- **`nav` is forward-only here.** freestruct's `nav` gate is bidirectional (every menu URL resolves AND every page is listed). prestruct's sidebar is a curated menu -- the playbooks index is the hub and the discussions + playbook detail pages are linked from prose, not the menu -- so prestruct checks only that every menu URL resolves and none is duplicated. Porting the reverse rule would red-line correct pages.
- **No `codefmt` gate.** freestruct's `codefmt` pins its engine header convention (`// engine/<file>.js - <purpose>`). prestruct's engine sources use a `/** ... */` block header instead, so the gate would be a convention change, not a port. Out of scope for the convergence.

**Boundary: the runtime audit does NOT converge.** `engine/scripts/audit.js` already carries one contract, remapped per engine -- leave it. And build wiring stays per-repo: prestruct chains `audit-if-configured.cjs` into the template build (a configured scaffold fails its own build on head regressions), while freestruct keeps `audit` a separate subcommand. A product-contract choice, not drift.

**Crosslinks:** [README](./README.md) for quick start, docs site under `docs/` (deploy: `docs/guides/cloudflare.md`, proxy: `README-proxy.md`, CLI: `docs/guides/cli.md`, config: `docs/guides/config.md`), pass log in `labs/TASKS.md`.
