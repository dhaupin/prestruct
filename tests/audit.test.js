import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect, afterEach } from 'vitest'
import { auditOutput, auditInternalLinks, auditExternalLinks, headCheck } from '../engine/scripts/audit.js'
import { generateSitemap, assertXmlSafe } from '../engine/scripts/prerender.js'
import http from 'node:http'

/**
 * audit.js tests
 * Fixture-dist tests for the `prestruct audit` FAIL/WARN contract. The unit
 * battery pins the grade classes; the example build runs the audit live
 * against real prerendered output on every build.
 */

let tmpDirs = []
const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'prestruct-audit-'))
  tmpDirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true })
  tmpDirs = []
})

/** Full engine-shaped head (what inject-brand + prerender produce). */
const CLEAN_HEAD = `<!DOCTYPE html>
<html lang="en">
<head>
  <title>Home | Site Co</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="description" content="A description that comfortably clears the seventy-character band for search previews." />
  <meta name="author" content="Site" />
  <link rel="canonical" href="https://e2e.test" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="https://e2e.test" />
  <meta property="og:title" content="Home | Site Co" />
  <meta property="og:description" content="A description that comfortably clears the seventy-character band for search previews." />
  <meta property="og:image" content="https://e2e.test/og.png" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="Brand mark" />
  <meta name="twitter:image" content="https://e2e.test/og.png" />
  <meta property="og:locale" content="en_US" />
  <meta property="og:site_name" content="Site Co" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="Home | Site Co" />
  <meta name="twitter:description" content="A description that comfortably clears the seventy-character band for search previews." />
</head>
<body><h1>Welcome home</h1><div id="root"></div></body>
</html>`

function writeArtifacts(root, { sitemap = true, robots = true } = {}) {
  mkdirSync(join(root, 'dist'), { recursive: true })
  if (sitemap) {
    writeFileSync(join(root, 'dist', 'sitemap.xml'),
      '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
      '<url><loc>https://e2e.test</loc><lastmod>2026-10-26</lastmod></url></urlset>', 'utf8')
  }
  if (robots) {
    writeFileSync(join(root, 'dist', 'robots.txt'),
      'User-agent: *\nAllow: /\n\nSitemap: https://e2e.test/sitemap.xml\n', 'utf8')
  }
}

function writeFixture(root, files) {
  for (const [rel, html] of Object.entries(files)) {
    const target = join(root, 'dist', rel)
    mkdirSync(join(target, '..'), { recursive: true })
    writeFileSync(target, html, 'utf8')
  }
}

function audit(root, config, opts = {}) {
  return auditOutput({ outputDir: join(root, 'dist'), config: config ?? { siteUrl: 'https://e2e.test' }, capture: true, ...opts })
}

describe('auditOutput: the clean grade', () => {
  it('clean tree: 0 failures, page count, sitemap locs counted', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    const r = audit(root)
    expect(r.fails).toEqual([])
    expect(r.pages).toBe(1)
    expect(r.sitemapLocs).toBe(1)
  })

  it('404 pages grade ONLY the noindex contract', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      '404.html': '<html><head><meta name="robots" content="noindex, nofollow, noarchive, nosnippet, noimageindex"></head><body>404</body></html>',
    })
    const r = audit(root)
    expect(r.fails).toEqual([])
  })

  it('404 without noindex is a FAIL', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      '404.html': '<html><head></head><body>404</body></html>',
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('noindex'))).toBe(true)
  })

  it('a file parked at the outputDir path lands a named missing shape, not an uncaught crash', () => {
    const root = makeRoot()
    writeFileSync(join(root, 'dist'), 'i am a file', 'utf8')
    const r = audit(root)
    expect(r.fails).toEqual([{ page: 'outputDir', msg: 'missing' }])
  })
})

