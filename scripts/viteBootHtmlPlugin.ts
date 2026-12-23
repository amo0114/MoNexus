import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'

function hashContent(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8)
}

/**
 * Production HTML & cold-start boot asset hardening:
 * 1. Emits content-hashed copies of `public/theme-boot.js` and
 *    `public/boot-loader.css` under `/assets/` (immutable cache, bypasses edge
 *    TTL lag while keeping legacy root `/theme-boot.js` & `/boot-loader.css`
 *    files for any cached older index.html).
 * 2. Explicitly tags the single production entry `<script type="module">` with
 *    `data-monexus-entry` (failing the build if the count is not exactly 1) so
 *    `theme-boot.js` never mistakes third-party module scripts for our entry.
 * 3. Prevents the main hashed application stylesheet from blocking first paint
 *    of the static `#app-boot` cold-start overlay (`media="print"` +
 *    `data-monexus-app-css`), while keeping `boot-loader-<hash>.css`
 *    render-blocking.
 */
export function monexusBootHtmlPlugin(options?: { rootDir?: string }): Plugin {
  const rootDir = options?.rootDir ?? process.cwd()
  let themeBootFile = ''
  let bootLoaderCssFile = ''

  return {
    name: 'monexus-boot-html',
    enforce: 'post',
    apply: 'build',
    buildStart() {
      const themeBootSrc = fs.readFileSync(path.resolve(rootDir, 'public/theme-boot.js'))
      const bootCssSrc = fs.readFileSync(path.resolve(rootDir, 'public/boot-loader.css'))

      themeBootFile = `assets/theme-boot-${hashContent(themeBootSrc)}.js`
      bootLoaderCssFile = `assets/boot-loader-${hashContent(bootCssSrc)}.css`

      this.emitFile({ type: 'asset', fileName: themeBootFile, source: themeBootSrc })
      this.emitFile({ type: 'asset', fileName: bootLoaderCssFile, source: bootCssSrc })
    },
    transformIndexHtml(html, ctx) {
      if (!themeBootFile || !bootLoaderCssFile) {
        throw new Error('[monexus-boot-html] Content-hashed boot assets were not emitted')
      }

      let next = html

      let bootCssHits = 0
      next = next.replace(/<link\b([^>]*)>/g, (fullMatch, attrs: string) => {
        if (!/\brel="stylesheet"/.test(attrs) || !/\bhref="\/boot-loader\.css"/.test(attrs)) {
          return fullMatch
        }
        bootCssHits += 1
        return `<link${attrs.replace(/\bhref="\/boot-loader\.css"/, `href="/${bootLoaderCssFile}"`)}>`
      })
      if (bootCssHits !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 /boot-loader.css link, found ${bootCssHits}`)
      }

      let themeBootHits = 0
      next = next.replace(/<script\b([^>]*)><\/script>/g, (fullMatch, attrs: string) => {
        if (!/\bsrc="\/theme-boot\.js"/.test(attrs)) {
          return fullMatch
        }
        themeBootHits += 1
        return `<script${attrs.replace(/\bsrc="\/theme-boot\.js"/, `src="/${themeBootFile}"`)}></script>`
      })
      if (themeBootHits !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 /theme-boot.js script, found ${themeBootHits}`)
      }

      const entryChunks = ctx.bundle
        ? Object.values(ctx.bundle).filter((item) => item.type === 'chunk' && item.isEntry)
        : []
      if (entryChunks.length !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 entry chunk in bundle, found ${entryChunks.length}`)
      }
      const expectedEntrySrc = `/${entryChunks[0].fileName}`
      let entryTagHits = 0
      next = next.replace(/<script\b([^>]*)><\/script>/g, (fullMatch, attrs: string) => {
        if (!/\btype="module"/.test(attrs)) return fullMatch
        const srcMatch = attrs.match(/\bsrc="([^"]+)"/)
        if (!srcMatch || srcMatch[1] !== expectedEntrySrc) return fullMatch
        entryTagHits += 1
        if (/\bdata-monexus-entry\b/.test(attrs)) return fullMatch
        return `<script${attrs} data-monexus-entry></script>`
      })
      if (entryTagHits !== 1) {
        throw new Error(
          `[monexus-boot-html] Expected exactly 1 entry <script type="module" src="${expectedEntrySrc}">, found ${entryTagHits}`,
        )
      }

      let appCssHits = 0
      next = next.replace(/<link\b([^>]*)>/g, (fullMatch, attrs: string) => {
        if (!/\brel="stylesheet"/.test(attrs)) return fullMatch
        const hrefMatch = attrs.match(/\bhref="(\/assets\/[^"]+\.css)"/)
        if (!hrefMatch || hrefMatch[1] === `/${bootLoaderCssFile}`) return fullMatch
        appCssHits += 1
        const withoutRel = attrs.replace(/\brel="stylesheet"/, '').replace(/\s*\/\s*$/, '').trim()
        const attrStr = withoutRel ? ` ${withoutRel}` : ''
        return `<link rel="stylesheet" media="print" data-monexus-app-css${attrStr}><noscript><link rel="stylesheet"${attrStr}></noscript>`
      })
      if (appCssHits < 1) {
        throw new Error(`[monexus-boot-html] Expected at least 1 hashed app stylesheet under /assets/, found ${appCssHits}`)
      }

      return next
    },
  }
}
