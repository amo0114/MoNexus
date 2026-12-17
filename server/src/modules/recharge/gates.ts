import type { Prisma } from '@prisma/client'
import { currentAccountRole } from '../../lib/currentAccountRole.js'
import { config } from '../../config/index.js'
import {
  forbidden,
  HttpError,
  paymentProviderUnavailable,
  rechargeCurrencyDisabled,
  rechargeDisabled,
  rechargeUnavailable,
} from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import type { PaymentProviderName, RechargeCurrency } from './types.js'

export function assertRechargeAcceptsNewOrders() {
  if (config.recharge.mode === 'disabled') {
    throw rechargeDisabled()
  }
  if (!config.recharge.acceptNewOrders) {
    throw rechargeUnavailable()
  }
}

export function assertCurrencyEnabled(currency: string): asserts currency is RechargeCurrency {
  if (!(config.recharge.enabledCurrencies as readonly string[]).includes(currency)) {
    throw rechargeCurrencyDisabled()
  }
}

export function assertProviderEnabled(name: PaymentProviderName) {
  if (!config.recharge.enabledProviders.includes(name)) {
    throw paymentProviderUnavailable()
  }
}

export { providerEnvironment } from '../payment/environment.js'

export async function assertRechargeNotRestricted(userId: number) {
  const restriction = await prisma.accountRestriction.findFirst({
    where: { userId, status: 'active', blocksRecharge: true },
    select: { id: true },
  })
  if (restriction) {
    throw forbidden('当前账户暂不可充值')
  }
}

export function isAdminSandboxMode(): boolean {
  return config.recharge.mode === 'admin_sandbox'
}

export function assertAdminSandboxActor(role: string): void {
  if (isAdminSandboxMode() && role !== 'admin') {
    throw forbidden('管理员沙箱充值仅限管理员使用')
  }
}

/** Only new commercial actions are restricted. Existing payments and their
 * callbacks must keep their original recovery/credit rules. */
export async function assertNewRechargeActor(userId: number, tx?: Prisma.TransactionClient) {
  const role = await currentAccountRole(userId, tx)
  assertAdminSandboxActor(role)
  if (role === 'admin' && !isAdminSandboxMode()) {
    throw new HttpError(403, 'RECHARGE_ADMIN_NOT_ELIGIBLE', '平台管理员不能发起新的充值，已有订单可正常查询和结清')
  }
}

export function assertAdminSandboxSelection(input: {
  currency: string
  provider: string
  paymentMethod: string
}): void {
  if (!isAdminSandboxMode()) return
  if (input.currency !== 'CNY' || input.provider !== 'simulator' || input.paymentMethod !== 'card') {
    throw paymentProviderUnavailable('管理员沙箱充值仅支持 CNY、Simulator 和卡支付')
  }
}
