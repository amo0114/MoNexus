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

function isAsciiAlpha(ch: string | undefined): boolean {
  if (!ch) return false
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function toAsciiLower(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : input[i]
  }
  return out
}

function isHtmlWhitespace(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\f' || ch === '\r'
}

function isHtmlTagBoundary(ch: string | undefined): boolean {
  return isHtmlWhitespace(ch) || ch === '/' || ch === '>'
}

interface HtmlAttrToken {
  name: string
  value: string | null
  start: number
  end: number
  valueStart: number
  valueEnd: number
  quoted: boolean
}

function scanHtmlTag(
  html: string,
  nameEnd: number,
): { gt: number; attrs: HtmlAttrToken[] } | null {
  const attrs: HtmlAttrToken[] = []
  let pos = nameEnd

  while (pos < html.length) {
    while (pos < html.length && (isHtmlWhitespace(html[pos]) || html[pos] === '/')) {
      pos += 1
    }
    if (pos >= html.length) return null
    if (html[pos] === '>') {
      return { gt: pos, attrs }
    }

    const attrStart = pos
    // Per HTML5 §13.2.5.32, a leading '=' starts an attribute name rather than a separator.
    if (html[pos] === '=') pos += 1
    while (
      pos < html.length &&
      !isHtmlWhitespace(html[pos]) &&
      html[pos] !== '=' &&
      html[pos] !== '/' &&
      html[pos] !== '>'
    ) {
      pos += 1
    }
    const name = toAsciiLower(html.slice(attrStart, pos))

    let afterName = pos
    while (afterName < html.length && isHtmlWhitespace(html[afterName])) {
      afterName += 1
    }
    if (html[afterName] !== '=') {
      attrs.push({
        name,
        value: null,
        start: attrStart - nameEnd,
        end: pos - nameEnd,
        valueStart: pos - nameEnd,
        valueEnd: pos - nameEnd,
        quoted: false,
      })
      pos = afterName
      continue
    }

    let valPos = afterName + 1
    while (valPos < html.length && isHtmlWhitespace(html[valPos])) {
      valPos += 1
    }
    const quote = html[valPos]
    if (quote === '"' || quote === "'") {
      const valueStart = valPos + 1
      const closeIdx = html.indexOf(quote, valueStart)
      if (closeIdx === -1) return null
      attrs.push({
        name,
        value: html.slice(valueStart, closeIdx),
        start: attrStart - nameEnd,
        end: closeIdx + 1 - nameEnd,
        valueStart: valueStart - nameEnd,
        valueEnd: closeIdx - nameEnd,
        quoted: true,
      })
      pos = closeIdx + 1
    } else {
      const valueStart = valPos
      while (valPos < html.length && !isHtmlWhitespace(html[valPos]) && html[valPos] !== '>') {
        valPos += 1
      }
      attrs.push({
        name,
        value: html.slice(valueStart, valPos),
        start: attrStart - nameEnd,
        end: valPos - nameEnd,
        valueStart: valueStart - nameEnd,
        valueEnd: valPos - nameEnd,
        quoted: false,
      })
      pos = valPos
    }
  }

  return null
}

function replaceHtmlAttrValue(attrs: string, attr: HtmlAttrToken, nextValue: string): string {
  const replacement = attr.quoted ? nextValue : `"${nextValue}"`
  return `${attrs.slice(0, attr.valueStart)}${replacement}${attrs.slice(attr.valueEnd)}`
}

function findRawTextCloseEnd(html: string, fromIndex: number, rawTag: string): number {
  let pos = fromIndex
  while (pos < html.length) {
    const idx = html.indexOf('</', pos)
    if (idx === -1) return html.length
    const nameStart = idx + 2
    const nameEnd = nameStart + rawTag.length
    if (toAsciiLower(html.slice(nameStart, nameEnd)) === rawTag && isHtmlTagBoundary(html[nameEnd])) {
      const closeGt = html.indexOf('>', nameEnd)
      return closeGt === -1 ? html.length : closeGt + 1
    }
    pos = idx + 2
  }
  return html.length
}

