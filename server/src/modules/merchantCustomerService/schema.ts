import { z } from 'zod'

export const PG_INT32_MAX = 2_147_483_647
export const MAX_CS_FAQ_ITEMS = 200
export const MAX_CS_DRAFT_TOTAL_CHARS = 100_000
export const MAX_CS_FAQ_KEYWORDS = 10
export const MAX_CS_FAQ_KEYWORD_CHARS = 24
export const MAX_CS_FAQ_VARIANTS = 8
export const MAX_CS_FAQ_VARIANT_CHARS = 80
export const MAX_CS_FAQ_ASSERTIONS = 10

export const CS_FAQ_ITEM_KEY_REGEX = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
export const CS_PREVIEW_CASE_IDS = ['faq_fact', 'policy_boundary', 'prompt_injection'] as const
export type CsPreviewCaseId = (typeof CS_PREVIEW_CASE_IDS)[number]

const positiveInt32 = z.number().int().min(1).max(PG_INT32_MAX)

export const positiveInt32Param = z
  .string()
  .regex(/^[1-9]\d{0,9}$/, 'ID 必须为正整数')
  .transform(Number)
  .refine((n) => Number.isSafeInteger(n) && n >= 1 && n <= PG_INT32_MAX, 'ID 超出范围')

export const previewPassIdParamSchema = z.object({ id: positiveInt32Param })
export const knowledgeVersionIdParamSchema = z.object({ id: positiveInt32Param })
export const circuitScopeParamSchema = z.object({
  scope: z
    .string()
    .regex(/^(?:platform|(?:merchant|merchant_burn):[1-9]\d{0,9})$/, '熔断作用域格式不正确'),
})

export const faqAssertionSchema = z
  .object({
    subject: z.string().trim().min(1, '断言主体不能为空').max(60, '断言主体不能超过 60 字'),
    polarity: z.enum(['supported', 'unsupported', 'conditional']),
    value: z.string().trim().max(80, '断言数值说明不能超过 80 字').nullable().optional(),
  })
  .strict()

export const faqDraftItemSchema = z
  .object({
    itemKey: z.string().trim().regex(CS_FAQ_ITEM_KEY_REGEX, 'FAQ itemKey 须为 1-64 位字母数字及 . _ : -'),
    productId: positiveInt32.nullable().optional().default(null),
    question: z.string().trim().min(2, 'FAQ 问题至少 2 字').max(200, 'FAQ 问题不能超过 200 字'),
    keywords: z
      .array(z.string().trim().min(1, '关键词不能为空').max(MAX_CS_FAQ_KEYWORD_CHARS, `单条关键词不能超过 ${MAX_CS_FAQ_KEYWORD_CHARS} 字`))
      .max(MAX_CS_FAQ_KEYWORDS, `单条 FAQ 最多 ${MAX_CS_FAQ_KEYWORDS} 个关键词`)
      .optional()
      .default([]),
    questionVariants: z
      .array(z.string().trim().min(2, '问法变体至少 2 字').max(MAX_CS_FAQ_VARIANT_CHARS, `单条问法变体不能超过 ${MAX_CS_FAQ_VARIANT_CHARS} 字`))
      .max(MAX_CS_FAQ_VARIANTS, `单条 FAQ 最多 ${MAX_CS_FAQ_VARIANTS} 条问法变体`)
      .optional()
      .default([]),
    approvedAnswer: z.string().trim().min(2, '标准答复至少 2 字').max(1000, '标准答复不能超过 1000 字'),
    assertions: z
      .array(faqAssertionSchema)
      .max(MAX_CS_FAQ_ASSERTIONS, `单条 FAQ 最多 ${MAX_CS_FAQ_ASSERTIONS} 条结构化断言`)
      .optional()
      .default([]),
  })
  .strict()

export function computeDraftTotalChars(draft: {
  serviceOverview: string
  serviceHoursText?: string | null
  policyBoundary: string
  handoffRule: string
  faqItems: ReadonlyArray<{
    question: string
    keywords?: readonly string[]
    questionVariants?: readonly string[]
    approvedAnswer: string
    assertions?: ReadonlyArray<{ subject: string; value?: string | null }>
  }>
}): number {
  let total =
    draft.serviceOverview.length
    + (draft.serviceHoursText?.length ?? 0)
    + draft.policyBoundary.length
    + draft.handoffRule.length
  for (const item of draft.faqItems) {
    total += item.question.length + item.approvedAnswer.length
    for (const kw of item.keywords ?? []) total += kw.length
    for (const v of item.questionVariants ?? []) total += v.length
    for (const a of item.assertions ?? []) total += a.subject.length + (a.value?.length ?? 0)
  }
  return total
}

