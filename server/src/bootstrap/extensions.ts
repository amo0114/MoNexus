// Composition root: the only place that knows concrete fulfillment providers.
// Add a provider here (plus its config/migrations); core calls it via the registry.
import { config } from '../config/index.js'
import { registerFulfillmentProvider, registerHttpFulfillmentResolver } from '../modules/fulfillment/registry.js'
import { createJobFulfillmentProvider } from '../modules/fulfillment/jobProvider.js'
import { refreshOptionalFulfillment } from './optionalFulfillment.js'
import { createHttpFulfillmentProvider } from '../modules/fulfillment/http/provider.js'
import { demoLicenseAdapter } from '../plugins/demoLicense/adapter.js'

registerHttpFulfillmentResolver(createHttpFulfillmentProvider)
await refreshOptionalFulfillment(true)
// Developer example on the core job engine; never sellable in production.
if (config.nodeEnv !== 'production') registerFulfillmentProvider(createJobFulfillmentProvider(demoLicenseAdapter))
