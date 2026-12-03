import { Router } from 'express'
import { z } from 'zod'
import { offsetDateTimeSchema } from '../../lib/schemaFormats.js'
import { config } from '../../config/index.js'
import { badRequest, conflict } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import { validate } from '../../middlewares/validate.js'
import { readVmqfoxMaintenance } from '../payment/providers/vmqfox/availability.js'
import { integrationVersion, withIntegrationLock } from './integrationControls.js'

const provider = 'vmqfox'
const key = 'payment:vmqfox'
const inputSchema = z.object({
  enabled: z.boolean(),
  endsAt: offsetDateTimeSchema
    .refine(value => Number.isFinite(Date.parse(value)), '维护结束时间无效').nullable().optional(),
  expectedVersion: integrationVersion,
}).strict()

function serialize(
  row: Awaited<ReturnType<typeof readVmqfoxMaintenance>>,
  integration: { enabled: boolean; activeRevisionId: string | null } | null,
) {
  return {
    enabled: row?.enabled ?? false,
    active: row?.active ?? false,
    endsAt: row?.endsAt?.toISOString() ?? null,
    version: row?.version ?? 0,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    providerDisabled: integration?.enabled === false
      || (!integration?.activeRevisionId && !config.recharge.enabledProviders.includes(provider)),
  }
}

export const paymentMaintenanceRoutes = Router()

paymentMaintenanceRoutes.get('/', async (_req, res, next) => {
  try {
    const [row, integration] = await Promise.all([
      readVmqfoxMaintenance(prisma),
      prisma.integrationConfig.findUnique({ where: { key }, select: { enabled: true, activeRevisionId: true } }),
    ])
    res.json(serialize(row, integration))
  } catch (error) {
    next(error)
  }
})

paymentMaintenanceRoutes.put('/', validate(inputSchema), async (req, res, next) => {
  try {
    const { enabled, expectedVersion, endsAt } = req.body as z.infer<typeof inputSchema>
    const adminUserId = req.user!.userId
    const end = enabled && endsAt ? new Date(endsAt) : null
    const result = await withIntegrationLock(key, async (tx, integration) => {
      const previous = await readVmqfoxMaintenance(tx)
      if ((previous?.version ?? 0) !== expectedVersion) throw conflict('配置已被更新，请重新加载后操作')
      if (end) {
        const [clock] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS "now"`
        if (end <= clock.now) throw badRequest('维护结束时间必须晚于当前时间')
      }
      const fields = { enabled, endsAt: end, version: expectedVersion + 1, updatedBy: adminUserId }
      await tx.rechargeProviderMaintenance.upsert({
        where: { provider },
        create: { provider, ...fields },
        update: fields,
      })
      const detail = {
        provider,
        version: fields.version,
        before: { enabled: previous?.enabled ?? false, endsAt: previous?.endsAt?.toISOString() ?? null },
        after: { enabled, endsAt: end?.toISOString() ?? null },
      }
      await tx.adminLog.create({ data: {
        adminUserId,
        action: enabled ? '开启小额通道维护' : '结束小额通道维护',
        actionCode: 'payment.vmqfox.maintenance',
        targetType: 'rechargeProviderMaintenance',
        detail: JSON.stringify(detail),
        detailSafe: detail,
        detailSchemaVersion: 1,
        requestId: req.requestId,
      } })
      return serialize(await readVmqfoxMaintenance(tx), integration)
    })
    res.json(result)
  } catch (error) {
    next(error)
  }
})
