/**
 * scripts/validate-config.js
 * ==========================
 * Validates ssr.config.js shape and emits structured diagnostics.
 *
 * Shared by prerender.js and inject-brand.js. The contract:
 *   - Returns { ok, errors } where errors are consumable strings, one line each
 *   - Never throws, never exits -- callers decide policy (prerender exits 0
 *     on CF Pages unless PRESTRUCT_STRICT=1 is set; see prerender.js)
 */

const PLATFORMS = ['cloudflare', 'vercel', 'netlify']
// The full sitemap-protocol set, not the common four: 'hourly', 'always'
// and 'never' are legal <changefreq> values, and correctly refusing nothing
// the protocol accepts is the validator's job (a false "not in" error is
// just a hard-to-name refusal of a host's honest config).
const CHANGEFREQS = ['always', 'hourly', 'daily', 'weekly', 'monthly', 'yearly', 'never']

// Identity helper: `import { defineConfig } from 'prestruct'` for type-aware
// ssr.config.js files. No preprocessing -- config is passed through.
/**
 * Identity helper: `import { defineConfig } from 'prestruct'` for type-aware
 * ssr.config.js files. Passes the config straight through.
 *
 * @template T
 * @param {T} config - the config object
 * @returns {T} the same config object
 */
export function defineConfig(config) {
  return config
}

// Known config keys (#52): the load-time diagnostics list. A key that is
// neither known nor retired does NOTHING in the engine -- a typo'd seam
// (`ogimg` instead of `ogImage`) must say so loudly instead of passing a
// green build that silently loses SEO surface.
export const KNOWN_CONFIG_KEYS = [
  'siteUrl', 'siteName', 'author', 'tagline', 'ogImage', 'keywords',
  'appLayoutPath', 'routes', 'notFound', 'robots', 'proxy',
  'deployId', 'deployIdFooter', 'buildJsonLd', 'fetchRoutes', 'platform',
  // The family ride-along set (2026-10 issue walk): structured-data
  // defaults and per-route nodes, the verification/discovery head set,
  // IndexNow, the postBuild hook seam, and the llms.txt opt-out.
  'jsonLdDefaults',
  // #141: the Organization block's logo/sameAs seam.
  'org',
  'alternates', 'verification', 'feed', 'searchUrl', 'breadcrumb',
  'indexNow', 'hooks', 'runHooks', 'ogImageGeneration',
  'llms',
  // #166: the static build mode. `hydrate: false` ships the prerendered
  // HTML with no client runtime; `prestruct build --static` sets it.
  'hydrate',
]

// Retired keys: each entry names what owns the behavior now. A retired key is
// not an unknown key -- it gets its own message so a host that used the old
// seam is told where the behavior moved instead of just "unknown key".
export const RETIRED_CONFIG_KEYS = [
  {
    key: 'faqs',
    note: 'a site-wide FAQPage claims every page asks the same questions; use route.meta.faqs (prestruct#140), which emits the FAQPage on that route only',
  },
]

/**
 * Collect unknown/retired ssr.config.js keys as warning strings (#52).
 * Diagnostics, not gates: warnings never fail validation.
 *
 * @param {object} config - full ssr.config.js export
 * @returns {string[]} one warning per unknown/retired key
 */
