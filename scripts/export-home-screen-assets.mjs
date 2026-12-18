// Manual asset export, not a build step. Requires ImageMagick 7.
// node scripts/export-home-screen-assets.mjs v2
// Update references to the new directory in index.html, site.webmanifest,
// theme-boot.js, ThemeProvider.tsx and the theme fixture. Never overwrite a published version.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const version = process.argv[2]
if (!/^v[1-9]\d*$/.test(version)) throw new Error('Pass a new directory version, e.g. v2')
const base = `/assets/pwa/${version}`
const root = fileURLToPath(new URL('../public', import.meta.url))
mkdirSync(`${root}/assets/pwa`, { recursive: true })
mkdirSync(root + base)

function exportMark(asset, bg, size, width, height, name) {
  execFileSync('magick', [
    `${root}/brand/ledger-knot/mark-${asset}.png`, '-resize', `${size}x${size}`,
    '-background', bg, '-gravity', 'center', '-extent', `${width}x${height}`,
    '-alpha', 'remove', '-alpha', 'off', '-strip', '+dither', '-colors', '192',
    '-define', 'png:compression-level=9', '-define', 'png:color-type=3',
    `${root}${base}/${name}.png`,
  ])
}

const backgrounds = { black: '#EEF0EE', light: '#F8FAFC', soft: '#FFF8EC', dark: '#0A0A14' }
for (const [asset, bg] of Object.entries(backgrounds)) {
  exportMark(asset, bg, 156, 180, 180, `touch-${asset}-180`)
}
// The original transparent mark includes margins. Keep its outermost painted
// pixel inside the 40%-radius safe circle; verify after changing the source.
exportMark('black', backgrounds.black, 352, 512, 512, 'maskable-512')

// CSS device width, height and device pixel ratio. Emit the corresponding
// static links for index.html; no JS or device sniffing on the startup path.
const portraitSizes = [
  [375, 667, 2], [375, 812, 3], [390, 844, 3], [393, 852, 3], [402, 874, 3],
  [414, 896, 2], [420, 912, 3], [428, 926, 3], [430, 932, 3], [440, 956, 3],
]
for (const [w, h, dpr] of portraitSizes) {
  const name = `launch-${w * dpr}x${h * dpr}`
  exportMark('black', backgrounds.light, 88 * dpr, w * dpr, h * dpr, name)
  const media = `(device-width: ${w}px) and (device-height: ${h}px) and (-webkit-device-pixel-ratio: ${dpr}) and (orientation: portrait)`
  console.log(`    <link rel="apple-touch-startup-image" href="${base}/${name}.png" media="${media}" />`)
}
