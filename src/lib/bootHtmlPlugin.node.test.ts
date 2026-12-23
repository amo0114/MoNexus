// @vitest-environment node
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { monexusBootHtmlPlugin } from '../../vite.config'

describe('monexusBootHtmlPlugin (production HTML transform contract)', () => {
  it('versions boot assets via content-hash query, marks unique entry + static deps, keeps boot CSS blocking, and fails on ambiguous entry count', () => {
    const plugin = monexusBootHtmlPlugin({ rootDir: process.cwd() })

    const expectedThemeHash = crypto
      .createHash('sha256')
      .update(readFileSync(join(process.cwd(), 'public/theme-boot.js')))
      .digest('hex')
      .slice(0, 8)
    const expectedCssHash = crypto
      .createHash('sha256')
      .update(readFileSync(join(process.cwd(), 'public/boot-loader.css')))
      .digest('hex')
      .slice(0, 8)

    const sampleBuiltHtml = [
      '<!DOCTYPE html><html><head>',
      '<link rel="stylesheet" href="/boot-loader.css" />',
      '<script src="/theme-boot.js"></script>',
      '<script type="module" crossorigin src="/assets/index-MainHash.js"></script>',
      '<link rel="stylesheet" crossorigin href="/assets/index-CssHash.css">',
      '</head><body><div id="root"></div></body></html>',
    ].join('\n')

    const transform = plugin.transformIndexHtml as unknown as (
      html: string,
      ctx: { bundle?: Record<string, { type: string; isEntry?: boolean; fileName: string; imports?: string[] }> },
    ) => string

    const result = transform(sampleBuiltHtml, {
      bundle: {
        'assets/index-MainHash.js': {
          type: 'chunk',
          isEntry: true,
          fileName: 'assets/index-MainHash.js',
          imports: ['assets/vendor-Core.js'],
        },
        'assets/vendor-Core.js': {
          type: 'chunk',
          isEntry: false,
          fileName: 'assets/vendor-Core.js',
          imports: ['assets/runtime-Base.js'],
        },
        'assets/runtime-Base.js': {
          type: 'chunk',
          isEntry: false,
          fileName: 'assets/runtime-Base.js',
        },
        'assets/lazy-Route.js': {
          type: 'chunk',
          isEntry: false,
          fileName: 'assets/lazy-Route.js',
        },
      },
    })

    // Stable root paths carry content-hash ?v= so release switches never dual-404 on old index.html
    expect(result).toContain(`<link rel="stylesheet" href="/boot-loader.css?v=${expectedCssHash}" />`)
    expect(result).not.toContain(`data-monexus-app-css" href="/boot-loader.css?v=${expectedCssHash}"`)
    expect(result).toContain(`<script src="/theme-boot.js?v=${expectedThemeHash}"></script>`)
    // Unique entry gets data-monexus-entry and transitive static deps (never lazy chunks)
    expect(result).toContain(
      '<script type="module" crossorigin src="/assets/index-MainHash.js" data-monexus-entry data-monexus-boot-deps="/assets/vendor-Core.js,/assets/runtime-Base.js"></script>',
    )
    expect(result.match(/data-monexus-entry/g)).toHaveLength(1)
    expect(result).not.toContain('lazy-Route')
    // Main app CSS becomes non-blocking with data-monexus-app-css
    expect(result).toContain('<link rel="stylesheet" media="print" data-monexus-app-css crossorigin href="/assets/index-CssHash.css">')

    // Fails fast when entry chunk count !== 1
    expect(() => transform(sampleBuiltHtml, { bundle: {} })).toThrow(/Expected exactly 1 entry chunk/)
    expect(() =>
      transform(sampleBuiltHtml, {
        bundle: {
          'assets/a.js': { type: 'chunk', isEntry: true, fileName: 'assets/a.js' },
          'assets/b.js': { type: 'chunk', isEntry: true, fileName: 'assets/b.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 entry chunk/)
    // Fails fast when entry script tag is missing from HTML
    expect(() =>
      transform(sampleBuiltHtml.replace('/assets/index-MainHash.js', '/assets/wrong.js'), {
        bundle: {
          'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 entry <script/)
    // Fails fast when boot asset tags are missing from HTML
    expect(() =>
      transform(sampleBuiltHtml.replace('/theme-boot.js', '/other.js'), {
        bundle: {
          'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 \/theme-boot\.js script/)

    // Ignores commented-out tags, tag-like text inside non-target/custom-element attributes,
    // Unicode characters expanding under toLowerCase() (e.g. İ U+0130), unquoted apostrophes,
    // data-src/noscript tags, and handles HTML form-feed (\f), unquoted trailing slashes, and </script >
    const edgeHtml = [
      '<!DOCTYPE html><html><head>',
      '<title>İstanbul · MoNexus</title>',
      '<!-- <script src="/theme-boot.js"></script> <link rel="stylesheet" href="/boot-loader.css" /> -->',
      `<meta name="description" content='<script src="/theme-boot.js"></script><link rel="stylesheet" href="/boot-loader.css">'>`,
      `<meta data-note=it's content="İ">`,
      `<x-note.v2 data-msg='<script src="/theme-boot.js"></script>'></x-note.v2>`,
      `<x-note_v2 data-msg='<script src="/theme-boot.js"></script>'></x-note_v2>`,
      `<script title='foo src="/theme-boot.js"' src="/other.js"></script>`,
      `<script>var fake = '<link rel="stylesheet" href="/boot-loader.css"><script src="/theme-boot.js">';</script>`,
      '<script data-src="/theme-boot.js"></script>',
      '<noscript><link rel="stylesheet" href="/assets/fallback-CssHash.css"></noscript>',
      '<link rel="stylesheet" href=/boot-loader.css />',
      '<script\fsrc="/theme-boot.js"></script >',
      '<script type="module" crossorigin src="/assets/index-MainHash.js"></script >',
      '<link rel="stylesheet" crossorigin href="/assets/index-CssHash.css" data-path=/dir/>',
      '</head><body><div id="root"></div></body></html>',
    ].join('\n')
    const edgeResult = transform(edgeHtml, {
      bundle: {
        'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
      },
    })
    expect(edgeResult).toContain('<title>İstanbul · MoNexus</title>')
    expect(edgeResult).toContain(`<!-- <script src="/theme-boot.js"></script> <link rel="stylesheet" href="/boot-loader.css" /> -->`)
    expect(edgeResult).toContain(
      `<meta name="description" content='<script src="/theme-boot.js"></script><link rel="stylesheet" href="/boot-loader.css">'>`,
    )
    expect(edgeResult).toContain(`<x-note.v2 data-msg='<script src="/theme-boot.js"></script>'></x-note.v2>`)
    expect(edgeResult).toContain(`<x-note_v2 data-msg='<script src="/theme-boot.js"></script>'></x-note_v2>`)
    expect(edgeResult).toContain('<script data-src="/theme-boot.js"></script>')
    expect(edgeResult).toContain('<noscript><link rel="stylesheet" href="/assets/fallback-CssHash.css"></noscript>')
    expect(edgeResult).toContain(`<link rel="stylesheet" href="/boot-loader.css?v=${expectedCssHash}" />`)
    expect(edgeResult).toContain(`<script\fsrc="/theme-boot.js?v=${expectedThemeHash}"></script >`)
    expect(edgeResult).toContain(
      '<script type="module" crossorigin src="/assets/index-MainHash.js" data-monexus-entry></script >',
    )
    expect(edgeResult).toContain(
      '<link rel="stylesheet" media="print" data-monexus-app-css crossorigin href="/assets/index-CssHash.css" data-path=/dir/>',
    )

    // Rejects missing real boot script even when a custom element or meta attribute contains a fake script tag
    const onlyFakeAttrHtml = [
      '<!DOCTYPE html><html><head>',
      `<title>İstanbul</title>`,
      `<meta name="description" content='<script src="/theme-boot.js"></script>'>`,
      `<x-note.v2 data-msg='<script src="/theme-boot.js"></script>'></x-note.v2>`,
      '<link rel="stylesheet" href="/boot-loader.css" />',
      '<script type="module" crossorigin src="/assets/index-MainHash.js"></script>',
      '<link rel="stylesheet" crossorigin href="/assets/index-CssHash.css">',
      '</head><body><div id="root"></div></body></html>',
    ].join('\n')
    expect(() =>
      transform(onlyFakeAttrHtml, {
        bundle: {
          'assets/index-MainHash.js': { type: 'chunk', isEntry: true, fileName: 'assets/index-MainHash.js' },
        },
      }),
    ).toThrow(/Expected exactly 1 \/theme-boot\.js script, found 0/)
  })
})
