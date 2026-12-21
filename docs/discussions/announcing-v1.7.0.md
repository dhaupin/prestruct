---
version: 1.7.0
permalink: /discussions/announcing-v1.7.0/
layout: default
title: "Announcing prestruct v1.7.0"
description: "prestruct v1.7.0 adds the static build mode, which ships the prerendered HTML with no client runtime - and fixes the scaffold that never had a client entry and the head anchor that a comment could capture."
comments: false
nav_order: 29
---
# prestruct v1.7.0

prestruct is a build-time SEO prerender tool for Vite + React apps. v1.7.0 ships the prerendered HTML with no client runtime at all, if that is what a site wants. Getting there meant testing the build in both directions, and the test found two bugs that had been shipping quietly: every `prestruct init` scaffold was static-only by accident, and a comment in `head.html` could capture the whole head injection.

```bash
npm i -D prestruct
```

**Cherry-pickers must act on the head anchor.** If your `head.html` spells out the closing head tag in a comment, your pages have been rendering that comment's tail as body text, and the SEO audit passed the whole time because every tag was still there as bytes. Copy `scripts/head-anchor.js` and its four call sites.

## A prerendered page was still paying for React

A static page does not need a client bundle. On a real adopter, a fully prerendered page shipped 466 KB of JavaScript (417 KB vendor, 49 KB app) whose only job was to hydrate React and drive client-side routing - on a page whose markup was already in the HTML.

`prestruct build --static` runs the same pipeline and ships the same result with that runtime removed. The entry `<script type="module">` and its `modulepreload` links are dropped at write time, which matters for a cached route too, and the files those tags named are deleted from `dist/assets`. The stylesheet stays, the markup stays, and the audit still runs and can still fail the build.

The config spelling is `hydrate: false` in `ssr.config.js`, so a build driven by a config file rather than a flag gets the same result.

Verified on the example: the hydrate build and the static build differ by exactly those three lines and nothing else, with zero `.js` files left behind.

The trade-off is stated rather than hidden: every navigation is a full page load, there is no SPA transition, and islands need the runtime. A static build that finds a `<pre-island>` warns about it instead of shipping a placeholder that can never mount. Choose the mode for content that is read rather than operated on.

Nothing changes for a build that does not set the flag. Cherry-pick `scripts/prerender.js` (the strip lives there) and, for the CLI spelling, `bin/cli.mjs`.

## The scaffold never had a client entry

`init/index.html` ended at `<div id="root"></div>`. There was no `<script type="module" src="/src/main.jsx">`, so vite built no bundle and nothing hydrated.

It looked fine, which is the problem. The prerender fills the markup, so a scaffolded site rendered a complete page on first load and simply never responded to anything afterwards. Prerendered markup is exactly what a static build looks like, so no audit row, visual check or test could tell the two apart. Every `prestruct init` site has been static-only by accident, and the example was the only tree that carried the tag.

The tag is in the template now, and its comment names the static mode. The e2e battery asserts that a hydrate build ships the client entry, which is the assertion that would have caught this: the static mode needed a both-ways test, and the both-ways test found the other half.

## A comment could capture the head injection

Every injector anchored at the first `</head>` in the document. A `head.html` that spelled that tag out in a comment - "injected before `</head>` by vite.config.js" is the shape - therefore took the injection inside the comment. The injected block's own `<!-- Open Graph -->` closed the comment early, the head closed at the literal tag, and the comment's tail rendered as body text at the top of every page. `deploy-id` was swallowed, and the Open Graph block survived by accident.

`engine/scripts/head-anchor.js`, synced to `init/` and `example/`, finds the first `</head>` that is not inside a comment. `inject-brand`, `prerender` (the tail and the 404 noindex) and `audit` all use it, `tests/head-anchor.test.js` pins the shape and guards against any other engine file spelling the tag in a `replace` or `split`, and an unterminated comment keeps the old first-match behaviour because a broken document has no better answer.

This is the failure mode a prerender tool cannot afford: the page looked right, the head was wrong, and the audit that exists to catch a wrong head was satisfied by the bytes.

## What a cherry-picker does

- Copy `scripts/head-anchor.js` and the four call sites (`inject-brand.js`, `prerender.js`, `audit.js`) if your `head.html` mentions the closing head tag in a comment. If it does not, the copy is still worth taking; it is the same behaviour for every document that never had the problem.
- Copy `init/index.html`'s client entry if you scaffolded a site from `prestruct init` before this release and never noticed that nothing hydrated. Check the built `index.html` for a module script before assuming you did.
- Take the static mode only if you want it: `--static`, or `hydrate: false`. There is no config change and no new required key.

The guides carry the details: `guides/config.md` for `hydrate` and the trade-off, `guides/performance.md` for shipping no bundle at all, and `guides/cli.md` for the flag.
