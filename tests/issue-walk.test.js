/**
 * tests/issue-walk.test.js
 * Battery for the 2026-10 issue-walk surfaces (prestruct#29/30/35/36/41/42/43/49):
 * IndexNow key + submission contract, the postBuild hook seam, the grouped
 * head additions (per-route JSON-LD, feed discovery, hreflang, verification,
 * SearchAction), config-driven JSON-LD defaults, the RRD-7 named-import
 * interop rewrite, the llms.txt generator, and the OG-image generation
 * block's validation + loud-skip posture.
 */
import { describe, it, expect } from 'vitest'
import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  injectMeta,
  mergeRoutes,
  generateLlms,
  rewriteRrdNamedImports,
  cacheSignature,
  cacheEntryValid,
  buildHeadExtras,
  generateSitemap,
  indexableRoutes,
} from '../engine/scripts/prerender.js'

import { buildDefaultJsonLd } from '../engine/scripts/inject-brand.js'

import {
  isValidIndexNowKey,
  resolveIndexNowKey,
  emitIndexNowKeyFile,
  readSitemapUrls,
  submitIndexNow,
} from '../engine/scripts/indexnow.js'

import { runPostBuildHooks } from '../engine/scripts/hooks.js'

import {
  resolveOgImageGeneration,
  renderRouteOgImage,
} from '../engine/scripts/ogimage.js'

const tmpdir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix + '-'))
const SITE = 'https://example.com'

// -- IndexNow (#36) ------------------------------------------------------------

describe('indexnow', () => {
  it('accepts only the documented key shape', () => {
    expect(isValidIndexNowKey('a'.repeat(32))).toBe(true)
    expect(isValidIndexNowKey('A'.repeat(32))).toBe(false) // uppercase hex out
    expect(isValidIndexNowKey('a'.repeat(31))).toBe(false)
    expect(isValidIndexNowKey(null)).toBe(false)
  })

  it('resolves the config key first, then the persisted file, else generates once', () => {
    const dir = tmpdir('in-key')
    expect(resolveIndexNowKey({ indexNow: false }, dir)).toBe(null)
    expect(resolveIndexNowKey({}, dir)).toBe(null)

    const persisted = path.join(dir, 'indexnow-key.txt')
    fs.writeFileSync(persisted, 'b'.repeat(32) + '\n', 'utf8')
    const fromFile = resolveIndexNowKey({ indexNow: true }, dir)
    expect(fromFile).toEqual({ key: 'b'.repeat(32), source: 'persisted (indexnow-key.txt)' })

    const cfg = resolveIndexNowKey({ indexNow: { key: 'c'.repeat(32) } }, dir)
    expect(cfg).toEqual({ key: 'c'.repeat(32), source: 'config' })

    const fromGenerated = resolveIndexNowKey({ indexNow: true }, tmpdir('in-key2'))
    expect(isValidIndexNowKey(fromGenerated.key)).toBe(true)
    expect(fromGenerated.source).toBe('generated')
  })

  it('refuses a malformed config key instead of shipping a broken keyLocation', () => {
    expect(resolveIndexNowKey({ indexNow: 'not-hex' }, tmpdir('in-bad'))).toBe(null)
  })

  it('emits <key>.txt into the output dir', () => {
    const out = tmpdir('in-emit')
    const file = emitIndexNowKeyFile('d'.repeat(32), out)
    expect(fs.readFileSync(file, 'utf8').trim()).toBe('d'.repeat(32))
    expect(path.basename(file)).toBe('d'.repeat(32) + '.txt')
  })

  it('readSitemapUrls walks the baked sitemap, null on absence/emptiness', () => {
    const out = tmpdir('in-sm')
    expect(readSitemapUrls(out)).toBe(null)
    fs.writeFileSync(path.join(out, 'sitemap.xml'), '<urlset><url><loc>SITE/</loc><url></urlset>'.replace(/SITE/g, SITE), 'utf8')
    expect(readSitemapUrls(out)).toEqual([SITE + '/'])
  })

  it('--dry-run submits nothing but prints the payload; not-configured fails clean', async () => {
    const out = tmpdir('in-dry')
    fs.writeFileSync(path.join(out, 'sitemap.xml'),
      `<urlset><url><loc>${SITE}/</loc></url></urlset>`, 'utf8')
    const dry = await submitIndexNow({ config: { indexNow: { key: 'e'.repeat(32) }, siteUrl: SITE }, configDir: out, outputDir: out, dryRun: true })
    expect(dry).toEqual({ ok: true, status: 'dry-run', reason: 'dry-run' })
    const off = await submitIndexNow({ config: {}, configDir: out, outputDir: out, dryRun: true })
    expect(off).toEqual({ ok: false, status: null, reason: 'not-configured' })
  })
})

