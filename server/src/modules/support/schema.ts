import { z } from 'zod'

export const REQUESTER_ROLES = ['user', 'merchant'] as const
export type RequesterRole = (typeof REQUESTER_ROLES)[number]

export const CATEGORIES_BY_ROLE: Record<RequesterRole, readonly string[]> = {
  user: ['account', 'recharge', 'points', 'order', 'other'],
  merchant: ['settlement', 'catalog', 'fulfillment', 'merchant_account', 'order', 'other'],
}
export const ALL_CATEGORIES = [...new Set(Object.values(CATEGORIES_BY_ROLE).flat())]
// Only reachable through /api/ban-appeal; never part of CATEGORIES_BY_ROLE.
export const BAN_APPEAL_CATEGORY = 'ban_appeal'
export const MAX_APPEAL_SUPPLEMENTS = 5
export const APPEAL_OUTCOMES = ['upheld', 'released'] as const

// Channel C: buyer ↔ merchant conversations about one order.
export const CONVERSATION_CATEGORIES = ['delivery', 'usage', 'after_sales', 'other'] as const
export const MAX_OPEN_CONVERSATIONS = 10
export const CONVERSATION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export const ESCALATION_RESPONSE_MS = 24 * 60 * 60 * 1000
export const MAX_MERCHANT_STAFF = 10
export const STAFF_INVITE_TTL_MS = 24 * 60 * 60 * 1000

export const TICKET_STATUSES = ['open', 'waiting_requester', 'resolved', 'closed'] as const
export type TicketStatus = (typeof TICKET_STATUSES)[number]
export const PRIORITIES = ['normal', 'high'] as const

export const SUBJECT_MAX = 80
export const BODY_MAX = 2000
export const MAX_OPEN_TICKETS = 5
export const MAX_ATTACHMENTS = 3
export const FIRST_RESPONSE_MS = 24 * 60 * 60 * 1000
export const AUTO_CLOSE_AFTER_MS = 3 * 24 * 60 * 60 * 1000

const body = z.string().trim().min(1, '内容不能为空').max(BODY_MAX, `内容最多 ${BODY_MAX} 字`)
const optionalAttachmentBody = z.string().trim().max(BODY_MAX, `内容最多 ${BODY_MAX} 字`).optional().default('')
const aiDisclosureVersion = z.string().trim().min(1).max(20).optional()

// Multipart fields arrive as strings; numbers are coerced here.
export const createTicketSchema = z
  .object({
    requesterRole: z.enum(REQUESTER_ROLES).default('user'),
    category: z.string().trim().min(1).max(40),
    subject: z.string().trim().min(1, '标题不能为空').max(SUBJECT_MAX, `标题最多 ${SUBJECT_MAX} 字`),
    body,
    orderId: z.coerce.number().int().positive().optional(),
  })
  .strict()
export type CreateTicketInput = z.infer<typeof createTicketSchema>

export const appealMessageSchema = z.object({ body }).strict()
export const messageSchema = z.object({ body: optionalAttachmentBody, aiDisclosureVersion }).strict()

export const createConversationSchema = z
  .object({
    orderId: z.coerce.number().int().positive(),
    category: z.enum(CONVERSATION_CATEGORIES),
    body: optionalAttachmentBody,
    aiDisclosureVersion,
  })
  .strict()
export const orderIdParamSchema = z.object({ orderId: z.coerce.number().int().positive() })

export const detailQuerySchema = z.object({
  afterMessageId: z.coerce.number().int().positive().optional(),
})

export const markReadSchema = z.object({
  lastReadMessageId: z.number().int().min(0),
}).strict()

export const merchantMarkReadSchema = z
  .object({
    lastReadMessageId: z.number().int().min(0),
    publicReceiptMessageId: z.number().int().positive().optional(),
    /** Raw un-trimmed public receipt epoch; empty or mismatched values still allow personal cursor update while rejecting public receipt in-tx. */
    publicReceiptEpoch: z.string().max(128).optional(),
  })
  .strict()
  .refine(
    (data) => data.publicReceiptMessageId === undefined || data.publicReceiptMessageId <= data.lastReadMessageId,
    {
      path: ['publicReceiptMessageId'],
      message: '已读回执消息编号不能大于已读游标',
    },
  )

export const merchantListQuerySchema = z.object({
  view: z.enum(['active', 'waiting_human', 'claimed_by_me', 'mine', 'unassigned', 'escalated', 'closed', 'all']).default('active'),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
})

export const merchantDutyStatusSchema = z
  .object({
    dutyStatus: z.enum(['active', 'paused', 'offline']),
    releaseActiveClaims: z.boolean().optional().default(false),
    expectedVersion: z.number().int().min(0).optional(),
    expectedTenureKey: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.releaseActiveClaims) {
      if (data.dutyStatus !== 'offline') {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['releaseActiveClaims'],
          message: '仅退出接待（offline）时允许同时释放当前认领会话',
        })
      }
      if (data.expectedVersion === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['expectedVersion'],
          message: '释放当前认领会话必须提供 expectedVersion',
        })
      }
      if (!data.expectedTenureKey) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['expectedTenureKey'],
          message: '释放当前认领会话必须提供 expectedTenureKey',
        })
      }
    }
  })

export const merchantSharedReadSchema = z
  .object({
    enabled: z.boolean(),
    reasonCode: z
      .enum(['owner_enable_collaboration', 'owner_disable_strict_default', 'owner_policy_update'])
      .optional(),
  })
  .strict()

const presenceLeaseIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{16,64}$/, '无效的在线租约标识')
const presenceTenureKeySchema = z.string().trim().min(3).max(64)

export const merchantPresenceHeartbeatSchema = z
  .object({
    leaseId: presenceLeaseIdSchema,
    expectedTenureKey: presenceTenureKeySchema,
    visibility: z.enum(['visible', 'hidden']).optional().default('visible'),
  })
  .strict()

export const merchantPresenceReleaseSchema = z
  .object({
    leaseId: presenceLeaseIdSchema,
    expectedTenureKey: presenceTenureKeySchema,
  })
  .strict()
export const merchantClaimSchema = z.preprocess(
  (v) => (v === undefined ? {} : v),
  z.object({ takeover: z.boolean().optional().default(false) }).strict(),
)
export const merchantReplySchema = z
  .object({
    body,
    internal: strictMultipartBoolean(),
    takeover: strictMultipartBoolean(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.internal && data.takeover) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['takeover'],
        message: '内部备注不支持强制接管，请使用公开回复进行接管',
      })
    }
  })
export const merchantAssignSchema = z.object({ assigneeUserId: z.number().int().positive().nullable() }).strict()
export const staffInviteParamSchema = z.object({ inviteId: z.coerce.number().int().positive() })
export const staffParamSchema = z.object({ staffId: z.coerce.number().int().positive() })
export const joinStaffSchema = z.object({ token: z.string().regex(/^[0-9a-f]{64}$/, '邀请链接无效') }).strict()

export const ticketNoParamSchema = z.object({
  ticketNo: z.string().regex(/^MNTK\d{8}-[0-9A-Z]{12}$/, '工单号无效'),
})
export const appealAttachmentParamSchema = z.object({ attachmentId: z.coerce.number().int().positive() })
export const attachmentParamSchema = ticketNoParamSchema.extend(appealAttachmentParamSchema.shape)

export const listMineQuerySchema = z.object({
  status: z.enum(['active', 'closed', 'all']).default('all'),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
})

export const INBOX_CHANNELS = ['all', 'pre_sales', 'after_sales', 'platform'] as const
export type InboxChannelFilter = (typeof INBOX_CHANNELS)[number]
export const INBOX_STATUSES = ['all', 'active', 'closed'] as const
export type InboxStatusFilter = (typeof INBOX_STATUSES)[number]

function strictQueryBoolean() {
  return z.preprocess(
    (v) => (v === undefined ? false : v === 'true' ? true : v === 'false' ? false : v),
    z.boolean({ message: '布尔字段仅接受 true 或 false' }),
  )
}

function strictInboxLimit() {
  return z.preprocess(
    (v) => {
      if (v === undefined) return 20
      if (typeof v === 'string' && /^\d+$/.test(v)) return Number(v)
      return v
    },
    z.number({ message: '每页数量必须是 1–50 的整数' }).int('每页数量必须是整数').min(1, '每页数量至少为 1').max(50, '每页数量最多为 50'),
  )
}

export const inboxQuerySchema = z.object({
  channel: z.enum(INBOX_CHANNELS).default('all'),
  status: z.enum(INBOX_STATUSES).default('all'),
  unreadOnly: strictQueryBoolean(),
  q: z
    .string()
    .max(200, '搜索关键词过长')
    .refine((s) => !s.includes('\u0000'), '搜索关键词包含无效字符')
    .transform((s) => s.trim())
    .pipe(z.string().max(100, '搜索关键词最多 100 字'))
    .optional(),
  limit: strictInboxLimit(),
  cursor: z.string().min(1, '游标参数无效').max(512, '游标参数无效').optional(),
})
export type InboxQueryInput = z.infer<typeof inboxQuerySchema>

export const adminListQuerySchema = z.object({
  status: z.enum([...TICKET_STATUSES, 'active', 'all']).default('active'),
  assignee: z.enum(['me', 'unassigned', 'all']).default('all'),
  category: z.string().trim().max(40).optional(),
  requesterRole: z.enum(REQUESTER_ROLES).optional(),
  // Default queue = platform tickets + escalated conversations; `merchant` shows every conversation read-only.
  channel: z.enum(['queue', 'platform', 'merchant', 'escalated']).default('queue'),
  overdue: z.enum(['true', 'false']).optional(),
  q: z.string().trim().max(200).optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().positive().optional(),
})

// Multipart sends flags as exact strings ("true"/"false"); reject any other value (NEVER Boolean("false")).
function strictMultipartBoolean() {
  return z
    .preprocess(
      (v) => (v === undefined ? false : v === 'true' ? true : v === 'false' ? false : v),
      z.boolean({ message: '布尔字段仅接受 true 或 false' }),
    )
}

function adminReplySchemaShape() {
  return z
    .object({
      body,
      internal: strictMultipartBoolean(),
    })
    .strict()
}
export const adminReplySchema = adminReplySchemaShape()
export const adminAssignSchema = z.object({ assigneeUserId: z.number().int().positive().nullable() }).strict()
export const adminPrioritySchema = z.object({ priority: z.enum(PRIORITIES) }).strict()
export const adminResolveSchema = z
  .object({ note: z.string().trim().max(BODY_MAX).optional(), appealOutcome: z.enum(APPEAL_OUTCOMES).optional() })
  .strict()
export const merchantResolveSchema = z.object({ note: z.string().trim().max(BODY_MAX).optional() }).strict()
export const adminCloseSchema = z.object({ reason: z.string().trim().min(1, '请填写关闭原因').max(500) }).strict()