describe('auditOutput: FAIL classes', () => {
  it('missing meta description', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace(/<meta name="description"[^>]*>\n/, '') })
    const r = audit(root)
    expect(r.fails.some(f => f.msg === 'missing meta description')).toBe(true)
  })

  it('relative canonical link', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('href="https://e2e.test"', 'href="/"') })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('canonical not absolute'))).toBe(true)
  })

  it('tolerates reflowed head tags (extra whitespace / attr before the key)', () => {
    // Regression: grabMeta used `<meta[^>]property=` -- exactly ONE char
    // before the key -- so a hand-formatted shell (`<meta  property=`, or an
    // attribute ahead of the key) graded as a MISSING tag, a false FAIL that
    // failed a valid build. The extractor must be attribute-order tolerant.
    const root = makeRoot()
    writeArtifacts(root)
    const reflowed = CLEAN_HEAD
      .replace('<meta property="og:title" content="Home | Site Co" />',
        '<meta  property = "og:title" content="Home | Site Co" />')
      .replace('<meta name="twitter:title" content="Home | Site Co" />',
        '<meta data-x="1" name="twitter:title" content="Home | Site Co" />')
      .replace('<meta name="description" content="A description that comfortably clears the seventy-character band for search previews." />',
        '<meta  name="description" content="A description that comfortably clears the seventy-character band for search previews." />')
    writeFixture(root, { 'index.html': reflowed })
    const r = audit(root)
    expect(r.fails.filter(f => /og:title|twitter:title|meta description/.test(f.msg))).toEqual([])
  })

  it('duplicate <title> (the rebuild-idempotency guard)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('</head>', '<title>Home | Site Co</title>\n</head>'),
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('multiple <title>'))).toBe(true)
  })

  it('SVG og:image stays FAIL-grade (the social-raster trap)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('/og.png', '/og.svg') })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('og:image is SVG'))).toBe(true)
  })

  it('missing sitemap is a FAIL; empty sitemap is a FAIL', () => {
    const root = makeRoot()
    writeArtifacts(root, { sitemap: false })
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    expect(audit(root).fails.some(f => f.page === 'sitemap.xml' && f.msg.includes('missing'))).toBe(true)

    const root2 = makeRoot()
    writeArtifacts(root2)
    writeFileSync(join(root2, 'dist', 'sitemap.xml'), '<?xml version="1.0"?><urlset></urlset>', 'utf8')
    expect(audit(root2).fails.some(f => f.msg === 'no <loc> entries')).toBe(true)
  })

  it('a sitemap <loc> with no baked page behind it is a FAIL (the invited 404)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    // Root resolves; the ghost does not.
    writeFileSync(join(root, 'dist', 'sitemap.xml'),
      '<?xml version="1.0"?><urlset>' +
      '<url><loc>https://e2e.test</loc><lastmod>2026-10-26</lastmod></url>' +
      '<url><loc>https://e2e.test/does-not-exist/</loc><lastmod>2026-10-26</lastmod></url>' +
      '</urlset>', 'utf8')
    const r = audit(root)
    expect(r.fails.some(f => f.page === 'sitemap.xml' && f.msg.includes('/does-not-exist/'))).toBe(true)
    // The resolved root stays clean - the check is not blanket-failing locs.
    expect(r.fails.some(f => f.msg.includes('https://e2e.test but'))).toBe(false)
  })

  it('a pretty-URL <loc> resolves through the directory index (no false 404)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      'guides/start/index.html': CLEAN_HEAD.replace('<title>Home | Site Co</title>', '<title>Getting started | Site Co</title>')
        .replace('href="https://e2e.test"', 'href="https://e2e.test/guides/start/"'),
    })
    writeFileSync(join(root, 'dist', 'sitemap.xml'),
      '<?xml version="1.0"?><urlset>' +
      '<url><loc>https://e2e.test</loc><lastmod>2026-10-26</lastmod></url>' +
      '<url><loc>https://e2e.test/guides/start/</loc><lastmod>2026-10-26</lastmod></url>' +
      '</urlset>', 'utf8')
    const r = audit(root)
    expect(r.fails.filter(f => f.page === 'sitemap.xml')).toEqual([])
  })

  it('the same <title> on two different pages is a FAIL naming both', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      'about.html': CLEAN_HEAD.replace('href="https://e2e.test"', 'href="https://e2e.test/about.html"')
        .replace('content="https://e2e.test"', 'content="https://e2e.test/about.html"'),
    })
    const r = audit(root)
    const hit = r.fails.find(f => f.msg.includes('the same <title>'))
    expect(hit).toBeTruthy()
    expect(hit.page).toContain('index.html')
    expect(hit.page).toContain('about.html')
  })

  it('the same meta description on two different pages is a WARN naming both (no suppression penalty)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      'about.html': CLEAN_HEAD.replace('<title>Home | Site Co</title>', '<title>About us | Site Co</title>')
        .replace('href="https://e2e.test"', 'href="https://e2e.test/about.html"')
        .replace('content="https://e2e.test"', 'content="https://e2e.test/about.html"'),
    })
    const r = audit(root)
    const hit = r.warns.find(w => w.msg.includes('the same meta description'))
    expect(hit).toBeTruthy()
    expect(hit.page).toContain('about.html')
    // It must NOT be a failure: Google rewrites snippets, it does not suppress.
    expect(r.fails.some(f => f.msg.includes('the same meta description'))).toBe(false)
  })

  it('two pages claiming one canonical is a FAIL (they cannot both be indexed)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      // A distinct title/description so ONLY the canonical collides.
      'about.html': CLEAN_HEAD.replace('<title>Home | Site Co</title>', '<title>About us | Site Co</title>')
        .replace('content="A description that comfortably clears the seventy-character band for search previews."',
                 'content="A different description that also clears the seventy-character band for search previews."'),
    })
    const r = audit(root)
    const hit = r.fails.find(f => f.msg.includes('the same canonical'))
    expect(hit).toBeTruthy()
    expect(hit.page).toContain('about.html')
  })

  it('a canonical naming a page that was never baked is a FAIL (unique, so dedupe cannot see it)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      // A canonical that collides with NOTHING: it is unique, absolute and
      // well-formed, so every prior check passes. Only resolving it against
      // the baked tree catches that the page it names does not exist.
      'about.html': CLEAN_HEAD
        .replace('<title>Home | Site Co</title>', '<title>About us | Site Co</title>')
        .replace('content="A description that comfortably clears the seventy-character band for search previews."',
                 'content="A different description that also clears the seventy-character band for search previews."')
        .replace('<link rel="canonical" href="https://e2e.test" />',
                 '<link rel="canonical" href="https://e2e.test/renamed-away" />'),
    })
    const r = audit(root)
    const hit = r.fails.find(f => f.msg.includes('names no page this build baked'))
    expect(hit).toBeTruthy()
    expect(hit.page).toContain('about.html')
    expect(r.fails.some(f => f.msg.includes('the same canonical'))).toBe(false)
  })

  it('a canonical naming a page that WAS baked stays clean (the check is not a blanket refusal)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      'about.html': CLEAN_HEAD
        .replace('<title>Home | Site Co</title>', '<title>About us | Site Co</title>')
        .replace('content="A description that comfortably clears the seventy-character band for search previews."',
                 'content="A different description that also clears the seventy-character band for search previews."')
        .replace('<link rel="canonical" href="https://e2e.test" />',
                 '<link rel="canonical" href="https://e2e.test/about.html" />'),
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('names no page this build baked'))).toBe(false)
  })

  it('missing <html lang> is a FAIL (screen readers pick a voice from it)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('<html lang="en">', '<html>') })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('missing <html lang>'))).toBe(true)
  })

  it('a malformed lang tag is a WARN, not a FAIL (present but not well-formed)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('<html lang="en">', '<html lang="english!!!">') })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('not a well-formed language tag'))).toBe(true)
    expect(r.fails.some(f => f.msg.includes('lang'))).toBe(false)
  })

  it('missing viewport meta is a FAIL (mobile lays out at desktop width)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n', ''),
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('missing viewport meta'))).toBe(true)
  })

  it('a viewport that blocks pinch-zoom is a WARN (an accessibility regression)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('width=device-width, initial-scale=1.0',
                                       'width=device-width, initial-scale=1.0, user-scalable=no'),
    })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('viewport blocks pinch-zoom'))).toBe(true)
  })

  it('an hreflang alternate pointing at an unbaked page is a FAIL', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('</head>',
        '  <link rel="alternate" hreflang="fr" href="https://e2e.test/fr/" />\n  <link rel="alternate" hreflang="x-default" href="https://e2e.test" />\n</head>'),
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('hreflang fr points at') && f.msg.includes('never baked'))).toBe(true)
  })

  it('an hreflang set with no x-default is a WARN (no fallback for unmatched locales)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('</head>',
        '  <link rel="alternate" hreflang="fr" href="https://e2e.test" />\n</head>'),
    })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('no x-default fallback'))).toBe(true)
  })

  it('a well-formed hreflang set resolving to baked pages stays clean', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('</head>',
        '  <link rel="alternate" hreflang="en" href="https://e2e.test" />\n  <link rel="alternate" hreflang="x-default" href="https://e2e.test" />\n</head>'),
    })
    const r = audit(root)
    expect(r.fails.some(f => f.msg.includes('hreflang'))).toBe(false)
    expect(r.warns.some(w => w.msg.includes('hreflang'))).toBe(false)
  })

  it('og:url disagreeing with the canonical is a WARN (split signals, not a broken page)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('<meta property="og:url" content="https://e2e.test" />',
                                       '<meta property="og:url" content="https://e2e.test/elsewhere" />'),
    })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('og:url') && w.msg.includes('does not match the canonical'))).toBe(true)
  })

  it('a sitemap that advertises a noindex page is a WARN (the contradiction)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD,
      'hidden/index.html': CLEAN_HEAD.replace('<title>Home | Site Co</title>', '<title>Hidden page | Site Co</title>')
        .replace('content="A description that comfortably clears the seventy-character band for search previews."',
                 'content="A hidden page description that also clears the seventy-character band for previews here."')
        .replace('href="https://e2e.test"', 'href="https://e2e.test/hidden/"')
        .replace('content="https://e2e.test"', 'content="https://e2e.test/hidden/"')
        .replace('</head>', '<meta name="robots" content="noindex" />\n</head>'),
    })
    writeFileSync(join(root, 'dist', 'sitemap.xml'),
      '<?xml version="1.0"?><urlset>' +
      '<url><loc>https://e2e.test</loc><lastmod>2026-10-26</lastmod></url>' +
      '<url><loc>https://e2e.test/hidden/</loc><lastmod>2026-10-26</lastmod></url>' +
      '</urlset>', 'utf8')
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('/hidden/') && w.msg.includes('noindex'))).toBe(true)
  })

  it('robots graded only when config.robots is set (the author-owned copy is never engine-touched)', () => {
    const root = makeRoot()
    writeArtifacts(root, { robots: false })
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    // No config.robots: nothing to grade.
    expect(audit(root, { siteUrl: 'https://e2e.test' }).fails.some(f => f.page === 'robots.txt')).toBe(false)
    // config.robots set: the missing file is the engine's failure.
    expect(audit(root, { siteUrl: 'https://e2e.test', robots: true }).fails.some(f => f.page === 'robots.txt' && f.msg.includes('missing'))).toBe(true)

    // And a pointerless robots.txt (author-supplied, engine-configured) fails
    // the pointer contract, not the file-existence one.
    const root2 = makeRoot()
    writeArtifacts(root2)
    writeFileSync(join(root2, 'dist', 'robots.txt'), 'User-agent: *\nAllow: /\n', 'utf8')
    expect(audit(root2, { siteUrl: 'https://e2e.test', robots: true }).fails.some(f => f.msg === 'no Sitemap: pointer')).toBe(true)
  })
})

