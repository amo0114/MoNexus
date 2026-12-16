// The complement of Tailwind's md query includes fractional mobile widths.
export const DESKTOP_MEDIA_QUERY = '(min-width: 768px)'
export const MOBILE_MEDIA_QUERY = 'not all and ' + DESKTOP_MEDIA_QUERY

export function isMobileViewport() {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_MEDIA_QUERY).matches
}
