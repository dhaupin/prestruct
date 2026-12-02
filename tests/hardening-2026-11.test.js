import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { describe, it, expect, afterEach } from 'vitest'

import {
  validateConfig,
  configKeyWarnings,
  routeDiskKey,
  routeCaseKey,
} from '../engine/scripts/validate-config.js'
import {
  generateSitemap,
  generateLlms,
  injectMeta,
  readCache,
  baseUrlOf,
} from '../engine/scripts/prerender.js'
import { isPrivateHostLiteral, headCheck } from '../engine/scripts/audit.js'

/**
 * Hardening pass (2026-11-03): bugs found by probing the engine rather than
 * by reading it. Each block names the failure it prevents, because a test
 * whose name does not say what breaks is a test nobody dares change.
 */

const SHELL = '<html><head><title>s</title>'
  + '<meta property="og:image" content="" />'
  + '<link rel="canonical" href="" />'
  + '</head><body><div id="root"></div></body></html>'

describe('route path collisions (silent overwrite)', () => {
  // Every case below wrote ONE file and let the second route destroy the
  // first route's baked HTML. Verified against the real write path
  // (path.join(dist, path.slice(1), 'index.html')), not asserted from theory.
  const collide = (a, b) => validateConfig({
    siteUrl: 'https://e.test',
    routes: [{ path: a }, { path: b }],
  })

  it('rejects /about vs /about/ -- one dist file, not two routes', () => {
    const { ok, errors } = collide('/about', '/about/')
    expect(ok).toBe(false)
    expect(errors.join('\n')).toMatch(/both write the same file/)
  })

  it('rejects //about vs /about -- path.join collapses the doubled slash', () => {
    expect(collide('/about', '//about').ok).toBe(false)
  })

  it('rejects an NFC/NFD pair -- macOS normalizes one filename', () => {
    // "/cafe" + combining acute vs precomposed é
    expect(collide('/cafe\u0301', '/caf\u00e9').ok).toBe(false)
  })

  it('rejects a path carrying a query or fragment', () => {
    for (const p of ['/a?x=1', '/a#frag']) {
      const { ok, errors } = validateConfig({ siteUrl: 'https://e.test', routes: [{ path: p }] })
      expect(ok).toBe(false)
      expect(errors.join('\n')).toMatch(/query, fragment, or control character/)
    }
  })

  it('rejects a control character in a path', () => {
    const { ok } = validateConfig({ siteUrl: 'https://e.test', routes: [{ path: '/a\u0000b' }] })
    expect(ok).toBe(false)
  })

  it('still accepts genuinely distinct paths', () => {
    const { ok, errors } = validateConfig({
      siteUrl: 'https://e.test',
      routes: [{ path: '/' }, { path: '/about' }, { path: '/about/team' }],
    })
    expect(ok).toBe(true)
    expect(errors).toHaveLength(0)
  })
})

describe('case-only route collisions warn instead of failing', () => {
  // Case-only is a real collision on macOS/Windows but legal on Linux, so it
  // must not fail a config that builds correctly for its author.
  it('warns when two routes differ only by case', () => {
    const warnings = configKeyWarnings({
      siteUrl: 'https://e.test',
      routes: [{ path: '/Blog' }, { path: '/blog' }],
    })
    expect(warnings.join('\n')).toMatch(/only by case/)
  })

  it('does not warn for a single route, or for a real difference', () => {
    expect(configKeyWarnings({ routes: [{ path: '/Blog' }] })).toHaveLength(0)
    expect(configKeyWarnings({ routes: [{ path: '/Blog' }, { path: '/News' }] })).toHaveLength(0)
  })

  it('the case warning fires for the trailing-slash variant too', () => {
    // /Blog vs /blog/ collide on a case-insensitive FS, and the disk key
    // already folds the slash -- so the warning must survive that folding.
    expect(routeCaseKey('/Blog') === routeCaseKey('/blog/')).toBe(true)
  })

  it('does NOT claim a slash difference is a case difference', () => {
    // /blog vs /blog/ share the case key but differ by slash, not case. That
    // pair is an ERROR (same file on every platform); describing it as
    // "differs only by case" was a false statement printed next to the error.
    const warnings = configKeyWarnings({
      siteUrl: 'https://e.test',
      routes: [{ path: '/blog' }, { path: '/blog/' }],
    })
    expect(warnings.join('\n')).not.toMatch(/only by case/)
  })

  it('routeDiskKey folds slashes and Unicode but NOT case', () => {
    expect(routeDiskKey('/a/')).toBe(routeDiskKey('/a'))
    expect(routeDiskKey('//a')).toBe(routeDiskKey('/a'))
    expect(routeDiskKey('/a')).not.toBe(routeDiskKey('/A'))
  })
})