describe('auditOutput: WARN classes (report-grade, never fail)', () => {
  it('long titles warn through the band instead of failing', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('<title>Home | Site Co</title>', '<title>A very long headline that goes well past the sixty-five character search preview band</title>') })
    const r = audit(root)
    expect(r.fails).toEqual([])
    expect(r.warns.some(w => w.msg.includes('title') && w.msg.includes('> 65'))).toBe(true)
  })

  it('og:image without companions warns via the object-form hint', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace(/<meta property="og:image:width"[^>]*>\n/, '') })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('og:image:width/height/alt absent'))).toBe(true)
  })

  it('og:image disk-missing is a WARN (same-host CDN setups stay valid)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('does not exist on disk'))).toBe(true)
  })

  it('og:image WITH a real raster on disk stays clean of the disk warning', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFileSync(join(root, 'dist', 'og.png'), 'pngbytes', 'utf8')
    writeFixture(root, { 'index.html': CLEAN_HEAD })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('og:image points at'))).toBe(false)
  })

  it('an og:image URL with ../ segments is not treated as a site-local file', () => {
    // A crafted og:image value (`/../outside-nonexistent`) used to resolve
    // OUTSIDE the output tree, so urlToDisk pointed the exists-on-disk probe
    // at an arbitrary host path. Confined to the output root, it is simply
    // not site-local: no disk probe, no (false) "does not exist on disk" row.
    const root = makeRoot()
    writeArtifacts(root)
    const escaped = CLEAN_HEAD.replace(
      'content="https://e2e.test/og.png"',
      'content="/../outside-nonexistent-zzz.png"')
    writeFixture(root, { 'index.html': escaped })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('does not exist on disk'))).toBe(false)
  })

  it('missing h1 warns', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, { 'index.html': CLEAN_HEAD.replace('<h1>Welcome home</h1>', '') })
    expect(audit(root).warns.some(w => w.msg.includes('non-empty <h1>'))).toBe(true)
  })

  it('LocalBusiness recommended-fields warns; unparseable LD still fails', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': CLEAN_HEAD.replace('</head>', `<script type="application/ld+json">
      { "@context": "https://schema.org", "@type": "LocalBusiness", "name": "X" }
      </script>
      </head>`),
    })
    const r = audit(root)
    expect(r.warns.some(w => w.msg.includes('LocalBusiness missing recommended'))).toBe(true)

    const root2 = makeRoot()
    writeArtifacts(root2)
    writeFixture(root2, {
      'index.html': CLEAN_HEAD.replace('</head>', '<script type="application/ld+json">not json</script>\n</head>'),
    })
    expect(audit(root2).fails.some(f => f.msg.includes('invalid JSON-LD'))).toBe(true)
  })
})

describe('auditInternalLinks', () => {
  it('broken pretty-URL targets report; resolved ones do not', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': '<html><body><a href="/nowhere">gone</a><a href="/about">ok</a></body></html>',
      'about/index.html': '<html><head><title>About | Site Co</title></head><body><h1>About</h1></body></html>',
    })
    const broken = auditInternalLinks({ outputDir: join(root, 'dist') })
    expect(broken).toEqual([{ file: 'index.html', link: '/nowhere' }])
  })

  it('schemes and asset-like targets skip the route check', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': '<html><body><a href="mailto:x@y.z">m</a><a href="/assets/index.js">js</a><a href="https://ext.test/">e</a></body></html>',
    })
    expect(auditInternalLinks({ outputDir: join(root, 'dist') })).toEqual([])
  })

  it('code payloads are stripped: teach-shapes are not routes (freestruct Pass 26.14 lesson)', () => {
    const root = makeRoot()
    writeArtifacts(root)
    writeFixture(root, {
      'index.html': '<html><body><pre><a href="/docs-taught">teach</a></pre><code><a href="/code-shape">shape</a></code><a href="/real">real</a></body></html>',
    })
    const broken = auditInternalLinks({ outputDir: join(root, 'dist') })
    expect(broken).toEqual([{ file: 'index.html', link: '/real' }])
  })
})

describe('auditExternalLinks', () => {
  it('missing dir returns the empty shape', async () => {
    const r = await auditExternalLinks({ outputDir: join(makeRoot(), 'noop') })
    expect(r).toEqual({ warns: [], checked: 0, blocked: 0 })
  })

  it('refuses private/loopback/metadata hosts before any socket (SSRF guard)', async () => {
    const root = makeRoot()
    const out = join(root, 'dist')
    mkdirSync(out, { recursive: true })
    writeFileSync(join(out, 'index.html'),
      '<a href="http://169.254.169.254/latest/meta-data/">m</a>'
      + '<a href="http://[::ffff:127.0.0.1]:8080/">l</a>'
      + '<a href="http://localhost./x">n</a>')
    const r = await auditExternalLinks({ outputDir: out, json: true })
    expect(r.blocked).toBe(3)          // every private host is refused
    expect(r.checked).toBe(0)          // a refused URL is never probed
    expect(r.warns).toHaveLength(3)    // each refusal is a WARN finding
    expect(r.warns.every((w) => /SSRF guard/.test(w.msg))).toBe(true)
  })

  it('refuses a redirect to a private host (redirect SSRF guard)', async () => {
    // A public-facing URL that answers 302 Location: http://169.254.169.254/
    // must not be followed there: `redirect: 'follow'` would open the socket
    // to the metadata IP before the guard saw the target. headCheck follows by
    // hand and re-checks every hop.
    const server = http.createServer((req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    try {
      const problem = await headCheck(`http://127.0.0.1:${server.address().port}/go`, { allowPrivateHosts: true })
      expect(problem).toMatch(/redirect to private host/)
    } finally {
      server.close()
    }
  })

  it('resolves a relative redirect Location against the current hop', async () => {
    // The resolved hop host is the loopback server, so the guard refuses it by
    // name - proving the relative Location was resolved, not dropped.
    const server = http.createServer((req, res) => {
      if (req.url === '/go') { res.writeHead(302, { location: '/final' }); res.end(); return }
      res.writeHead(200); res.end('ok')
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    try {
      const problem = await headCheck(`http://127.0.0.1:${server.address().port}/go`, { allowPrivateHosts: true })
      expect(problem).toMatch(/redirect to private host 127\.0\.0\.1/)
    } finally {
      server.close()
    }
  })
})

describe('generateSitemap: honest lastmod + xml safety', () => {
  it('lastmod rides the provided mtime, not the build stamp', () => {
    const mtimes = new Map([['/', new Date('2025-01-15T10:30:00Z')]])
    const xml = generateSitemap([{ path: '/' }], 'https://e2e.test', mtimes)
    expect(xml).toContain('<lastmod>2025-01-15</lastmod>')
  })

  it('unknown routes fall back to a same-day stamp', () => {
    const xml = generateSitemap([{ path: '/' }], 'https://e2e.test')
    const today = new Date().toISOString().split('T')[0]
    expect(xml).toContain('<lastmod>' + today + '</lastmod>')
  })

  it('escapes XML-significant route chars', () => {
    const xml = generateSitemap([{ path: '/a&b' }], 'https://e2e.test')
    expect(xml).toContain('<loc>https://e2e.test/a&amp;b</loc>')
  })
})

it('assertXmlSafe refuses control characters loudly', () => {
  expect(assertXmlSafe('fine', 'x')).toBe('fine')
  expect(() => assertXmlSafe('bad\u0000value', 'sitemap loc')).toThrow(/control character U\+0000/)
})
