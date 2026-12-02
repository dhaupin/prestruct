---
version: 1.6.0
permalink: /discussions/announcing-v1.6.0/
layout: default
title: "Announcing prestruct v1.6.0"
description: "prestruct v1.6.0 - the correctness round: two formerly-buildable configs now fail validation, the audit grades across pages, and seven named SEO seams are implemented."
comments: false
nav_order: 27
---
# prestruct v1.6.0

prestruct is a build-time SEO prerender tool for Vite + React apps. v1.6.0 is the correctness round: the engine now refuses two configs that used to build, the audit learned to see across pages instead of one at a time, and seven SEO seams the docs promised but never implemented are implemented. It will be on npm at tag time:

```bash
npm i -D prestruct
```

**Read the cherry-picker notes before you update.** Two of these changes stop a build that used to pass, on purpose. Both were shipping the wrong head silently, and a silent wrong head is the one failure a prerender tool cannot afford.

## What will stop building

- **Routes that resolve to one file are now an error.** Routes were compared as raw strings, so `/blog` and `/blog/` were different strings that `path.join` wrote to one file, and the second page won. The same held for `//a` vs `/a` and for an NFC/NFD pair. These collide on every platform, so they fail. The case-only class (`/Blog` vs `/blog`) is legal on Linux and fatal on macOS and Windows, so it warns rather than failing a config that builds correctly for the machine it was written on.
- **A `siteUrl` carrying a query or fragment is now an error.** `https://e.test/?x=1` joined with `/about` is the home page with a junk query, not `/about`, so every route on such a site claimed one canonical. The join now parses the URL, clears the query and fragment, and keeps the path, so a subdirectory install (`https://e.test/sub/`) still resolves under its prefix.

A config-level `faqs` key is also retired: it had no reader, so a host that set it shipped no FAQPage at all. Set `faqs` on the route's `meta` instead; the old key now warns with the replacement.

Re-run `npm run validate` and `npm run build` after updating.

## The audit now grades the site, not just the page

Every class the audit owned was a property of a single baked head, so the failures that only exist BETWEEN pages were invisible. Measured before the fix: a fixture with three pages sharing a title, a sitemap `<loc>` pointing at a page that was never baked, and a noindex page listed in the sitemap produced **0 failures**. The site could not rank and the audit called it clean.

Four site-level checks now ride the same report. A duplicate `<title>` across pages is a FAIL, because Google picks one and suppresses the rest. A canonical claimed by more than one page is a FAIL. A duplicate meta description is a WARN, because Google rewrites snippets and applies no suppression penalty - failing it would claim a harm that does not exist. Every sitemap `<loc>` must resolve to a page this build baked, or it FAILs, since a `<loc>` with no file behind it is a 404 we invited.

## Seven seams the docs named and the engine did not implement

Each was reachable from config, described in the docs, or named in an audit message, and did none of what it said. A route can now set `noindex` and drop out of the sitemap and `llms.txt`. A route can set `og:type`, so an article no longer unfurls as a site root. JSON-LD identity nodes carry stable `@id`s, so a route's own nodes can reference them across script blocks, and a new `org: { logo, sameAs }` key fills the fields the Organization rich result wants. The auto BreadcrumbList keeps the served trailing slash, skips segments that are not routes, and stops using the wordmark as a crumb. The AEO robots preset gained the `User-agent: *` catch-all it implied but never wrote. And the SSR loading verb switched behind a resolver, so the vite 9 move is not a future discovery.

## Five hardening fixes

A malformed cache file no longer crashes with a message naming neither the cache nor the file. `llms.txt` no longer interpolates a page title as inline markdown, where `[Docs](https://evil.test)` shipped a live off-site link into a file meant to describe this site. And the SSRF guard is no longer literal-only: `localhost.localdomain` and `ip6-localhost` are loopback aliases and are refused, with hop 0 guarded as well as every redirect hop.

## Quality layer

Battery 438 -> 466 across 24 files. The docs audit, the engine sync check, the pack lint, and the claims scan run on every push and pull request, and the example site still builds 10/10 pages with 0 audit failures. The npm parity gate gained teeth in this round too: it previously passed with the docs npm link deleted, and now a dropped surface reds CI instead of shipping a package nobody can find.

## Links

- Repo and docs: https://github.com/dhaupin/prestruct / https://prestruct.creadev.org
- npm: https://www.npmjs.com/package/prestruct
- Changelog: https://github.com/dhaupin/prestruct/blob/main/CHANGELOG.md
- Issues: https://github.com/dhaupin/prestruct/issues
