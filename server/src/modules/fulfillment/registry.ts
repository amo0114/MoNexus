import { HTTP_PROVIDER_PREFIX, isHttpFulfillmentProvider } from '../../lib/httpFulfillment.js'
import type { FulfillmentProvider } from '../../extension-contracts/fulfillment.js'

const providers = new Map<string, FulfillmentProvider>()
let resolveHttpProvider: ((id: string) => FulfillmentProvider) | undefined

export function registerHttpFulfillmentResolver(resolver: (id: string) => FulfillmentProvider) {
  if (resolveHttpProvider && resolveHttpProvider !== resolver) throw new Error('HTTP fulfillment resolver already registered')
  resolveHttpProvider = resolver
}

export function registerFulfillmentProvider(provider: FulfillmentProvider): void {
  if (provider.id.startsWith(HTTP_PROVIDER_PREFIX)) throw new Error('HTTP fulfillment provider prefix is reserved')
  const existing = providers.get(provider.id)
  if (existing && existing !== provider) {
    throw new Error(`Fulfillment provider already registered: ${provider.id}`)
  }
  providers.set(provider.id, provider)
}

export function getFulfillmentProvider(id: string): FulfillmentProvider | undefined {
  return isHttpFulfillmentProvider(id) ? resolveHttpProvider?.(id) : providers.get(id)
}

export function listFulfillmentProviders(): FulfillmentProvider[] {
  return [...providers.values()]
}

export function unregisterFulfillmentProvider(provider: FulfillmentProvider): void {
  if (providers.get(provider.id) === provider) providers.delete(provider.id)
}
