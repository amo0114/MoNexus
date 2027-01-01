// Composition root: the only place that knows concrete fulfillment providers.
// Add a provider here (plus its config/migrations); core calls it via the registry.
import { config } from '../config/index.js'
import { registerAccountGovernanceHooks } from '../lib/accountGovernanceHooks.js'
import { registerSubscriptionRemindExclusion } from '../lib/subscriptionRemind.js'
import { registerFulfillmentProvider, registerHttpFulfillmentResolver } from '../modules/fulfillment/registry.js'
import { createJobFulfillmentProvider } from '../modules/fulfillment/jobProvider.js'
import { syncAccountGovernanceInTx } from '../modules/mediaEntitlements/ledger.js'
import { notifyMediaEntitlementWorkers } from '../modules/mediaEntitlements/outboxWorker.js'
import { refreshOptionalFulfillment } from './optionalFulfillment.js'
import { createHttpFulfillmentProvider } from '../modules/fulfillment/http/provider.js'
import { demoLicenseAdapter } from '../plugins/demoLicense/adapter.js'
import { createMediaPassProvider, MEDIA_PASS_PROVIDER_ID } from '../plugins/mediaPass/provider.js'

registerHttpFulfillmentResolver(createHttpFulfillmentProvider)
registerFulfillmentProvider(createMediaPassProvider())
registerSubscriptionRemindExclusion(MEDIA_PASS_PROVIDER_ID)
registerAccountGovernanceHooks({
  onTx: async (tx, userId, event) => {
    await syncAccountGovernanceInTx(tx, userId, event)
  },
  onPostCommit: () => notifyMediaEntitlementWorkers(),
})
await refreshOptionalFulfillment(true)
// Developer example on the core job engine; never sellable in production.
if (config.nodeEnv !== 'production') registerFulfillmentProvider(createJobFulfillmentProvider(demoLicenseAdapter))
