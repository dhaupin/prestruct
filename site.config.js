// The site's identity, declared once.
//
// `site-identity` (devDependency) validates this shape; the engine reads the
// same facts out of example/ssr.config.js and the docs lane reads them out of
// docs/_config.yml. All three are hand-kept, so tests/site-identity.test.mjs
// refuses any of them that drifts from this one.
export default {
  name: 'prestruct',
  url: 'https://prestruct.creadev.org',
  description: 'SEO Prerendering for Vite + React on Cloudflare',
  author: 'Creadev.org',
  repo: 'https://github.com/dhaupin/prestruct',
  docs: {
    host: 'https://docs.creadev.org',
    baseurl: '/prestruct',
    url: 'https://docs.creadev.org/prestruct',
  },
}
