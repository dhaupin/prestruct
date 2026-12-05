import { test, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { headCloseIndex, headOf, insertBeforeHeadClose } from '../engine/scripts/head-anchor.js'

const SHELL = `<!doctype html>
<html><head>
<title>t</title>
</head>
<body><div id="root"></div></body></html>
`

// The shape coreforge shipped for a while: the site's own head.html comment
// spells the closing tag out, and the injected block carries its own comment
// whose closer ends the outer one early.
const COMMENTED = `<!doctype html>
<html><head>
<!--
  head.html - the site's <head> extras. Injected before </head> by vite.config.js.
-->
</head>
<body></body></html>
`

test('inserts immediately before the closing head tag', () => {
  const out = insertBeforeHeadClose(SHELL, '<meta name="x" content="1" />\n')
  expect(out).toContain('<meta name="x" content="1" />\n</head>')
  expect(out.indexOf('</head>')).toBe(out.lastIndexOf('</head>'))
})

test('a comment that spells the closing tag out does not take the injection', () => {
  const out = insertBeforeHeadClose(COMMENTED, '<meta name="x" content="1" />\n')
  // the injected tag sits after the comment closes, not inside it
  expect(out.indexOf('<meta name="x"')).toBeGreaterThan(out.indexOf('-->'))
  expect(out.indexOf('<meta name="x"')).toBeLessThan(out.lastIndexOf('</head>'))
  expect(out).toContain('Injected before </head> by vite.config.js.')
})

test('the first comment is skipped, the head tag after it is the anchor', () => {
  const html = '<head><!-- a --><!-- b </head> c --></head><body></body>'
  expect(headCloseIndex(html)).toBe(html.lastIndexOf('</head>'))
})

test('a block full of $& stays literal (slice, not replace)', () => {
  const out = insertBeforeHeadClose(SHELL, '<meta content="$&$1$$" />\n')
  expect(out).toContain('<meta content="$&$1$$" />')
})

test('headOf stops at the real tag, so an audit sees the whole head', () => {
  expect(headOf(COMMENTED)).toContain('Injected before </head> by vite.config.js.')
  expect(headOf(COMMENTED)).not.toContain('<body>')
})

test('an unterminated comment falls back to the first tag', () => {
  const html = '<head><!-- never closed </head><body></body>'
  expect(headCloseIndex(html)).toBe(html.indexOf('</head>'))
})

test('a document with no head is left alone', () => {
  expect(insertBeforeHeadClose('<body></body>', 'x')).toBe('<body></body>')
  expect(headCloseIndex('<body></body>')).toBe(-1)
})

test('the anchor has one home: no other engine file spells the tag in a replace or split', () => {
  const offenders = []
  for (const name of readdirSync('engine/scripts')) {
    if (name === 'head-anchor.js' || !name.endsWith('.js')) continue
    const src = readFileSync(`engine/scripts/${name}`, 'utf8')
    if (/\.replace\(\s*['"`]<\/head>/.test(src) || /\.split\(\s*['"`]<\/head>/.test(src)) {
      offenders.push(name)
    }
  }
  expect(offenders).toEqual([])
})