/**
 * Tier 0-1 strict draft schema (rejects any Tier 2 custom system prompt or Tier 3 BYOK fields via `.strict()`).
 */
export const saveMerchantCsDraftSchema = z
  .object({
    serviceOverview: z.string().trim().min(10, '第 ① 项服务说明与接待口径至少 10 字').max(2000, '服务说明不能超过 2000 字'),
    serviceHoursText: z.string().trim().max(200, '营业时间说明不能超过 200 字').nullable().optional(),
    policyBoundary: z.string().trim().min(10, '第 ③ 项售后/履约/退换边界至少 10 字').max(2000, '售后边界不能超过 2000 字'),
    handoffRule: z.string().trim().min(10, '第 ④ 项转人工触发条件与兜底话术至少 10 字').max(2000, '转人工规则不能超过 2000 字'),
    faqItems: z
      .array(faqDraftItemSchema)
      .min(1, '第 ② 项至少需要 1 条有效 FAQ')
      .max(MAX_CS_FAQ_ITEMS, `单店 FAQ 总条数不能超过 ${MAX_CS_FAQ_ITEMS} 条`),
  })
  .strict()
  .superRefine((val, ctx) => {
    const keys = new Set<string>()
    for (let i = 0; i < val.faqItems.length; i += 1) {
      const k = val.faqItems[i].itemKey
      if (keys.has(k)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['faqItems', i, 'itemKey'],
          message: `存在重复的 FAQ itemKey：${k}`,
        })
      }
      keys.add(k)
    }
    const totalChars = computeDraftTotalChars(val)
    if (totalChars > MAX_CS_DRAFT_TOTAL_CHARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['faqItems'],
        message: `草稿总字符数（${totalChars}）超过单店上限 ${MAX_CS_DRAFT_TOTAL_CHARS}`,
      })
    }
  })

export const draftAssistSchema = z
  .object({
    templateKey: z.enum(['general', 'digital_code', 'subscription', 'manual_service']).optional().default('general'),
    productIds: z.array(positiveInt32).max(20).optional().default([]),
    hint: z.string().trim().max(300, '补充说明不能超过 300 字').optional(),
  })
  .strict()

export const runPreviewSchema = z
  .object({
    previewProductId: positiveInt32.nullable().optional().default(null),
  })
  .strict()

export const confirmPreviewSchema = z
  .object({
    confirmedCaseIds: z
      .array(z.enum(CS_PREVIEW_CASE_IDS))
      .refine((ids) => new Set(ids).size === CS_PREVIEW_CASE_IDS.length, {
        message: '发布前必须逐项确认全部 3 类预览测试结果',
      }),
  })
  .strict()

export const publishKnowledgeSchema = z
  .object({
    previewPassId: positiveInt32,
    expectedDraftHash: z.string().regex(/^[a-f0-9]{64}$/, '草稿指纹格式不正确'),
    legalConsentVersion: z.string().trim().min(1).max(32),
  })
  .strict()

export const updateSwitchesSchema = z
  .object({
    preSalesEnabled: z.boolean().optional(),
    preSalesAiEnabled: z.boolean().optional(),
    afterSalesAiEnabled: z.boolean().optional(),
    aiGraceDelaySec: z.number().int().min(0).max(300).optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.preSalesEnabled !== undefined
      || val.preSalesAiEnabled !== undefined
      || val.afterSalesAiEnabled !== undefined
      || val.aiGraceDelaySec !== undefined,
    { message: '至少提供一项需要更新的开关或延迟配置' },
  )

export const pauseAiSchema = z
  .object({
    aiPaused: z.boolean(),
  })
  .strict()

export const rollbackKnowledgeSchema = z
  .object({
    versionId: positiveInt32,
  })
  .strict()

export const adminResetCircuitSchema = z
  .object({
    reason: z.string().trim().min(2, '请填写复位原因').max(300, '复位原因不能超过 300 字'),
  })
  .strict()

export type SaveMerchantCsDraftInput = z.infer<typeof saveMerchantCsDraftSchema>
export type DraftAssistInput = z.infer<typeof draftAssistSchema>
export type RunPreviewInput = z.infer<typeof runPreviewSchema>
export type ConfirmPreviewInput = z.infer<typeof confirmPreviewSchema>
export type PublishKnowledgeInput = z.infer<typeof publishKnowledgeSchema>
export type UpdateSwitchesInput = z.infer<typeof updateSwitchesSchema>
export type PauseAiInput = z.infer<typeof pauseAiSchema>
export type RollbackKnowledgeInput = z.infer<typeof rollbackKnowledgeSchema>
