import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function hashContent(content: Buffer): string {
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 8)
}

interface BundleChunkLike {
  type: string
  isEntry?: boolean
  fileName: string
  imports?: string[]
}

function collectTransitiveStaticImports(
  entry: BundleChunkLike,
  bundle: Record<string, BundleChunkLike>,
): string[] {
  const visited = new Set<string>([entry.fileName])
  const deps: string[] = []
  const queue = [...(entry.imports ?? [])]
  while (queue.length > 0) {
    const fileName = queue.shift()!
    if (visited.has(fileName)) continue
    visited.add(fileName)
    deps.push(`/${fileName}`)
    const item = bundle[fileName]
    if (item && item.type === 'chunk' && Array.isArray(item.imports)) {
      for (const next of item.imports) {
        if (!visited.has(next)) queue.push(next)
      }
    }
  }
  return deps
}

/**
 * Production HTML & cold-start boot asset hardening:
 * 1. Appends content-hash query versions (`/theme-boot.js?v=<8hex>` and
 *    `/boot-loader.css?v=<8hex>`) so both browser cache and Cloudflare Standard
 *    edge cache fetch updated boot assets immediately after a release, while
 *    keeping stable root paths (`/theme-boot.js`, `/boot-loader.css`) that
 *    NEVER 404 when a browser holds an older cached index.html across deploys.
 * 2. Explicitly tags the single production entry `<script type="module">` with
 *    `data-monexus-entry` (plus `data-monexus-boot-deps` when static chunk
 *    dependencies exist), failing the build if entry count !== 1.
 * 3. Makes the main hashed application stylesheet non-blocking (`media="print"`
 *    + `data-monexus-app-css`) while keeping `/boot-loader.css?v=<8hex>`
 *    render-blocking.
 */
export function monexusBootHtmlPlugin(options?: { rootDir?: string }): Plugin {
  const rootDir = options?.rootDir ?? __dirname

  return {
    name: 'monexus-boot-html',
    enforce: 'post',
    apply: 'build',
    transformIndexHtml(html, ctx) {
      const themeBootHash = hashContent(fs.readFileSync(path.resolve(rootDir, 'public/theme-boot.js')))
      const bootCssHash = hashContent(fs.readFileSync(path.resolve(rootDir, 'public/boot-loader.css')))

      let next = html

      let bootCssHits = 0
      next = next.replace(/<link\b([^>]*)>/g, (fullMatch, attrs: string) => {
        if (!/\brel="stylesheet"/.test(attrs) || !/\bhref="\/boot-loader\.css"/.test(attrs)) {
          return fullMatch
        }
        bootCssHits += 1
        return `<link${attrs.replace(/\bhref="\/boot-loader\.css"/, `href="/boot-loader.css?v=${bootCssHash}"`)}>`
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
        return `<script${attrs.replace(/\bsrc="\/theme-boot\.js"/, `src="/theme-boot.js?v=${themeBootHash}"`)}></script>`
      })
      if (themeBootHits !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 /theme-boot.js script, found ${themeBootHits}`)
      }

      const bundle = (ctx.bundle ?? {}) as Record<string, BundleChunkLike>
      const entryChunks = Object.values(bundle).filter((item) => item.type === 'chunk' && item.isEntry)
      if (entryChunks.length !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 entry chunk in bundle, found ${entryChunks.length}`)
      }
      const entryChunk = entryChunks[0]
      const expectedEntrySrc = `/${entryChunk.fileName}`
      const staticDeps = collectTransitiveStaticImports(entryChunk, bundle)
      const depsAttr = staticDeps.length > 0 ? ` data-monexus-boot-deps="${staticDeps.join(',')}"` : ''

      let entryTagHits = 0
      next = next.replace(/<script\b([^>]*)><\/script>/g, (fullMatch, attrs: string) => {
        if (!/\btype="module"/.test(attrs)) return fullMatch
        const srcMatch = attrs.match(/\bsrc="([^"]+)"/)
        if (!srcMatch || srcMatch[1] !== expectedEntrySrc) return fullMatch
        entryTagHits += 1
        if (/\bdata-monexus-entry\b/.test(attrs)) return fullMatch
        return `<script${attrs} data-monexus-entry${depsAttr}></script>`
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
        if (!hrefMatch) return fullMatch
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

export default defineConfig({
  plugins: [react(), monexusBootHtmlPlugin({ rootDir: __dirname })],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
    // Prevent dual-React invalid hook calls when prebundling deps like react-easy-crop
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-easy-crop'],
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
})