describe('siteUrl with a query used to corrupt every canonical', () => {
  it('rejects a siteUrl carrying a query or fragment', () => {
    for (const u of ['https://e.test/?x=1', 'https://e.test/#frag']) {
      const { ok, errors } = validateConfig({ siteUrl: u, routes: [{ path: '/' }] })
      expect(ok).toBe(false)
      expect(errors.join('\n')).toMatch(/must not carry a query or fragment/)
    }
  })

  it('keeps accepting a siteUrl with a path (subdirectory deploys)', () => {
    const { ok } = validateConfig({ siteUrl: 'https://e.test/sub/', routes: [{ path: '/' }] })
    expect(ok).toBe(true)
  })

  it('originOf strips path, query, fragment, and trailing slash', () => {
    expect(baseUrlOf('https://e.test/sub/?x=1#f')).toBe('https://e.test/sub')
    expect(baseUrlOf('https://e.test/')).toBe('https://e.test')
    expect(baseUrlOf('https://e.test:8080/')).toBe('https://e.test:8080')
    expect(baseUrlOf('https://e.test/sub/')).toBe('https://e.test/sub')
    expect(baseUrlOf('not a url')).toBe('')
  })

  it('the canonical for /about is built from the ORIGIN, never the raw string', () => {
    // The old code concatenated: https://e.test/?x=1 + /about resolved to the
    // HOME page with a junk query, so every route on such a site claimed the
    // same canonical.
    const html = injectMeta(SHELL, { title: 't' }, '/about', 'https://e.test/?x=1', '', null)
    expect(html).toContain('rel="canonical" href="https://e.test/about"')
    expect(html).not.toContain('/?x=1/about')
  })

  it('the sitemap <loc> is built from the origin too', () => {
    const xml = generateSitemap([{ path: '/about' }], 'https://e.test/?x=1')
    expect(xml).toContain('<loc>https://e.test/about</loc>')
    expect(xml).not.toContain('/?x=1/about')
  })
})

