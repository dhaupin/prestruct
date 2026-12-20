# Prestruct

[![crashtest proxy hardening](https://img.shields.io/github/actions/workflow/status/dhaupin/prestruct/crashtest.yml?branch=main&label=crashtest%20hardening)](https://github.com/dhaupin/prestruct/actions/workflows/crashtest.yml)

**Build-time SEO prerender for Vite + React.** Validate your `ssr.config.js`, build, inject meta, prerender every route to static HTML. No framework migration, no runtime SSR.

Site: <https://prestruct.creadev.org>. Docs: <https://docs.creadev.org/prestruct>.

Status: **1.7.0, the static build mode.** `prestruct build --static`, or `hydrate: false` in `ssr.config.js`, ships the prerendered HTML with no client runtime - no entry `<script type="module">`, no `modulepreload` links, and the files they named deleted from `dist/assets` - while the audit still runs and can still fail the build. Two fixes ride with it, both found while testing the mode: `prestruct init` had been shipping a scaffold with no client entry at all, so every scaffolded site was static-only by accident and looked right while never responding, and the head injectors anchored at the first `</head>` in the document, which took a `head.html` that spelled the tag out in a comment and rendered the comment's tail as body text on every page. `package.json` is the single version source; this line and the side package.jsons are held to it by a test, so a release cannot leave one behind.

---

## Quick Start

```bash
# In an existing Vite + React project:
npm i -D prestruct
npx prestruct init          # never clobbers existing files
cp ssr.config.example.js ssr.config.js   # then edit siteUrl + routes
npx prestruct build
```

Build runs the whole pipeline: validate -> `vite build` -> inject meta -> prerender routes. Output lands in `dist/` with one `index.html` per route, `sitemap.xml`, and `404.html`.

**Live demo:** https://prestruct.creadev.org (built with prestruct; source in `example/`).

Prefer raw npm scripts over the CLI? The `init/` template scaffolds `scripts/prerender.js` + `scripts/inject-brand.js` you can wire into `package.json` directly -- see [docs/guides/cli.md](./docs/guides/cli.md).

---

## Config

```js
// ssr.config.js
export default {
  siteUrl: 'https://yoursite.com',
  siteName: 'Your Site',
  routes: [
    {
      path: '/',
      priority: '1.0',
      meta: {
        title: 'Home | Your Site',
        description: 'Homepage description (150-160 chars).',
      },
    },
    { path: '/about', priority: '0.8', meta: { title: 'About | Your Site' } },
  ],
}
```

Full reference (platform, islands, JSON-LD, `fetchRoutes()`, deployId footer, `PRESTRUCT_STRICT`): [docs/guides/config.md](./docs/guides/config.md).

---

## CLI

```bash
npx prestruct init      # scaffold template files, never clobber
npx prestruct build     # validate -> vite build -> inject -> prerender
npx prestruct build --static  # same pipeline, no client bundle (content sites)
npx prestruct validate  # check ssr.config.js; exit 1 on bad config
npx prestruct audit     # grade the baked dist/; exit 1 on FAIL rows
npx prestruct indexnow  # submit the baked sitemap URLs (--dry-run is CI-safe)
npx prestruct clean     # clear the prerender route cache
```

### Static mode: no client bundle

`prestruct build --static` (or `hydrate: false` in `ssr.config.js`) runs the same pipeline and ships the same prerendered HTML, minus the client runtime: no entry `<script type="module">`, no `modulepreload` links, and the files those tags named are deleted from `dist/assets`. The stylesheet stays.

That is the right build for a site whose pages are content - docs, marketing, a landing page - where the bundle exists only to hydrate React and drive client-side routing. The trade-off is the same thing stated the other way: every navigation is a full page load, and there is no SPA transition. Islands need a client runtime, so a static build warns loudly about any `<pre-island>` it finds rather than shipping placeholders that will never mount. The audit still runs and can still fail the build.

Incremental builds: `.prestruct/cache/` stores rendered HTML; unchanged routes are skipped on rebuild unless the shell changes. Fix a config mistake silently? Rebuild with a validation pass first (`npx prestruct validate` prints errors line-by-line).

---

## Architecture

```
ssr.config.js
      |
      v
prestruct build (or npm run build in the template)
      |
      |- validate        structured [prestruct] diagnostics
      |- vite build      JS/CSS bundles in dist/assets/
      |- inject-brand    meta + OG + JSON-LD into dist/index.html
      `- prerender       vite.ssrLoadModule per route -> static HTML
```

Static HTML is served directly at deploy time (Cloudflare Pages default). No runtime SSR. Client-only dynamic content mounts into `<pre-island>` elements after hydration.

---

## Repo layout (this monorepos the npm package)

| Path | Purpose |
|------|---------|
| `engine/` | Single source of truth for `prerender.js`, `inject-brand.js`, `validate-config.js`, islands + usePageMeta. |
| `bin/cli.mjs` | The `prestruct` executable (init/build/validate/audit/indexnow/clean). |
| `init/` | Project template `prestruct init` scaffolds, including `scripts/proxy.js` (VPS) and `proxy.worker.js` (Cloudflare Worker). |
| `example/` | Working demo site (8 routes), kept byte-identical to engine via `scripts/sync-engine.mjs`. |
| `packs/` | In-repo crashtest pack (`public/prestruct-proxy` v0.4.0) attacking the bot-proxy pair on both runtimes. |
| `docs/` | Full docs site, AGENTS-built with Pagefind. |
| `tests/` | vitest battery, including the engine sync contract test. |

If you touch `engine/`, run `node scripts/sync-engine.mjs` or CI will fail the byte-identical check. Details in [AGENTS.md](./AGENTS.md).

---

## Bot proxy (optional, additive)

Prerendered HTML covers every route in `ssr.config.js`. Everything else serves the SPA shell. The optional render proxy intercepts bots and serves live Puppeteer HTML for the rest -- deploy it on a cheap VPS ([README-proxy.md](./README-proxy.md), Option A: Node + Puppeteer) or as a Cloudflare Worker with Browser Rendering (Option B). Humans always get static CF Pages output; the two layers stack, they don't replace each other.

---

## Crash testing (in-repo pack)

`packs/public/prestruct-proxy` (pack v0.4.0) is this repo's own adversarial pack for the bot-proxy pair above: five wire-level contracts (method matrix, hostile-path fuzz, bot-render 302 fallback, refresh-secret strict parity, cache-key variant parity), run through the [crashtest](https://github.com/dhaupin/crashtest) harness against both runtimes. Attack route names come from the host `moduleCtx`, so the pack runs against any wiring. Latest results live in [labs/hardening.md](./labs/hardening.md), the CI-comparable ledger in [labs/crashledger.json](./labs/crashledger.json).

The pack rides the published tarball (`package.json` `files` carries `packs/`, poststruct#79), so `npm i prestruct` delivers it under `node_modules/prestruct/packs/`. Adopting it from another repo is one line in that repo's `crashtest.config.js` - the whole checkout, one pack dir, or the installed path: `packs: ['/abs/path/to/prestruct/packs']` (or `packs: ['node_modules/prestruct/packs']`) -- contract table and runbook in [packs/README.md](./packs/README.md).

---

## Deploy

- Cloudflare Pages: [docs/guides/cloudflare.md](./docs/guides/cloudflare.md) (`npm run build`, output `dist/`, Node 20+).
- Any static host works too: `dist/` is a plain static folder.

---

## Stack

- Vite 5-8 (the example lane and the template battery both run Vite 8; Vite 5-7 also render)
- React 18 and 19 (the example lane and the template battery run React 19; React 18 also renders)
- React Router v6 and v7 both work: v6 via the `./server.js` subpath, v7 via the package-root fallback -- scaffold imports use the namespace+destructure form so CJS v7 passes vite SSR (docs and generated HTML render from v7 live)
- Cloudflare Pages default; any static host otherwise
- Node 20.19+ (Vite 8's engine floor)

---

## Publishing state

**prestruct is on npm: <https://www.npmjs.com/package/prestruct>** (1.2.0 is the latest tagged release; `main` carries 1.3.0, version-bumped ahead of its tag). Releases go through `publish.yml`, GitHub Actions OIDC trusted publishing with npm provenance -- verify with `npm audit signatures`. The tag drives the whole lane: npm publish, then a GitHub release cut from the same tag with its notes extracted from `CHANGELOG.md`. `main` may be ahead of the latest tag; its version pins are the next planned release.

Local install test from the registry tarball passed: `init` never clobbers, `build` produces full `dist/` (baked meta, sitemap, 404).

**Legal:** using prestruct means agreeing to [LICENSE](./LICENSE) and [LEGAL.md](./LEGAL.md). Fair-Code: commercial SaaS use is restricted.

---

## Read next

- [AGENTS.md](./AGENTS.md) -- engineering history, gotchas, hard rules, what's in/out of scope.
- [labs/prd-prestruct.md](./labs/prd-prestruct.md) -- roadmap.
- [docs/](./docs/index.md) -- full site (SEO, routing, islands, proxy, Cloudflare).
- **The workshop** -> [Creadev.org](https://creadev.org) (the same home as the docs, the demo, and the npm package).

_No runtime deps added. Config is the API._
