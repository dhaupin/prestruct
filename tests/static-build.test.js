import { describe, it, expect } from 'vitest'
import { stripClientRuntime } from '../engine/scripts/prerender.js'
import { validateConfig, configKeyWarnings } from '../engine/scripts/validate-config.js'

/**
 * #166: the static build mode.
 *
 * A static build ships the prerendered HTML with no client runtime. The
 * contract has two halves, and both are tested here: the tags go (and the
 * files they named are reported so the caller can delete them), and the
 * site's own inline script - a theme boot, a beacon - stays.
 */

// The shape vite emits, verbatim: one tag per line, indented two spaces.
const viteHead = (entry = '/assets/index-abc.js') => `<!doctype html>
<html>
  <head>
    <meta charset="UTF-8" />
    <link rel="manifest" href="/site.webmanifest" />
  <script type="module" crossorigin src="${entry}"></script>
  <link rel="modulepreload" crossorigin href="/assets/rolldown-runtime-abc.js">
  <link rel="modulepreload" crossorigin href="/assets/vendor-abc.js">
  <link rel="stylesheet" crossorigin href="/assets/index-abc.css">
    <script>document.documentElement.dataset.theme = 'paper'</script>
  </head>
  <body><div id="root" data-server-rendered="true"><h1>Content</h1></div></body>
</html>
`

describe('stripClientRuntime (#166)', () => {
  it('removes the entry script and every modulepreload', () => {
    const { html } = stripClientRuntime(viteHead())
    expect(html).not.toMatch(/<script[^>]*type="module"/)
    expect(html).not.toMatch(/modulepreload/)
    expect(html).not.toMatch(/index-abc\.js/)
  })

  it('keeps the prerendered content, the stylesheet and the site\'s own inline script', () => {
    const { html } = stripClientRuntime(viteHead())
    expect(html).toMatch(/<div id="root" data-server-rendered="true"><h1>Content<\/h1><\/div>/)
    expect(html).toMatch(/<link rel="stylesheet" crossorigin href="\/assets\/index-abc\.css">/)
    expect(html).toMatch(/dataset\.theme = 'paper'/)
  })

  it('takes the whole line, leaving no blank gap where the tags were', () => {
    const { html } = stripClientRuntime(viteHead())
    expect(html).toMatch(/site\.webmanifest" \/>\n  <link rel="stylesheet"/)
    expect(html).not.toMatch(/\n[ \t]+\n/)
  })

  it('removes a tag that is not on its own line', () => {
    const inline = '<head><script type="module" src="/assets/index-abc.js"></script><meta name="x" /></head>'
    const { html } = stripClientRuntime(inline)
    expect(html).toBe('<head><meta name="x" /></head>')
  })

  it('reports the orphaned assets so the caller can delete them', () => {
    const { assets } = stripClientRuntime(viteHead())
    expect(assets).toEqual([
      '/assets/index-abc.js',
      '/assets/rolldown-runtime-abc.js',
      '/assets/vendor-abc.js',
    ])
  })

  it('leaves a page with no client runtime alone', () => {
    const plain = '<head><link rel="stylesheet" href="/a.css"><script>beacon()</script></head>'
    const { html, assets } = stripClientRuntime(plain)
    expect(html).toBe(plain)
    expect(assets).toEqual([])
  })
})

describe('hydrate is a known config key (#166)', () => {
  const base = { siteUrl: 'https://example.com', routes: [{ path: '/' }] }

  it('accepts hydrate: false without an unknown-key diagnostic', () => {
    expect(configKeyWarnings({ ...base, hydrate: false })).toEqual([])
    // both ways: the guard bites on a key that is genuinely unknown
    expect(configKeyWarnings({ ...base, hydrat: false })).toEqual([
      'unknown config key "hydrat" (typo? see the config reference)',
    ])
    expect(validateConfig({ ...base, hydrate: false }).ok).toBe(true)
  })

  it('accepts hydrate: true (the default shape)', () => {
    const { ok } = validateConfig({ ...base, hydrate: true })
    expect(ok).toBe(true)
  })
})