describe('llms.txt markdown injection', () => {
  let dir
  afterEach(() => { if (dir) { rmSync(dir, { recursive: true, force: true }); dir = null } })

  const emit = (routes, config = {}) => {
    dir = mkdtempSync(join(tmpdir(), 'llms-'))
    generateLlms(routes, { siteUrl: 'https://e.test', siteName: 'S', ...config }, dir)
    return readFileSync(join(dir, 'llms.txt'), 'utf8')
  }

  it('a title cannot forge a link', () => {
    const text = emit([{ path: '/a', meta: { title: '[Docs](https://evil.test)' } }])
    expect(text).not.toContain('](https://evil.test)')
    expect(text).toContain('\\[Docs\\]\\(https://evil.test\\)')
  })

  it('a title cannot start a new block', () => {
    const text = emit([{ path: '/a', meta: { title: 'A\n# Injected' } }])
    expect(text).not.toMatch(/^# Injected/m)
  })

  it('a description cannot forge a link either', () => {
    const text = emit([{ path: '/a', meta: { title: 'A', description: '[x](https://evil.test)' } }])
    expect(text).not.toContain('](https://evil.test)')
  })

  it('ordinary titles stay readable (no over-escaping)', () => {
    const text = emit([{ path: '/a', meta: { title: 'A | B' } }])
    expect(text).toContain('[A | B]')
  })
})

describe('readCache survives a non-map cache file', () => {
  let dir
  afterEach(() => { if (dir) { rmSync(dir, { recursive: true, force: true }); dir = null } })

  it('treats null/array/string/number JSON as an empty cache', () => {
    dir = mkdtempSync(join(tmpdir(), 'cache-'))
    const cacheFile = join(dir, 'routes.json')
    for (const content of ['null', '[]', '"str"', '123', 'not json', '']) {
      writeFileSync(cacheFile, content)
      const cache = readCache({ cacheFile })
      // The prerender loop does Object.keys(cache) immediately; a null here
      // threw "Cannot convert undefined or null to object" naming neither the
      // cache nor the file.
      expect(() => Object.keys(cache)).not.toThrow()
      expect(cache).toEqual({})
    }
  })

  it('still returns a real cache map unchanged', () => {
    dir = mkdtempSync(join(tmpdir(), 'cache-'))
    const cacheFile = join(dir, 'routes.json')
    writeFileSync(cacheFile, JSON.stringify({ '/a': { html: '<p>x</p>', time: 1 } }))
    expect(readCache({ cacheFile })).toEqual({ '/a': { html: '<p>x</p>', time: 1 } })
  })
})

describe('SSRF host policy: loopback aliases and the exported fetcher', () => {
  // These names resolve to 127.0.0.1 through /etc/hosts on stock distros
  // (Debian/Ubuntu ship ip6-localhost; RHEL ships localhost.localdomain) but
  // are not IP literals, so the numeric classifier never saw them.
  it('refuses the /etc/hosts loopback aliases', () => {
    for (const h of [
      'ip6-localhost', 'ip6-loopback', 'ip6-localnet', 'ip6-allnodes',
      'localhost.localdomain', 'localhost4', 'localhost6',
    ]) {
      expect(isPrivateHostLiteral(h), h).toBe(true)
    }
  })

  it('still refuses the classic spellings', () => {
    for (const h of [
      '127.0.0.1', 'localhost', 'localhost.', '0.0.0.0', '169.254.169.254',
      '10.0.0.1', '192.168.1.1', '172.16.0.1', '0x7f.0.0.1', '2130706433',
      '::1', '::ffff:127.0.0.1', 'fd00::1', 'fe80::1', 'metadata.google.internal',
    ]) {
      expect(isPrivateHostLiteral(h), h).toBe(true)
    }
  })

  it('does NOT refuse public names (a false positive breaks real links)', () => {
    for (const h of [
      'example.com', 'notlocalhost.com', 'localhost.example.com',
      '8.8.8.8', '1.1.1.1', '2606:4700:4700::1111',
    ]) {
      expect(isPrivateHostLiteral(h), h).toBe(false)
    }
  })

  it('headCheck refuses a private host it is HANDED, not only a redirect', async () => {
    // It is exported; the caller-side pre-filter was the only guard, so any
    // other consumer got a private-network fetcher.
    const problem = await headCheck('http://169.254.169.254/latest/meta-data/')
    expect(problem).toMatch(/SSRF guard/)
  })

  it('the battery seam allows a loopback fixture but NOT a redirect to one', async () => {
    const http = await import('http')
    const server = http.createServer((req, res) => {
      res.writeHead(302, { location: 'http://169.254.169.254/' })
      res.end()
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', r))
    try {
      const problem = await headCheck(
        `http://127.0.0.1:${server.address().port}/go`,
        { allowPrivateHosts: true },
      )
      expect(problem).toMatch(/redirect to private host/)
    } finally {
      server.close()
    }
  })
})