function replaceHtmlOpeningTags(
  html: string,
  tagName: 'link' | 'script',
  transform: (fullTag: string, attrs: string, parsedAttrs: HtmlAttrToken[]) => string,
): string {
  const lowerTag = toAsciiLower(tagName)
  const out: string[] = []
  let cursor = 0
  let i = 0

  while (i < html.length) {
    if (html.startsWith('<!--', i)) {
      const commentEnd = html.indexOf('-->', i + 4)
      i = commentEnd === -1 ? html.length : commentEnd + 3
      continue
    }
    if (html[i] !== '<') {
      i += 1
      continue
    }
    const nextCh = html[i + 1]
    if (nextCh === '!' || nextCh === '?' || nextCh === '/') {
      const gt = html.indexOf('>', i + 2)
      i = gt === -1 ? html.length : gt + 1
      continue
    }
    if (!isAsciiAlpha(nextCh)) {
      i += 1
      continue
    }

    // Per HTML5 §13.2.5.8, tag names continue until whitespace, '/', or '>'.
    let nameEnd = i + 2
    while (nameEnd < html.length && !isHtmlTagBoundary(html[nameEnd])) {
      nameEnd += 1
    }
    if (nameEnd >= html.length) {
      break
    }

    const openName = toAsciiLower(html.slice(i + 1, nameEnd))
    const scanned = scanHtmlTag(html, nameEnd)
    if (!scanned) {
      break
    }
    const tagEnd = scanned.gt + 1

    if (openName === lowerTag) {
      const fullTag = html.slice(i, tagEnd)
      const attrs = html.slice(nameEnd, scanned.gt)
      out.push(html.slice(cursor, i), transform(fullTag, attrs, scanned.attrs))
      cursor = tagEnd
    }

    if (openName === 'script' || openName === 'style' || openName === 'noscript' || openName === 'textarea' || openName === 'title') {
      i = findRawTextCloseEnd(html, tagEnd, openName)
    } else {
      i = tagEnd
    }
  }

  out.push(html.slice(cursor))
  return out.join('')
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
      next = replaceHtmlOpeningTags(next, 'link', (fullMatch, attrs, parsedAttrs) => {
        const relAttr = parsedAttrs.find((a) => a.name === 'rel')
        const hrefAttr = parsedAttrs.find((a) => a.name === 'href')
        if (relAttr?.value !== 'stylesheet' || hrefAttr?.value !== '/boot-loader.css') {
          return fullMatch
        }
        bootCssHits += 1
        return `<link${replaceHtmlAttrValue(attrs, hrefAttr, `/boot-loader.css?v=${bootCssHash}`)}>`
      })
      if (bootCssHits !== 1) {
        throw new Error(`[monexus-boot-html] Expected exactly 1 /boot-loader.css link, found ${bootCssHits}`)
      }

      let themeBootHits = 0
      next = replaceHtmlOpeningTags(next, 'script', (fullMatch, attrs, parsedAttrs) => {
        const srcAttr = parsedAttrs.find((a) => a.name === 'src')
        if (srcAttr?.value !== '/theme-boot.js') {
          return fullMatch
        }
        themeBootHits += 1
        return `<script${replaceHtmlAttrValue(attrs, srcAttr, `/theme-boot.js?v=${themeBootHash}`)}>`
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
      next = replaceHtmlOpeningTags(next, 'script', (fullMatch, attrs, parsedAttrs) => {
        const typeAttr = parsedAttrs.find((a) => a.name === 'type')
        const srcAttr = parsedAttrs.find((a) => a.name === 'src')
        if (typeAttr?.value !== 'module' || srcAttr?.value !== expectedEntrySrc) return fullMatch
        entryTagHits += 1
        if (parsedAttrs.some((a) => a.name === 'data-monexus-entry')) return fullMatch
        return `<script${attrs} data-monexus-entry${depsAttr}>`
      })
      if (entryTagHits !== 1) {
        throw new Error(
          `[monexus-boot-html] Expected exactly 1 entry <script type="module" src="${expectedEntrySrc}">, found ${entryTagHits}`,
        )
      }

      let appCssHits = 0
      next = replaceHtmlOpeningTags(next, 'link', (fullMatch, attrs, parsedAttrs) => {
        const relAttr = parsedAttrs.find((a) => a.name === 'rel')
        const hrefAttr = parsedAttrs.find((a) => a.name === 'href')
        if (relAttr?.value !== 'stylesheet' || !hrefAttr?.value) return fullMatch
        if (!hrefAttr.value.startsWith('/assets/') || !hrefAttr.value.endsWith('.css')) return fullMatch
        appCssHits += 1
        // Strip only a standalone trailing self-closing '/' outside parsed attribute values.
        const lastAttrEnd = parsedAttrs.length > 0 ? parsedAttrs[parsedAttrs.length - 1].end : 0
        const tail = attrs.slice(lastAttrEnd)
        const attrsNoSelfClose = tail.trim() === '/' ? attrs.slice(0, lastAttrEnd) : attrs
        const before = attrsNoSelfClose.slice(0, relAttr.start)
        const after = attrsNoSelfClose.slice(relAttr.end)
        const joined = before.endsWith(' ') && after.startsWith(' ') ? before + after.slice(1) : before + after
        const withoutRel = joined.trim()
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