// -- postBuild hooks (#41) ------------------------------------------------------

describe('hooks.postBuild', () => {
  it('is inert without a config seam', () => {
    expect(runPostBuildHooks({})).toEqual([])
    expect(runPostBuildHooks({ hooks: { postBuild: [] } })).toEqual([])
  })

  it('refuses to execute without runHooks: true (loud, nothing runs)', () => {
    const dir = tmpdir('hooks-gate')
    const sentinel = path.join(dir, 'sentinel.txt')
    const failures = runPostBuildHooks({
      hooks: { postBuild: [`node -e "require('fs').writeFileSync(process.argv[1], 'x')" ${JSON.stringify(sentinel)}`] },
    })
    expect(failures).toEqual([])
    expect(fs.existsSync(sentinel)).toBe(false) // gate held
  })

  it('runs the chain when runHooks: true, substituting placeholders and env facts', () => {
    const dir = tmpdir('hooks-run')
    const outResult = path.join(dir, 'out.txt')
    // The command learns the output dir from the PRESTRUCT_OUTPUT_DIR env var.
    const failures = runPostBuildHooks({
      runHooks: true,
      hooks: { postBuild: ['node -e "require(\'fs\').writeFileSync(process.argv[1], process.env.PRESTRUCT_SITE_URL)" ${OUTPUT_DIR}/out.txt'] },
    }, { siteUrl: SITE, outputDir: dir })
    expect(failures).toEqual([])
    expect(fs.readFileSync(outResult, 'utf8')).toBe(SITE)
  })

  it('collects nonzero hook exits as failures instead of riding through green', () => {
    const failures = runPostBuildHooks({
      runHooks: true,
      hooks: { postBuild: ['node -e "process.exit(3)"'] },
    }, { siteUrl: SITE, outputDir: os.tmpdir() })
    expect(failures.length).toBe(1)
    expect(failures[0].command).toContain('process.exit(3)')
  })

  it('kills a hung hook via the 30s timeout instead of stalling the build', async () => {
    const start = Date.now()
    const failures = runPostBuildHooks({
      runHooks: true,
      hooks: { postBuild: ['node -e "setTimeout(() => {}, 60000)"'] },
    }, { siteUrl: SITE, outputDir: os.tmpdir() })
    // execSync blocks, but the timeout guarantees it CANNOT block longer than
    // ~31s. This assertion guards the guardrail from drifting open again.
    expect(Date.now() - start).toBeLessThan(40000)
    expect(failures.length).toBe(1)
    expect(failures[0].signal).toBe('SIGTERM') // killed by timeout, not a clean exit
  }, 45000)
})

// -- grouped head additions (#35 + #49) -----------------------------------------

