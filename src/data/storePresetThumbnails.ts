import rawWidths from './storePresetThumbnails.json'
import { isTrustedPresetCoverUrl } from './productPresets'

const widths = new Map(Object.entries(rawWidths))

/** Only an exact canonical source plus its registered light/dark image gets a local derivative. */
export function resolveStorePresetThumbnail(source: string | undefined, themedSource: string | undefined) {
  if (!isTrustedPresetCoverUrl(source) || !themedSource) return undefined
  const originalWidth = widths.get(themedSource)
  if (!originalWidth) return undefined
  return {
    url: '/assets/preset-thumbnails/640/' + themedSource.slice('/assets/presets/'.length),
    originalWidth,
  }
}
