export const HTTP_PROVIDER_PREFIX = 'http_'
export const HTTP_CONFIG_PREFIX = 'fulfillment:http:'
export const HTTP_SLUG_PATTERN = /^[a-z][a-z0-9_]{0,26}$/
export const HTTP_PROVIDER_PATTERN = /^http_[a-z][a-z0-9_]{0,26}$/
export const HTTP_INPUT_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,31}$/

export function isHttpFulfillmentProvider(value: string | null | undefined): value is `http_${string}` {
  return !!value && HTTP_PROVIDER_PATTERN.test(value)
}

export function httpFulfillmentConfigKey(providerId: string): string {
  return HTTP_CONFIG_PREFIX + providerId.slice(HTTP_PROVIDER_PREFIX.length)
}
