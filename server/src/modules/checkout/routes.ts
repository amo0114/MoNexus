import { Router } from 'express'
import { z } from 'zod'
import { extensionQueryInputSchema } from '../../extension-contracts/fulfillmentInput.js'
import { authenticate, requireActiveUser } from '../../middlewares/auth.js'
import { validate } from '../../middlewares/validate.js'
import * as controller from './controller.js'

export const previewQuerySchema = z.object({
  productId: z.coerce.number().int().positive(),
  // 购买的规格（P4a）。可选：单 SKU 商品由服务端解析为唯一 active Offer。
  offerId: z.coerce.number().int().positive().optional(),
  xboardAccountLinkId: z.guid().optional(),
  extensionInput: extensionQueryInputSchema.optional(),
  // 是否启用签到积分抵扣（默认 true；false 时全额走通用积分）。
  useCheckinPoints: z.enum(['true', 'false']).transform(v => v === 'true').optional(),
})

const router = Router()

router.use(authenticate, requireActiveUser)
router.get('/preview', validate({ query: previewQuerySchema }), controller.preview)

export { router as checkoutRoutes }
