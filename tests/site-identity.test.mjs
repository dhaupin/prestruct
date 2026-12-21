// One identity, three files that carry it.
//
// site.config.js is the declaration. The engine reads example/ssr.config.js and
// the docs lane reads docs/_config.yml; both are hand-kept, so a rename here
// would leave a prerendered site announcing the old name under a mount that no
// longer exists. Nothing in the battery compared them before this leg.
//
// The docs description is not compared: `_config.yml`'s is the meta description
// for the docs pages, while the identity's is the site's one line. They are
// different facts, and forcing them equal would make one of the two lie.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { load } from 'js-yaml'
import { validateSite } from 'site-identity'
import site from '../site.config.js'
import ssr from '../example/ssr.config.js'

const ROOT = resolve(import.meta.dirname, '..')
const docs = load(readFileSync(join(ROOT, 'docs/_config.yml'), 'utf8'))

describe('the site identity', () => {
  it('satisfies the published contract', () => {
    expect(validateSite(site)).toEqual([])
  })

  it('is what the engine reads, not a copy of it', () => {
    expect(ssr.siteName).toBe(site.name)
    expect(ssr.siteUrl).toBe(site.url)
    expect(ssr.tagline).toBe(site.description)
    expect(ssr.author).toBe(site.author)
  })

  it('is served by the docs lane at the mount it declares', () => {
    expect(docs.title).toBe(site.name)
    expect(String(docs.url) + String(docs.baseurl ?? '')).toBe(site.docs.url)
  })
})
