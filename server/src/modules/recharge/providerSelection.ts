import { runtimePaymentSelection } from '../payment/providers/runtime.js'
import type { Prisma } from '@prisma/client'
import { HttpError, paymentProviderUnavailable } from '../../lib/httpError.js'
import { getEnabledProvider } from '../payment/providers/registry.js'
import type { PaymentProvider, ProviderCapabilities } from '../payment/providers/types.js'
import { PAYMENT_PROVIDER_NAMES, type PaymentProviderName, type RechargeCurrency } from './types.js'
import { config } from '../../config/index.js'
import { prisma } from '../../lib/prisma.js'
import { readVmqfoxMaintenance } from '../payment/providers/vmqfox/availability.js'
import { providerEnvironment } from './gates.js'

export function asProviderName(value: string): PaymentProviderName {
  if (!(PAYMENT_PROVIDER_NAMES as readonly string[]).includes(value)) {
    throw paymentProviderUnavailable()
  }
  return value as PaymentProviderName
}

export async function resolveCapabilities(input: {
  providerName: PaymentProviderName
  currency: RechargeCurrency
  paymentMethod: string
  db?: Prisma.TransactionClient
  listDuringMaintenance?: boolean
}): Promise<{ provider: PaymentProvider; accountKey: string; capabilities: ProviderCapabilities; revisionId: string | null }> {
  const environmentSelection = async () => {
    const runtime = await runtimePaymentSelection(input.providerName, input.db)
    if (!runtime && !config.recharge.enabledProviders.includes(input.providerName)) {
      throw paymentProviderUnavailable('该渠道已停止接受新订单', 'provider_disabled')
    }
    const provider = runtime?.provider ?? getEnabledProvider(input.providerName)
    const environment = runtime?.environment ?? providerEnvironment()
    const { providerAccountKey } = await provider.selectAccount({
      environment, currency: input.currency, paymentMethod: input.paymentMethod,
    })
    const capabilities = await provider.getCapabilities({
      providerAccountKey, environment, currency: input.currency, paymentMethod: input.paymentMethod,
    })
    if (!capabilities.supportedCurrencies.includes(input.currency) || !capabilities.paymentMethods.includes(input.paymentMethod)) {
      throw paymentProviderUnavailable('渠道不支持当前币种或支付方式', 'configuration_error')
    }
    return { provider, accountKey: providerAccountKey, capabilities, revisionId: runtime?.revisionId ?? null }
  }

  const selection = await environmentSelection().catch(error => {
    if (error instanceof HttpError && error.code === 'PAYMENT_PROVIDER_UNAVAILABLE' && !error.details) {
      throw paymentProviderUnavailable(error.message, 'configuration_error')
    }
    throw error
  })
  if (input.providerName === 'vmqfox' && !input.listDuringMaintenance
    && (await readVmqfoxMaintenance(input.db ?? prisma))?.active) {
    throw paymentProviderUnavailable('小额扫码支付维护中', 'maintenance')
  }
  return selection
}
