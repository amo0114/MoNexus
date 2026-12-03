// The complement of Tailwind's md query includes fractional mobile widths.
export const MOBILE_MEDIA_QUERY = 'not all and (min-width: 768px)'

export function isMobileViewport() {
  return typeof window !== 'undefined' && window.matchMedia(MOBILE_MEDIA_QUERY).matches
}
