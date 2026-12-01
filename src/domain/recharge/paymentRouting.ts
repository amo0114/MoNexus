import type { RechargeConfig } from '../../api/recharge'
import { amountFitsStep } from './money'

export const paymentBrands = [
  ['wechat', '微信支付'],
  ['alipay', '支付宝'],
  ['card', '银行卡'],
] as const
export type PaymentBrand = typeof paymentBrands[number][0] | 'other'

export function rechargePaymentBrand(provider: string, method: string): PaymentBrand {
  if (provider === 'wechat_pay' || method === 'wechat_pay' || (provider === 'vmqfox' && method === 'wechat')) return 'wechat'
  if (provider === 'alipay' || method === 'alipay') return 'alipay'
  if (method === 'card') return 'card'
  return 'other'
}

export type RechargePath = {
  provider: string
  paymentMethod: string
  brand: PaymentBrand
  min: bigint
  max: bigint
}

export function paymentPathKey(path: Pick<RechargePath, 'provider' | 'paymentMethod'>) {
  return `${path.provider}:${path.paymentMethod}`
}

export function paymentPaths(config: RechargeConfig): RechargePath[] {
  return config.providers.flatMap(({ provider, paymentMethods }) =>
    paymentMethods.map(method => {
      const policyMin = BigInt(config.minAmountMinor)
      const policyMax = BigInt(config.maxAmountMinor)
      const channelMin = BigInt(method.minimumAmountMinor)
      const channelMax = BigInt(method.maximumAmountMinor ?? config.maxAmountMinor)
      return {
        provider,
        paymentMethod: method.paymentMethod,
        brand: rechargePaymentBrand(provider, method.paymentMethod),
        min: BigInt(method.effectiveMinAmountMinor ?? (policyMin > channelMin ? policyMin : channelMin)),
        max: BigInt(method.effectiveMaxAmountMinor ?? (policyMax < channelMax ? policyMax : channelMax)),
      }
    }),
  )
}

function steppedMinimum(path: RechargePath, step: bigint) {
  return step > 0n ? ((path.min + step - 1n) / step) * step : path.min
}

export function minimumRechargeAmount(config: RechargeConfig, paths: RechargePath[]): string | null {
  if (config.effectiveMinAmountMinor !== undefined) return config.effectiveMinAmountMinor
  let minimum: bigint | null = null
  for (const path of paths) {
    const candidate = steppedMinimum(path, BigInt(config.amountStepMinor))
    if (candidate <= path.max && (minimum === null || candidate < minimum)) minimum = candidate
  }
  return minimum?.toString() ?? null
}

export function canPayAmount(config: RechargeConfig, path: RechargePath, amountMinor: string) {
  const amount = BigInt(amountMinor)
  return amount >= path.min && amount <= path.max
    && amountFitsStep(amountMinor, config.amountStepMinor)
    && amount <= BigInt(config.dailyRemainingMinor) && amount <= BigInt(config.monthlyRemainingMinor)
}

export function preferredPath(paths: RechargePath[]) {
  return paths.find(path => path.provider === 'vmqfox') ?? paths[0] ?? null
}

export function stripeTopUp(config: RechargeConfig, paths: RechargePath[], current: string, brand?: PaymentBrand) {
  let best: { path: RechargePath; amountMinor: string } | null = null
  for (const path of paths) {
    if (path.provider !== 'stripe') continue
    const minimum = steppedMinimum(path, BigInt(config.amountStepMinor))
    if (minimum <= BigInt(current) || !canPayAmount(config, path, minimum.toString())) continue
    if (!best || (path.brand === brand && best.path.brand !== brand)
      || ((path.brand === brand) === (best.path.brand === brand) && minimum < BigInt(best.amountMinor))) {
      best = { path, amountMinor: minimum.toString() }
    }
  }
  return best
}