export function configKeyWarnings(config) {
  if (!config || typeof config !== 'object') return []
  const warnings = []
  for (const key of Object.keys(config)) {
    if (KNOWN_CONFIG_KEYS.includes(key)) continue
    const retired = RETIRED_CONFIG_KEYS.find(r => r.key === key)
    if (retired) {
      warnings.push(`retired config key "${key}" has no effect: ${retired.note} - remove this key`)
    } else {
      warnings.push(`unknown config key "${key}" (typo? see the config reference)`)
    }
  }
  // Case-only route collisions: two routes whose paths differ only in letter
  // case write ONE file on a case-insensitive filesystem (macOS/Windows), so
  // the second silently overwrites the first. That is legal on Linux, which
  // is why it warns instead of failing -- the author's build is correct and
  // the deploy target is what breaks.
  if (Array.isArray(config.routes)) {
    const byCase = new Map()
    config.routes.forEach((route, i) => {
      if (!route || typeof route !== 'object' || typeof route.path !== 'string') return
      const key = routeCaseKey(route.path)
      if (byCase.has(key)) {
        const first = byCase.get(key)
        // Only a genuine case difference warns: `/blog` vs `/blog/` shares the
        // case key but is already an ERROR above (same file everywhere), and
        // reporting it here as "differs only by case" was simply wrong.
        if (routeDiskKey(first.path) !== routeDiskKey(route.path)) {
          warnings.push(`routes[${i}].path "${route.path}" differs from routes[${first.index}].path "${first.path}" only by case -- one overwrites the other on macOS/Windows`)
        }
        return
      }
      byCase.set(key, { path: route.path, index: i })
    })
  }
  return warnings
}

/**
 * The on-disk identity of a route path: the key two routes collide on when
 * prerender writes `dist/<path>/index.html`.
 *
 * Normalizes the ways two distinct strings reach one file on ANY platform --
 * trailing slash (`path.join` drops it), repeated slashes (collapsed), and
 * Unicode composition (macOS normalizes to NFD, so an NFC and an NFD spelling
 * are one filename). Case is folded separately by `routeCaseKey`, because
 * case-only collisions are real on macOS/Windows but legal on Linux.
 *
 * @param {string} routePath - a route path beginning with '/'
 * @returns {string} collision key
 */
export function routeDiskKey(routePath) {
  return String(routePath)
    .normalize('NFC')
    .replace(/\/{2,}/g, '/')
    .replace(/\/+$/, '') || '/'
}

/**
 * The case-folded variant of `routeDiskKey`. Two routes that differ only in
 * case write one file on a case-insensitive filesystem; this is the key that
 * finds them so the config can warn regardless of the author's platform.
 *
 * @param {string} routePath - a route path beginning with '/'
 * @returns {string} case-folded collision key
 */
export function routeCaseKey(routePath) {
  return routeDiskKey(routePath).toLowerCase()
}

/**
 * Format key warnings as printed one-liners (`[prestruct] config warning: ..`).
 *
 * @param {string[]} warnings - raw warning strings from configKeyWarnings()
 * @returns {string[]} prefixed one-liner strings
 */
export function formatConfigWarnings(warnings) {
  return warnings.map(w => `[prestruct] config warning: ${w}`)
}

/**
 * Validate the ssr.config.js shape and emit structured diagnostics.
 * Shape checks: siteUrl form, route paths (leading slash, traversal guard),
 * priority/changefreq values, meta objects, duplicate paths, empty lists,
 * platform and appLayoutPath know-values. Never throws, never exits.
 *
 * @param {object} config - full ssr.config.js export
 * @returns {{ok: boolean, errors: string[]}} diagnostics consumable by callers
 */
