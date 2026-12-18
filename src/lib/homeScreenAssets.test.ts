import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BOOT_THEME_ASSETS, BOOT_THEME_BACKGROUNDS } from './bootLoader'

const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html')
const manifest = JSON.parse(readFileSync('public/site.webmanifest', 'utf8'))

function checkPng(path: string, width: number, height: number) {
  expect(path).toMatch(/^\/assets\/pwa\/v\d+\//)
  const png = readFileSync(join('public', path))
  expect(png.toString('ascii', 1, 4)).toBe('PNG')
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height])
  expect([2, 3]).toContain(png[25]) // opaque RGB or indexed, without a transparency chunk
  expect(png.includes(Buffer.from('tRNS'))).toBe(false)
}

it('keeps the standalone identity, default theme, separate any/maskable icons and opaque iOS icons', () => {
  expect(html.querySelector('link[rel="manifest"]')?.getAttribute('href')).toBe('/site.webmanifest')
  for (const [name, content] of Object.entries({
    'apple-mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-status-bar-style': 'default',
    'apple-mobile-web-app-title': 'MoNexus',
    'theme-color': BOOT_THEME_BACKGROUNDS.ink,
  })) expect(html.querySelector(`meta[name="${name}"]`)?.getAttribute('content')).toBe(content)
  expect(manifest).toMatchObject({
    name: 'MoNexus', short_name: 'MoNexus', display: 'standalone', scope: '/', start_url: '/',
    theme_color: BOOT_THEME_BACKGROUNDS.ink, background_color: '#F8FAFC',
  })
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: '192x192', purpose: 'any' }),
    expect.objectContaining({ sizes: '512x512', purpose: 'any' }),
    expect.objectContaining({ sizes: '512x512', purpose: 'maskable' }),
  ]))
  checkPng(manifest.icons.find((icon: { purpose: string }) => icon.purpose === 'maskable').src, 512, 512)
  const touch = html.querySelector('link[rel="apple-touch-icon"]')!.getAttribute('href')!
  expect(touch).toContain('touch-black-180.png')
  for (const variant of Object.values(BOOT_THEME_ASSETS)) checkPng(touch.replace('black', variant), 180, 180)
})

it('declares one portrait startup image per device size and scale without eager preloads', () => {
  const selectors = new Set<string>()
  const links = html.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-startup-image"]')
  expect(links.length).toBeGreaterThanOrEqual(8)
  for (const link of links) {
    const width = Number(link.media.match(/device-width:\s*(\d+)px/)?.[1])
    const height = Number(link.media.match(/device-height:\s*(\d+)px/)?.[1])
    const dpr = Number(link.media.match(/-webkit-device-pixel-ratio:\s*(\d+)/)?.[1])
    expect(link.media).toContain('(orientation: portrait)')
    expect([2, 3]).toContain(dpr)
    selectors.add(`${width}x${height}@${dpr}`)
    checkPng(link.getAttribute('href')!, width * dpr, height * dpr)
  }
  expect(selectors.size).toBe(links.length)
  expect(html.querySelector('link[rel=preload][href*="/assets/pwa/"]')).toBeNull()
})