describe('injectMeta grouped head additions', () => {
  const SHELL = '<html><head><title>s</title></head><div id="root"></div></html>'

  it('injects per-route JSON-LD as its own block (single node)', () => {
    const out = injectMeta(SHELL, { jsonLd: { '@type': 'FAQPage', name: 'F' } }, '/faq', SITE, '', null)
    expect(out).toContain('<!-- JSON-LD (route) -->')
    expect(out).toContain('"@type": "FAQPage"')
  })

  it('wraps multiple route nodes in a @graph', () => {
    const out = injectMeta(SHELL,
      { jsonLd: [{ '@type': 'FAQPage' }, { '@type': 'Service' }] }, '/faq', SITE, '', null)
    expect(out).toContain('"@graph"')
    expect(out).toContain('"@type": "FAQPage"')
    expect(out).toContain('"@type": "Service"')
  })

  it('is rebuild-idempotent: a second pass replaces the route block, never stacks', () => {
    const once = injectMeta(SHELL, { jsonLd: { '@type': 'FAQPage', name: 'One' } }, '/faq', SITE, '', null)
    const twice = injectMeta(once, { jsonLd: { '@type': 'FAQPage', name: 'Two' } }, '/faq', SITE, '', null)
    expect((twice.match(/JSON-LD \(route\)/g) || []).length).toBe(1)
    expect(twice).toContain('Two')
    expect(twice).not.toContain('One')
  })

  it('emits feed autodiscovery, hreflang alternates (route override wins), and verification metas', () => {
    const out = injectMeta(SHELL,
      {
        alternates: [{ hreflang: 'de', href: SITE + '/de' }],
      },
      '/about', SITE, '',
      {
        feed: { url: SITE + '/feed.xml', title: 'Site feed' },
        alternates: [{ hreflang: 'en', href: SITE }, { hreflang: 'x-default', href: SITE }],
        verification: { 'google-site-verification': 'tok-123' },
      })
    expect(out).toContain('<link rel="alternate" type="application/rss+xml" title="Site feed" href="' + SITE + '/feed.xml" />')
    expect(out).toContain('hreflang="de"')   // route override wins: full takeover
    expect(out).not.toContain('hreflang="en"')
    expect(out).not.toContain('hreflang="x-default"')
    expect(out).toContain('<meta name="google-site-verification" content="tok-123" />')
  })

  it('SearchAction rides the home route only, wrapped in WebSite', () => {
    const home = injectMeta(SHELL, {}, '/', SITE, '', { searchUrl: SITE + '/search?q={query}' })
    const about = injectMeta(SHELL, {}, '/about', SITE, '', { searchUrl: SITE + '/search?q={query}' })
    expect(home).toContain('"SearchAction"')
    expect(home).toContain('"WebSite"')
    expect(about).not.toContain('"SearchAction"')
  })

  // -- Auto BreadcrumbList (config.breadcrumb) --------------------------------

  it('emits a BreadcrumbList per non-home route when breadcrumb is on', () => {
    const out = injectMeta(SHELL, { title: 'Getting Started | Site', crumbName: 'Getting Started' }, '/guides/getting-started', SITE, '',
      { breadcrumb: true, siteName: 'My Site' })
    expect(out).toContain('"@type": "BreadcrumbList"')
    expect(out).toContain('"name": "My Site"')
    expect(out).toContain('"name": "Guides"')
    // #139: the trail names the page, not its document title. The wordmark in
    // "Getting Started | Site" belongs in <title>, not in a crumb.
    expect(out).toContain('"name": "Getting Started"')
    const ld = out.slice(out.indexOf('<!-- JSON-LD (route) -->'))
    expect(ld).not.toContain('Getting Started | Site')
    expect(out).toContain('"item": "' + SITE + '/guides/getting-started"')
  })

  it('keeps the trailing slash the route is served with (#139)', () => {
    // Rebuilding the trail from bare segments dropped the slash, so every
    // crumb 308'd to the URL it had just named on a directory-served host.
    const out = injectMeta(SHELL, { title: 'K', crumbName: 'Keystones' }, '/chapters/keystones/', SITE, '',
      { breadcrumb: true, siteName: 'My Site', pagePaths: ['/', '/chapters/keystones/'] })
    expect(out).toContain('"item": "' + SITE + '/chapters/keystones/"')
    expect(out).not.toContain('"item": "' + SITE + '/chapters/keystones"')
  })

  it('skips an intermediate segment that is not a page (#139)', () => {
    // /chapters is not in the route set, so linking it would ship a crumb to a
    // 404. A shorter honest trail beats a longer broken one.
    const out = injectMeta(SHELL, { title: 'K', crumbName: 'Keystones' }, '/chapters/keystones', SITE, '',
      { breadcrumb: true, siteName: 'My Site', pagePaths: ['/', '/chapters/keystones'] })
    expect(out).toContain('"name": "Keystones"')
    expect(out).not.toContain('"name": "Chapters"')
    expect(out).not.toContain('"item": "' + SITE + '/chapters"')
  })

  it('ships no breadcrumb for the home route (a one-item trail is not a breadcrumb)', () => {
    const out = injectMeta(SHELL, { title: 'Home' }, '/', SITE, '', { breadcrumb: true, siteName: 'My Site' })
    expect(out).not.toContain('BreadcrumbList')
  })

  it('is off unless config.breadcrumb is exactly true', () => {
    const out = injectMeta(SHELL, { title: 'T' }, '/about', SITE, '', { siteName: 'My Site' })
    expect(out).not.toContain('BreadcrumbList')
  })

  it('is missing-only: a route carrying its own BreadcrumbList is never doubled', () => {
    const own = { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Custom' }] }
    const out = injectMeta(SHELL, { title: 'T', jsonLd: own }, '/about', SITE, '', { breadcrumb: true, siteName: 'My Site' })
    expect((out.match(/"@type": "BreadcrumbList"/g) || []).length).toBe(1)
    expect(out).toContain('"name": "Custom"')
    expect(out).not.toContain('"name": "My Site"')
  })

  it('coexists with a non-breadcrumb route node (the trail joins the route block)', () => {
    const out = injectMeta(SHELL, { title: 'T', jsonLd: { '@type': 'FAQPage' } }, '/faq', SITE, '',
      { breadcrumb: true, siteName: 'My Site' })
    expect(out).toContain('"@type": "FAQPage"')
    expect(out).toContain('"@type": "BreadcrumbList"')
    expect(out).toContain('"@graph"')
  })

  it('humanizes a leaf with no title, and a hyphenated segment', () => {
    const out = injectMeta(SHELL, {}, '/a/getting-started', SITE, '', { breadcrumb: true, siteName: 'S' })
    expect(out).toContain('"name": "A"')
    expect(out).toContain('"name": "Getting started"')
  })

  it('rides the cache signature: flipping breadcrumb on re-renders (QC-sweep class)', () => {
    const route = { path: '/about', meta: { title: 'T' } }
    const shell = SHELL
    const off = cacheSignature(route, SITE, shell, buildHeadExtras({ siteUrl: SITE }, null))
    const on  = cacheSignature(route, SITE, shell, buildHeadExtras({ siteUrl: SITE, breadcrumb: true, siteName: 'S' }, null))
    expect(on).not.toBe(off)
    expect(cacheEntryValid({ sig: off, html: 'x' }, route, SITE, shell, buildHeadExtras({ siteUrl: SITE, breadcrumb: true, siteName: 'S' }, null))).toBe(false)
  })

  it('junk values render nothing: malformed verification keys and non-object jsonLd drop silently', () => {
    const out = injectMeta(SHELL, { jsonLd: 'not-a-node' }, '/about', SITE, '', {
      verification: { 'bad key<n': 'x', good: '' },
    })
    expect(out).not.toContain('JSON-LD (route)')
    expect(out).not.toContain('bad key')
    expect(out).not.toContain('content="x"')
  })

  // -- Tail escaping (audit B2): the tail rides a FUNCTION replacer, which
  //    does not process `$`-syntax. Values must be escapeHtml'd only; a
  //    doubled `$$` from escapeReplacement shipped literally before the fix.
  it('tail values keep a literal $ (no $$ doubling from the replacement pipeline)', () => {
    const out = injectMeta(SHELL, {}, '/about', SITE, '', {
      feed: { url: SITE + '/feed$1.xml', title: 'Feed $& cost $120' },
      verification: { 'google-site-verification': 'tok$1$&' },
    })
    expect(out).toContain('href="' + SITE + '/feed$1.xml"')
    expect(out).toContain('title="Feed $&amp; cost $120"')
    expect(out).toContain('content="tok$1$&amp;"')
    expect(out).not.toContain('$$')
  })

  it('tail values still escape markup (the escapeHtml class survives)', () => {
    const out = injectMeta(SHELL, {}, '/about', SITE, '', {
      feed: { url: SITE + '/f.xml?a=1&b=2', title: '<b>&</b>' },
      alternates: [{ hreflang: 'de', href: SITE + '/de?a=1&b=2' }],
    })
    expect(out).toContain('href="' + SITE + '/f.xml?a=1&amp;b=2"')
    expect(out).toContain('title="&lt;b&gt;&amp;&lt;/b&gt;"')
    expect(out).toContain('href="' + SITE + '/de?a=1&amp;b=2"')
  })

  // -- Per-route og:image object companions (audit B4) -------------------------
  const OG_SHELL = '<html><head><title>s</title>'
    + '<meta property="og:image" content="https://cdn.test/global.png" />'
    + '<meta name="twitter:image" content="https://cdn.test/global.png" />'
    + '<meta property="og:image:width" content="1200" />'
    + '<meta property="og:image:height" content="630" />'
    + '<meta property="og:image:alt" content="global alt" />'
    + '</head><div id="root"></div></html>'

  it('a route object og:image replaces the global companions with its own', () => {
    const out = injectMeta(OG_SHELL, { ogImage: { url: 'https://cdn.test/route.png', width: 800, height: 400, alt: 'route alt' } },
      '/about', SITE, '', null)
    expect(out).toContain('content="https://cdn.test/route.png"')
    expect(out).toContain('property="og:image:width" content="800"')
    expect(out).toContain('property="og:image:height" content="400"')
    expect(out).toContain('property="og:image:alt" content="route alt"')
    expect(out).not.toContain('content="1200"') // global width gone
    expect(out).not.toContain('content="630"')
    expect(out).not.toContain('global alt')
  })

  it('a route object og:image with no companions strips the stale globals', () => {
    const out = injectMeta(OG_SHELL, { ogImage: { url: 'https://cdn.test/route.png' } },
      '/about', SITE, '', null)
    expect(out).toContain('content="https://cdn.test/route.png"')
    expect(out).not.toContain('og:image:width')
    expect(out).not.toContain('og:image:height')
    expect(out).not.toContain('og:image:alt')
  })

  it('a string og:image override leaves the global companions in place', () => {
    const out = injectMeta(OG_SHELL, { ogImage: 'https://cdn.test/route.png' }, '/about', SITE, '', null)
    expect(out).toContain('content="https://cdn.test/route.png"')
    expect(out).toContain('property="og:image:width" content="1200"')
    expect(out).toContain('property="og:image:alt" content="global alt"')
  })
})

// -- JSON-LD defaults (#30) ------------------------------------------------------

describe('inject-brand JSON-LD defaults', () => {
  it('builds Organization + WebSite from config identity keys', () => {
    const ld = buildDefaultJsonLd({ siteUrl: SITE + '/', siteName: 'Creadev', author: 'dhaupin' })
    expect(ld['@context']).toBe('https://schema.org')
    // #141: every identity node carries a stable @id so a route's own nodes
    // can reference it across the separate <script> blocks.
    expect(ld['@graph'][0]).toEqual({
      '@type': 'Organization',
      '@id': SITE + '/#org',
      name: 'Creadev',
      url: SITE,
      founder: { '@id': SITE + '/#person' },
    })
    expect(ld['@graph'][1]).toEqual({ '@type': 'Person', '@id': SITE + '/#person', name: 'dhaupin' })
    expect(ld['@graph'][2]).toEqual({
      '@type': 'WebSite',
      '@id': SITE + '/#site',
      name: 'Creadev',
      url: SITE,
      publisher: { '@id': SITE + '/#org' },
    })
  })

  it('emits org logo and sameAs when configured (#141)', () => {
    const ld = buildDefaultJsonLd({
      siteUrl: SITE,
      siteName: 'Creadev',
      org: { logo: SITE + '/logo.png', sameAs: ['https://github.com/dhaupin', 'https://x.com/dhaupin'] },
    })
    const org = ld['@graph'].find(n => n['@type'] === 'Organization')
    expect(org.logo).toEqual({ '@type': 'ImageObject', url: SITE + '/logo.png' })
    expect(org.sameAs).toEqual(['https://github.com/dhaupin', 'https://x.com/dhaupin'])
  })

  it('accepts an ImageObject logo and a bare-string sameAs (#141)', () => {
    const ld = buildDefaultJsonLd({
      siteUrl: SITE,
      siteName: 'C',
      org: { logo: { url: SITE + '/l.png', width: 512, height: 512 }, sameAs: 'https://github.com/x' },
    })
    const org = ld['@graph'].find(n => n['@type'] === 'Organization')
    expect(org.logo).toEqual({ '@type': 'ImageObject', url: SITE + '/l.png', width: 512, height: 512 })
    expect(org.sameAs).toEqual(['https://github.com/x'])
  })

  it('accepts the object author form and never emits a nameless Person (#141)', () => {
    const ld = buildDefaultJsonLd({ siteUrl: SITE, siteName: 'C', author: { name: 'dhaupin', url: 'https://d.example' } })
    const person = ld['@graph'].find(n => n['@type'] === 'Person')
    expect(person.name).toBe('dhaupin')
    expect(person.url).toBe('https://d.example')
    // An author object with no name cannot make a valid Person.
    const nameless = buildDefaultJsonLd({ siteUrl: SITE, siteName: 'C', author: { url: 'https://d.example' } })
    expect(nameless['@graph'].some(n => n['@type'] === 'Person')).toBe(false)
  })

  it('falls back to the author as the org name and returns null with nothing derivable', () => {
    expect(buildDefaultJsonLd({ author: 'dhaupin' })['@graph'][0].name).toBe('dhaupin')
    expect(buildDefaultJsonLd({})).toBe(null)
  })

  it('injectBrand ships the defaults only when buildJsonLd is absent and not opted out', async () => {
    const dir = tmpdir('inj-def')
    const shell = '<html><head><title>x</title></head><body><div id="root"></div></body></html>'
    fs.writeFileSync(path.join(dir, 'index.html'), shell, 'utf8')
    const { injectBrand } = await import('../engine/scripts/inject-brand.js')
    injectBrand(
      { siteUrl: SITE, siteName: 'S', buildJsonLd: () => [] },
      dir,
    )
    expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).not.toContain('ld+json')

    injectBrand({ siteUrl: SITE, siteName: 'S' }, dir)
    const injected = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
    expect(injected).toContain('"@type": "Organization"')

    injectBrand({ siteUrl: SITE, siteName: 'S', jsonLdDefaults: false }, dir)
    expect(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')).not.toContain('ld+json')
  })
})

// -- RRD-7 named-import interop (#29) --------------------------------------------

describe('rewriteRrdNamedImports', () => {
  it('rewrites a named import into the dual-major namespace interop', () => {
    const out = rewriteRrdNamedImports("import { Routes, Route, useLocation } from 'react-router-dom'\n")
    expect(out).toContain("import * as rrdInteropNs_1 from 'react-router-dom'")
    expect(out).toContain('const { Routes, Route, useLocation } = rrdInteropNs_1.default ?? rrdInteropNs_1')
    expect(out).not.toMatch(/import\s+\{[^}]+\}\s+from\s+['"]react-router-dom['"]/)
  })

  it('numbers the namespace per statement (no duplicate consts across statements)', () => {
    const out = rewriteRrdNamedImports([
      "import { Routes } from 'react-router-dom'",
      "import { Link } from 'react-router-dom'",
    ].join('\n'))
    expect(out).toContain('rrdInteropNs_1')
    expect(out).toContain('rrdInteropNs_2')
  })

  it('leaves namespace imports and subpath imports untouched', () => {
    const src = "import * as rrd from 'react-router-dom'\nimport { StaticRouter } from 'react-router-dom/server.js'\nimport { useState } from 'react'\n"
    expect(rewriteRrdNamedImports(src)).toBe(src)
  })

  it('rewrites the default+named form too (audit E1: the old regex skipped it)', () => {
    const out = rewriteRrdNamedImports("import rrd, { useLocation } from 'react-router-dom'\n")
    expect(out).toContain("import * as rrdInteropNs_1 from 'react-router-dom'")
    expect(out).toContain('const rrd = rrdInteropNs_1.default ?? rrdInteropNs_1;')
    expect(out).toContain('const { useLocation } = rrdInteropNs_1.default ?? rrdInteropNs_1')
    expect(out).not.toMatch(/import\s+rrd\s*,/)
  })
})

// -- llms.txt (#49) ---------------------------------------------------------------

describe('generateLlms', () => {
  const ROUTES = [
    { path: '/', meta: { title: 'Home', description: 'Landing' } },
    { path: '/about', meta: { title: 'About | Site' } },
  ]

  it('writes the llmstxt.org shape with absolute URLs', () => {
    const dir = tmpdir('llms')
    generateLlms(ROUTES, { siteUrl: SITE, siteName: 'Site', tagline: 'bake SEO' }, dir)
    const text = fs.readFileSync(path.join(dir, 'llms.txt'), 'utf8')
    expect(text).toContain('# Site')
    expect(text).toContain('> bake SEO')
    expect(text).toContain('- [Home](' + SITE + '/): Landing')
    expect(text).toContain('- [About | Site](' + SITE + '/about)')
  })

  it('is generated-only: an existing llms.txt is never touched', () => {
    const dir = tmpdir('llms2')
    fs.writeFileSync(path.join(dir, 'llms.txt'), 'hand-rolled\n', 'utf8')
    expect(generateLlms(ROUTES, { siteUrl: SITE }, dir)).toBe(null)
    expect(fs.readFileSync(path.join(dir, 'llms.txt'), 'utf8')).toBe('hand-rolled\n')
  })

  it('is opted out by llms: false', () => {
    const dir = tmpdir('llms3')
    expect(generateLlms(ROUTES, { siteUrl: SITE, llms: false }, dir)).toBe(null)
    expect(fs.existsSync(path.join(dir, 'llms.txt'))).toBe(false)
  })
})

// -- QC sweep: cache correctness over the config-gated extras ---------------------

describe('cacheSignature covers the head extras (QC sweep)', () => {
  const route = { path: '/a', meta: { title: 'T' } }

  it('flipping verification/feed/searchUrl/hreflang on between builds invalidates the cache', () => {
    const baseSig = cacheSignature(route, SITE, '<html></html>', { feed: null, alternates: null, verification: null, searchUrl: null })
    const onSig = cacheSignature(route, SITE, '<html></html>', { feed: null, alternates: null, verification: { 'google-site-verification': 'x' }, searchUrl: null })
    expect(onSig).not.toBe(baseSig)
    // A stale cache entry (pre-extras sig) must miss and re-render.
    expect(cacheEntryValid({ sig: baseSig, html: '<html></html>' }, route, SITE, '<html></html>', onExtrasOn)).toBe(false)
  })

  it('stays stable when the extras input is unchanged (no spurious re-renders)', () => {
    const e1 = cacheSignature(route, SITE, '<html></html>', { feed: null, alternates: null, verification: null, searchUrl: null })
    const e2 = cacheSignature(route, SITE, '<html></html>', { feed: null, alternates: null, verification: null, searchUrl: null })
    expect(e1).toBe(e2)
    // And an entry signed with the same shape validates.
    expect(cacheEntryValid({ sig: e1, html: 'x' }, route, SITE, '<html></html>', { feed: null, alternates: null, verification: null, searchUrl: null })).toBe(true)
  })
})

const onExtrasOn = { feed: null, alternates: null, verification: { 'google-site-verification': 'x' }, searchUrl: null }

describe('cacheSignature covers ogImageGeneration (walk 2026-10)', () => {
  const route = { path: '/a', meta: { title: 'T' } }
  const gen = { templatePath: '/p/og.svg', width: 1200, height: 630, fontBytes: null }
  const genResized = { ...gen, width: 800 }

  it('enabling per-route OG generation invalidates the cached HTML', () => {
    // The generated PNG rewrites each route's og:image/twitter:image, which
    // is a rendered input -- but it was absent from the signature, so a build
    // that enabled generation rode a valid-cache hit and shipped the OLD head
    // (generated image written, nothing referencing it). Same class the QC
    // sweep fixed for feed/alternates/verification/searchUrl.
    const off = buildHeadExtras({}, null)
    const on  = buildHeadExtras({}, gen)
    const offSig = cacheSignature(route, SITE, '<html></html>', off)
    const onSig  = cacheSignature(route, SITE, '<html></html>', on)
    expect(onSig).not.toBe(offSig)
    expect(cacheEntryValid({ sig: offSig, html: '<html></html>' }, route, SITE, '<html></html>', on)).toBe(false)
  })

  it('retargeting the template or resizing invalidates; identical stays stable', () => {
    const a = cacheSignature(route, SITE, '<html></html>', buildHeadExtras({}, gen))
    const b = cacheSignature(route, SITE, '<html></html>', buildHeadExtras({}, genResized))
    const c = cacheSignature(route, SITE, '<html></html>', buildHeadExtras({}, { ...gen }))
    expect(b).not.toBe(a)
    expect(c).toBe(a)
  })
})

// -- OG image generation (#43) -----------------------------------------------------

describe('ogImageGeneration', () => {
  it('is inert unconfigured and loud-invalid otherwise', () => {
    const dir = tmpdir('og')
    expect(resolveOgImageGeneration({}, dir)).toBe(null)
    expect(resolveOgImageGeneration({ ogImageGeneration: { template: 'nope.svg' } }, dir)).toBe(null)
    expect(resolveOgImageGeneration({ ogImageGeneration: 'svg' }, dir)).toBe(null)
  })

  it('resolves a valid block: template read, dimensions normalized', () => {
    const dir = tmpdir('og2')
    fs.writeFileSync(path.join(dir, 'og.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')
    const gen = resolveOgImageGeneration({ ogImageGeneration: { template: 'og.svg' } }, dir)
    expect(gen.template).toContain('<svg')
    expect(gen.width).toBe(1200)
    expect(gen.height).toBe(630)
  })

  it('skips loudly (null, not a crash) when no optional rasterizer is installed', () => {
    const dir = tmpdir('og3')
    fs.writeFileSync(path.join(dir, 'og.svg'), '<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf8')
    const gen = resolveOgImageGeneration({ ogImageGeneration: { template: 'og.svg' } }, dir)
    expect(renderRouteOgImage(gen, { path: '/a', meta: { title: 'T' } }, SITE, dir)).toBe(null)
    expect(fs.existsSync(path.join(dir, 'og'))).toBe(false)
  })
})

// -- per-route indexing controls (#134, #138, #140) ------------------------------

describe('injectMeta per-route indexing + schema controls', () => {
  const SHELL = '<html><head><title>s</title>'
    + '<meta property="og:type" content="website" />'
    + '<meta property="og:url" content="z" />'
    + '<meta property="og:title" content="z" />'
    + '<meta property="og:description" content="z" />'
    + '<meta name="twitter:title" content="z" />'
    + '<meta name="twitter:description" content="z" />'
    + '<meta name="robots" content="index, follow" />'
    + '</head><div id="root"></div></html>'

  it('writes a noindex robots meta and drops the shell\'s own (#134)', () => {
    const out = injectMeta(SHELL, { noindex: true }, '/ops', SITE, '', null)
    expect(out).toContain('<meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex" />')
    // The shell's index,follow must not survive next to it.
    expect(out).not.toContain('index, follow')
    // Exactly one robots tag: two would be undefined behaviour.
    expect((out.match(/<meta\s+name="robots"/g) || []).length).toBe(1)
  })

  it('leaves the author\'s robots meta alone when the route is indexable (#134)', () => {
    const out = injectMeta(SHELL, { title: 'T' }, '/about', SITE, '', null)
    expect(out).toContain('index, follow')
    expect(out).not.toContain('noindex')
  })

  it('overrides og:type per route (#138)', () => {
    const out = injectMeta(SHELL, { ogType: 'article' }, '/blog/post', SITE, '', null)
    expect(out).toContain('<meta property="og:type" content="article" />')
    expect(out).not.toContain('content="website"')
  })

  it('keeps website when no ogType is set, and ignores a non-string (#138)', () => {
    expect(injectMeta(SHELL, { title: 'T' }, '/', SITE, '', null)).toContain('content="website"')
    expect(injectMeta(SHELL, { ogType: 42 }, '/', SITE, '', null)).toContain('content="website"')
  })

  it('escapes an ogType value rather than letting it break markup (#138)', () => {
    const out = injectMeta(SHELL, { ogType: '"><script>alert(1)</script>' }, '/x', SITE, '', null)
    expect(out).not.toContain('<script>alert(1)</script>')
  })

  it('emits a FAQPage node from meta.faqs (#140)', () => {
    const out = injectMeta(SHELL, {
      faqs: [{ q: 'Is it fast?', a: 'Yes.' }, { q: 'Free?', a: 'Also yes.' }],
    }, '/faq', SITE, '', null)
    expect(out).toContain('"@type": "FAQPage"')
    expect(out).toContain('"@type": "Question"')
    expect(out).toContain('"name": "Is it fast?"')
    expect(out).toContain('"@type": "Answer"')
    expect(out).toContain('"text": "Yes."')
    expect((out.match(/"@type": "Question"/g) || []).length).toBe(2)
  })

  it('drops half-written faq entries instead of shipping invalid schema (#140)', () => {
    const out = injectMeta(SHELL, {
      faqs: [{ q: 'Good', a: 'Fine' }, { q: 'No answer' }, { a: 'No question' }, null, 'junk'],
    }, '/faq', SITE, '', null)
    expect((out.match(/"@type": "Question"/g) || []).length).toBe(1)
    expect(out).toContain('"name": "Good"')
  })

  it('ships no FAQPage for an empty or absent faqs list (#140)', () => {
    expect(injectMeta(SHELL, { faqs: [] }, '/x', SITE, '', null)).not.toContain('FAQPage')
    expect(injectMeta(SHELL, { title: 'T' }, '/x', SITE, '', null)).not.toContain('FAQPage')
  })

  it('escapes < in FAQ text so a script tag cannot ride the JSON-LD (#140)', () => {
    const out = injectMeta(SHELL, { faqs: [{ q: 'q', a: '</script><script>alert(1)</script>' }] }, '/x', SITE, '', null)
    expect(out).not.toContain('<script>alert(1)</script>')
  })
})

describe('noindex excludes a route from search-facing artifacts (#134)', () => {
  const ROUTES = [
    { path: '/', meta: { title: 'Home' } },
    { path: '/ops', noindex: true, meta: { title: 'Ops' } },
    { path: '/draft', meta: { title: 'Draft', noindex: true } },
    { path: '/about', meta: { title: 'About' } },
  ]

  it('filters both spellings of the flag', () => {
    expect(indexableRoutes(ROUTES).map(r => r.path)).toEqual(['/', '/about'])
  })

  it('keeps noindexed routes out of sitemap.xml', () => {
    const xml = generateSitemap(ROUTES, SITE)
    expect(xml).toContain('<loc>' + SITE + '/about</loc>')
    expect(xml).not.toContain('/ops')
    expect(xml).not.toContain('/draft')
  })

  it('keeps noindexed routes out of llms.txt', () => {
    const dir = tmpdir('llms-noindex')
    generateLlms(ROUTES, { siteUrl: SITE, siteName: 'S' }, dir)
    const text = fs.readFileSync(path.join(dir, 'llms.txt'), 'utf8')
    expect(text).toContain('/about')
    expect(text).not.toContain('/ops')
    expect(text).not.toContain('/draft')
  })
})