export function validateConfig(config) {
  const errors = []
  if (!config || typeof config !== 'object') {
    return { ok: false, errors: ['config must export a default object'] }
  }

  // Required: siteUrl (origin or full URL, no trailing slash enforced upstream)
  if (typeof config.siteUrl !== 'string' || !/^https?:\/\//.test(config.siteUrl.trim())) {
    errors.push('siteUrl is required and must start with http:// or https://')
  } else {
    // siteUrl is a SITE ORIGIN: every canonical, og:url, sitemap <loc> and
    // JSON-LD @id is built by appending a route path to it. A query or
    // fragment cannot be appended to -- `https://e.test/?x=1` + `/about`
    // resolves to the home page with a junk query, so every page on the site
    // would claim the same canonical. A path is accepted (a site served from
    // a subdirectory) but a query or fragment is not.
    let parsed = null
    try { parsed = new URL(config.siteUrl.trim()) } catch { /* scheme check above is the message */ }
    if (parsed && (parsed.search || parsed.hash)) {
      errors.push(`siteUrl: "${config.siteUrl}" must not carry a query or fragment -- route paths are appended to it, so a query swallows the path`)
    }
  }

  // routes: array of route objects; duplicate paths are an error because two
  // routes with the same path would collide in the cache key AND write the
  // same dist file twice with different meta (silent SEO corruption).
  if (!Array.isArray(config.routes)) {
    errors.push('routes must be an array (or omitted entirely)')
  } else if (!config.routes.length) {
    // Hammer finding (2026-10): an explicitly EMPTY routes array validated as
    // "valid (0 routes)" -- the build would prerender nothing while reporting
    // a green configured site. Zero routes is a misconfiguration (route lists
    // WITHOUT the home route are fine: vite still ships index.html).
    errors.push('routes is empty -- configure at least one route to prerender')
  } else {
    config.routes.forEach((route, i) => {
      if (!route || typeof route !== 'object') {
        errors.push(`routes[${i}]: must be an object`)
        return
      }
      if (typeof route.path !== 'string' || !route.path.startsWith('/')) {
        errors.push(`routes[${i}].path: missing or does not start with "/"`)
      }
      // Path traversal guard: prerender writes dist/<path>/index.html. A
      // '..' or backslash segment escapes dist/ (and on POSIX could land
      // outside the project root entirely). Route paths are URL paths --
      // they never need either.
      if (typeof route.path === 'string' && (route.path.includes('..') || route.path.includes('\\'))) {
        errors.push(`routes[${i}].path: "${route.path}" contains ".." or backslash -- route paths cannot escape dist/`)
      }
      // A route path is a URL path, not a filename: '?' and '#' start the
      // query/fragment, and neither can appear in the directory prerender
      // creates (on Windows '?' is illegal outright; on POSIX it bakes a
      // directory no browser can request). Control characters would also
      // land in the <loc> and the baked attribute values.
      if (typeof route.path === 'string' && /[?#\u0000-\u001f\u007f]/.test(route.path)) {
        errors.push(`routes[${i}].path: "${route.path}" contains a query, fragment, or control character -- route paths are bare URL paths`)
      }
      if (route.priority !== undefined && !/^(0?\.\d+|1(\.0+)?)$/.test(String(route.priority))) {
        errors.push(`routes[${i}].priority: "${route.priority}" is not a number between 0 and 1`)
      }
      if (route.changefreq !== undefined && !CHANGEFREQS.includes(route.changefreq)) {
        errors.push(`routes[${i}].changefreq: "${route.changefreq}" not in ${CHANGEFREQS.join(', ')}`)
      }
      if (route.meta !== undefined && (typeof route.meta !== 'object' || route.meta === null)) {
        errors.push(`routes[${i}].meta: must be an object like { title, description }`)
      }
    })
    // Collision guard. Comparing raw strings missed every class where two
    // distinct paths resolve to ONE file on disk, and each class silently
    // overwrote the other route's baked HTML:
    //   /blog vs /blog/    -> path.join drops the trailing slash
    //   //a   vs /a        -> path.join collapses the doubled slash
    //   /cafe\u0301 vs /caf\u00e9 -> the same filename after NFC normalization
    //   /Blog vs /blog     -> one file on a case-insensitive FS (macOS/Windows)
    // The first three collide everywhere, so they are errors. The case-only
    // class is legal on Linux, so it is a warning (see configKeyWarnings) --
    // failing it here would reject a config that builds correctly for the
    // author and only breaks after a deploy to a different platform.
    const seen = new Map()
    config.routes.forEach((route, i) => {
      if (!route || typeof route !== 'object' || typeof route.path !== 'string') return
      const key = routeDiskKey(route.path)
      if (seen.has(key)) {
        const first = seen.get(key)
        const detail = first.path === route.path
          ? `duplicate path "${route.path}" (first seen earlier)`
          : `path "${route.path}" and "${first.path}" both write the same file (${key})`
        errors.push(`routes[${i}].path: ${detail} -- every path must be unique`)
        return
      }
      seen.set(key, { path: route.path, index: i })
    })
  }

  // ogImage: legacy string shorthand AND the structured object form
  // (freestruct proposal #38 commentary): { url, width, height, alt, type }.
  // The object form is what lets og:image carry its width/height/alt
  // companions -- the properties social crawlers use to size previews.
  // Never throws. Bad shapes surface as errors, not as silently-dropped
  // metadata. Companion content validation lives at the injection seam
  // (non-numeric width/height / non-string alt or type are simply not
  // emitted, so a typo'd field can never corrupt the head)
  if (config.ogImage !== undefined && config.ogImage !== null) {
    const isObj = typeof config.ogImage === 'object' && !Array.isArray(config.ogImage)
    if (isObj) {
      if (typeof config.ogImage.url !== 'string') {
        errors.push('ogImage: object form requires a string "url" field')
      }
      for (const k of ['width', 'height']) {
        const v = config.ogImage[k]
        if (v !== undefined && !/^[0-9]+$/.test(String(v))) {
          errors.push(`ogImage: "${k}" should be a number (pixels), got ${JSON.stringify(v)}`)
        }
      }
      for (const k of ['alt', 'type']) {
        const v = config.ogImage[k]
        if (v !== undefined && typeof v !== 'string') {
          errors.push(`ogImage: "${k}" must be a string, got ${JSON.stringify(v)}`)
        }
      }
    } else if (typeof config.ogImage !== 'string') {
      errors.push('ogImage: must be a string URL or an object { url, width, height, alt, type }')
    }
  }

  // Optional known-value fields
  if (config.platform !== undefined && !PLATFORMS.includes(config.platform)) {
    errors.push(`platform: "${config.platform}" not in ${PLATFORMS.join(', ')}`)
  }
  if (config.appLayoutPath !== undefined && (typeof config.appLayoutPath !== 'string' || !config.appLayoutPath.startsWith('/'))) {
    errors.push('appLayoutPath: must be a Vite-rooted path starting with "/"')
  }

  // breadcrumb (auto BreadcrumbList, mirroring freestruct's contract): true
  // opts every route into an engine-built trail from the route path. A
  // non-boolean is a config bug, not a silent skip -- the flag either emits
  // a trail or it does not.
  if (config.breadcrumb !== undefined && typeof config.breadcrumb !== 'boolean') {
    errors.push('breadcrumb: must be true (auto BreadcrumbList from the route path)')
  }

  // indexNow (#36): the key must be 32 lowercase hex, or the boolean forms
  // (true = persisted auto-key, false = off). resolveIndexNowKey RETURNS NULL
  // on an invalid key ("diagnostics already warned") -- so without this check
  // a mistyped/placeholder key silently disables IndexNow with no diagnostic
  // anywhere: the example's own placeholder is 36 chars, and uncommenting it
  // would drop the feature green. Surface it here, where the claim is made.
  if (config.indexNow !== undefined && config.indexNow !== null && config.indexNow !== false && config.indexNow !== true) {
    const key = typeof config.indexNow === 'string' ? config.indexNow : config.indexNow.key
    if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key)) {
      errors.push('indexNow: must be true, a 32-char lowercase hex key string, or { key: "<32-hex>" }')
    }
  }

  return { ok: errors.length === 0, errors }
}

// Structured one-liner format callers print for each diagnostic
/**
 * Format diagnostics as the printed one-liners (`[prestruct] config: <msg>`).
 *
 * @param {string[]} errors - raw diagnostic messages
 * @returns {string[]} prefixed one-liner strings
 */
export function formatDiagnostics(errors) {
  return errors.map(e => `[prestruct] config: ${e}`)
}
