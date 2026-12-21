import type { Prisma } from '@prisma/client'
import {
  scanCsTextSafety,
  validateQuestionVariantAgainstAnswer,
} from '../../lib/ai/csPolicyCore.js'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import type { NormalizedCsDraft } from './contentHash.js'

const SENSITIVE_REASON_LABELS: Record<string, string> = {
  contains_credential_or_secret: '包含疑似密钥、Token、密码或卡密凭据',
  contains_email: '包含邮箱地址（禁止在知识库中嵌入个人联系邮箱）',
  contains_phone: '包含手机号（禁止在知识库中嵌入个人手机号）',
  contains_script_or_html: '包含 HTML 标签或脚本片段',
  contains_external_link: '包含外部链接',
  contains_blanket_no_refund_policy:
    '包含违规的「已查看卡密即永不退款」一刀切拒退表述（平台红线要求卡密失效/交付异常须引导正式售后审核）',
  contains_credential_solicitation: '包含向买家索要密码、卡密、验证码或凭据的违规话术',
  contains_unauthorized_promise: '包含承诺 AI 直接退款、改单、改价或补发卡密的越权表述',
}

const VARIANT_REASON_LABELS: Record<string, string> = {
  variant_unapproved_promise: '问法变体包含标准答复未覆盖的保证或退款/改单承诺',
  variant_unapproved_number: '问法变体包含标准答复或断言未覆盖的新数值承诺',
  variant_unapproved_region: '问法变体包含标准答复未授权的地区或适用范围声明',
  variant_polarity_conflict: '问法变体以陈述方式反转了标准答复的肯定/否定结论',
  variant_subject_value_mismatch: '问法变体与标准答复的主体-数值配对不一致',
  variant_unapproved_claim: '问法变体包含标准答复未批准的陈述性结论或附加承诺',
}

function assertFieldSafe(
  fieldLabel: string,
  text: string | null | undefined,
): void {
  if (!text) return
  const result = scanCsTextSafety(text, {
    checkBlanketNoRefund: true,
    checkExternalLinks: true,
    checkPhone: true,
    checkCredentialSolicitation: true,
    checkUnauthorizedPromises: true,
  })
  if (!result.allowed) {
    const desc = SENSITIVE_REASON_LABELS[result.reasonCode ?? ''] ?? '包含不允许的敏感或违规内容'
    throw badRequest(`${fieldLabel}未通过安全预检：${desc}`)
  }
}

/**
 * Run deterministic safety & Prompt-L1 policy pre-check across all four
 * sections of a normalized draft, including every FAQ's `itemKey`, `question`,
 * `keywords`, `questionVariants` (checked both for safety AND against
 * `approvedAnswer` for unapproved promises/numbers/regions), `approvedAnswer`,
 * and `assertions`.
 *
 * Uses 1-based FAQ index in error messages (NEVER echoes `itemKey`).
 */
export function assertDraftPassesSensitivePrecheck(draft: NormalizedCsDraft): void {
  assertFieldSafe('服务说明（第 ① 项）', draft.serviceOverview)
  assertFieldSafe('营业时间说明（第 ① 项）', draft.serviceHoursText)
  assertFieldSafe('售后与退换边界（第 ③ 项）', draft.policyBoundary)
  assertFieldSafe('转人工规则与兜底话术（第 ④ 项）', draft.handoffRule)

  for (let i = 0; i < draft.faqItems.length; i += 1) {
    const faq = draft.faqItems[i]
    const prefix = `第 ${i + 1} 条 FAQ`
    assertFieldSafe(`${prefix} 标识`, faq.itemKey)
    assertFieldSafe(`${prefix} 问题`, faq.question)
    assertFieldSafe(`${prefix} 标准答复`, faq.approvedAnswer)
    for (const kw of faq.keywords) {
      assertFieldSafe(`${prefix} 关键词`, kw)
    }
    for (const variant of faq.questionVariants) {
      assertFieldSafe(`${prefix} 问法变体`, variant)
      const variantCheck = validateQuestionVariantAgainstAnswer({
        variant,
        question: faq.question,
        approvedAnswer: faq.approvedAnswer,
        assertions: faq.assertions,
      })
      if (!variantCheck.allowed) {
        const desc = VARIANT_REASON_LABELS[variantCheck.reasonCode ?? ''] ?? '问法变体超出标准答复覆盖边界'
        throw badRequest(`${prefix} 问法变体未通过合规预检：${desc}`)
      }
    }
    for (const assertion of faq.assertions) {
      assertFieldSafe(`${prefix} 断言主体`, assertion.subject)
      assertFieldSafe(`${prefix} 断言值`, assertion.value)
    }
  }
}

/**
 * Verify every non-null `productId` referenced in draft FAQs belongs to this
 * merchant (`404` anti-enumeration for non-existent / cross-shop products) and
 * is NOT archived (`409` for archived shop products).
 */
export async function assertDraftProductScopesValid(
  merchantId: number,
  productIds: readonly (number | null | undefined)[],
  db: Prisma.TransactionClient | typeof prisma = prisma,
): Promise<void> {
  const uniqueIds = [...new Set(productIds.filter((id): id is number => typeof id === 'number' && id > 0))]
  if (uniqueIds.length === 0) return

  const products = await db.product.findMany({
    where: { id: { in: uniqueIds } },
    select: { id: true, merchantId: true, archivedAt: true },
  })
  const byId = new Map(products.map((p) => [p.id, p]))

  for (const pid of uniqueIds) {
    const prod = byId.get(pid)
    // Anti-enumeration: missing or another shop's product ALWAYS returns 404.
    if (!prod || prod.merchantId !== merchantId) {
      throw notFound('关联商品不存在')
    }
    if (prod.archivedAt !== null) {
      throw conflict(`商品 #${pid} 已归档，不能关联到客服知识草稿`)
    }
  }
}
