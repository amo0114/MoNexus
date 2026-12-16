import { execFile } from 'node:child_process'
import { validateImageStructure } from '../imageStructure.js'

const SOURCE_LIMIT = 5 * 1024 * 1024
const SIDE_LIMIT = 8192
const PIXEL_LIMIT = 12_000_000
const OUTPUT_LIMIT = 256 * 1024
const PREVIEW_SIDE = 640
let encoderActive = false

type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp'
type Dimensions = readonly [width: number, height: number]
const decoders: Record<ImageMime, string> = { 'image/png': 'png', 'image/jpeg': 'mjpeg', 'image/webp': 'webp' }

function jpegSize(bytes: Buffer): Dimensions | null {
  // The caller validated the complete JPEG structure. We only measure the
  // common static JPEG encodings we intend to transcode.
  let i = 2
  while (i + 4 <= bytes.length && bytes[i] === 0xff) {
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++]
    if (marker === 0xda || marker === 0xd9 || i + 2 > bytes.length) return null
    const size = bytes.readUInt16BE(i)
    if (size < 2 || i + size > bytes.length) return null
    if ([0xc0, 0xc1, 0xc2].includes(marker) && size >= 7) {
      return [bytes.readUInt16BE(i + 5), bytes.readUInt16BE(i + 3)]
    }
    i += size
  }
  return null
}

export function staticCoverDimensions(bytes: Buffer, mime: ImageMime): Dimensions | null {
  if (bytes.length > SOURCE_LIMIT || !validateImageStructure(bytes, mime)) return null
  if (mime === 'image/png') {
    // An APNG or other unsupported source keeps its original behavior.
    if (bytes.length < 24 || bytes.includes('acTL')) return null
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)]
  }
  if (mime === 'image/jpeg') return jpegSize(bytes)

  const kind = bytes.toString('ascii', 12, 16)
  if (kind === 'VP8X' && bytes.length >= 30 && !(bytes[20] & 0x02) && !bytes.includes('ANIM')) {
    return [1 + bytes.readUIntLE(24, 3), 1 + bytes.readUIntLE(27, 3)]
  }
  if (kind === 'VP8 ' && bytes.length >= 30 && bytes.subarray(23, 26).equals(Buffer.from([0x9d, 0x01, 0x2a]))) {
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff]
  }
  if (kind === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
    const shape = bytes.readUInt32LE(21)
    return [1 + (shape & 0x3fff), 1 + ((shape >>> 14) & 0x3fff)]
  }
  return null
}

/** Bounded optional CPU work; neither caller input URLs nor external FFmpeg protocols are used. */
export async function renderCoverPreview(source: Buffer, mime: string): Promise<Buffer | null> {
  if (encoderActive || !Object.hasOwn(decoders, mime)) return null
  const kind = mime as ImageMime
  const dimensions = staticCoverDimensions(source, kind)
  if (!dimensions) return null
  const [width, height] = dimensions
  if (width < 1 || height < 1 || width > SIDE_LIMIT || height > SIDE_LIMIT || width * height > PIXEL_LIMIT ||
      Math.max(width, height) <= PREVIEW_SIDE) return null
  encoderActive = true
  try {
    const preview = await new Promise<Buffer | null>((resolve) => {
      const child = execFile('ffmpeg', [
        '-hide_banner', '-loglevel', 'error', '-nostats', '-max_alloc', '67108864',
        '-protocol_whitelist', 'pipe', '-threads', '1', '-f', 'image2pipe', '-c:v', decoders[kind], '-i', 'pipe:0',
        '-map', '0:v:0', '-map_metadata', '-1', '-frames:v', '1', '-filter_threads', '1',
        '-vf', `scale=${PREVIEW_SIDE}:${PREVIEW_SIDE}:force_original_aspect_ratio=decrease`,
        '-c:v', 'libwebp', '-threads', '1', '-quality', '75', '-f', 'webp', 'pipe:1',
      ], { encoding: 'buffer', maxBuffer: OUTPUT_LIMIT, timeout: 2500, killSignal: 'SIGKILL' },
      (error, stdout) => resolve(error ? null : stdout))
      child.stdin?.on('error', () => undefined)
      child.stdin?.end(source)
    })
    return preview && preview.length + 4096 < source.length && preview.length <= source.length * 0.8 &&
      staticCoverDimensions(preview, 'image/webp') ? preview : null
  } finally {
    encoderActive = false
  }
}
