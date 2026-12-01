import type { Prisma, RechargeProviderMaintenance } from '@prisma/client'
import { HttpError } from '../../../../lib/httpError.js'

/** Only this explicitly classified adapter rejection proves create did not happen. */
export class VmqfoxCreateRejected extends HttpError {
  constructor(readonly reason: 'monitor_offline' | 'configuration_error', message: string) {
    super(409, 'PAYMENT_PROVIDER_UNAVAILABLE', message, [{ field: 'reason', message: reason }])
  }
}

export async function readVmqfoxMaintenance(db: Pick<Prisma.TransactionClient, '$queryRaw'>, at?: Date) {
  const [row] = await db.$queryRaw<Array<RechargeProviderMaintenance & { active: boolean }>>`
    SELECT *, ("enabled" AND ("endsAt" IS NULL OR "endsAt" > COALESCE(${at ?? null}::timestamptz, clock_timestamp()) AT TIME ZONE 'UTC')) AS "active"
    FROM "RechargeProviderMaintenance" WHERE "provider" = 'vmqfox'`
  return row
}
