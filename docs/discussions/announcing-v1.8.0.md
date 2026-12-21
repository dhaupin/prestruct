---
version: 1.8.0
permalink: /discussions/announcing-v1.8.0/
layout: default
title: "Announcing prestruct v1.8.0"
description: "prestruct v1.8.0 puts the site identity under a contract: one declaration, held to site-identity across the engine config and the docs lane, plus the family's suite launcher in the docs header."
comments: false
nav_order: 30
---
# prestruct v1.8.0

prestruct is a build-time SEO prerender tool for Vite + React apps. v1.8.0 is about the one file every site in the family now declares: `site.config.js`. The engine has read its name and URL out of the derived config for a while; what it never had was a way to say what a valid declaration looks like, so each tree kept its own idea and the docs lane kept a third copy in `_config.yml`.

## One declaration, three surfaces, one contract

`site.config.js` is the authored identity. `site-identity` is the contract it is held to, and 1.8.0 makes that real across the surfaces prestruct owns:

- the **declaration** itself,
- `example/ssr.config.js`, the engine config the build reads,
- `docs/_config.yml`, the docs lane's `url`, `baseurl` and title.

`tests/site-identity.test.mjs` reads all three and refuses any that disagrees with the declaration or with the contract. The test is the point: a hand-kept second copy of a site's name is not a bug you notice, it is a bug that surfaces as a wrong canonical three deploys later.

The contract got stricter underneath this release, which is why the pin moved with it. `site-identity` 1.0.1 refuses a `url` or `docs.host` that carries credentials, a query, a fragment or a path - values that used to pass and were then published in canonical links and sitemaps. prestruct reads the identity through the derived `ssr.config.js` rather than at runtime, so there is nothing to validate at load; the contract test is where a build-time tool's identity check belongs, and it is where this one is.

## The suite launcher in the docs header

The docs header now carries the family's suite launcher (#182): a disclosure listing the sibling products, fed from the roster in `_config.yml`, with its own stylesheet. A reader who lands on prestruct's docs from a search result can reach the rest of the family without going back to a search box. The markup is a native `<details>` element, so it works with scripting off, and the icon rotation is CSS.

```bash
npm i -D prestruct@1.8.0
```

Nothing changes for a tree that does not use `site.config.js`: the engine still reads `ssr.config.js`, and the prerender, the static mode and the audits are the ones 1.7.0 shipped. The battery holds at 485 tests across 27 files.
