import type { Prisma } from '@prisma/client'
import { scanCsTextSafety } from '../../lib/ai/csPolicyCore.js'
import { badRequest, conflict, notFound } from '../../lib/httpError.js'
import { prisma } from '../../lib/prisma.js'
import type { NormalizedCsDraft } from './contentHash.js'

const SENSITIVE_REASON_LABELS: Record<string, string> = {
  contains_credential_or_secret: '包含疑似密钥、Token、密码或卡密凭据',
  contains_email: '包含邮箱地址（禁止在知识库中嵌入个人联系邮箱）',
  contains_phone: '包含手机号（禁止在知识库中嵌入个人手机号）',
  contains_script_or_html: '包含 HTML 标签或脚本片段',
  contains_external_link: '包含外部链接',
  contains_blanket_no_refund_policy: '包含违规的「已查看卡密即永不退款」一刀切拒退表述（平台红线要求卡密失效/交付异常须引导正式售后审核）',
}

function assertFieldSafe(
  fieldLabel: string,
  text: string | null | undefined,
  options: { checkBlanketNoRefund?: boolean } = {},
): void {
  if (!text) return
  const result = scanCsTextSafety(text, {
    checkBlanketNoRefund: options.checkBlanketNoRefund ?? true,
    checkExternalLinks: true,
    checkPhone: true,
  })
  if (!result.allowed) {
    const desc = SENSITIVE_REASON_LABELS[result.reasonCode ?? ''] ?? '包含不允许的敏感或违规内容'
    throw badRequest(`${fieldLabel}未通过安全预检：${desc}`)
  }
}

/**
 * Run deterministic safety & Prompt-L1 policy pre-check across all four
 * sections of a normalized draft, including every FAQ's `question`,
 * `keywords`, `questionVariants`, `approvedAnswer`, and `assertions`.
 */
export function assertDraftPassesSensitivePrecheck(draft: NormalizedCsDraft): void {
  assertFieldSafe('服务说明（第 ① 项）', draft.serviceOverview, { checkBlanketNoRefund: true })
  assertFieldSafe('营业时间说明（第 ① 项）', draft.serviceHoursText, { checkBlanketNoRefund: true })
  assertFieldSafe('售后与退换边界（第 ③ 项）', draft.policyBoundary, { checkBlanketNoRefund: true })
  assertFieldSafe('转人工规则与兜底话术（第 ④ 项）', draft.handoffRule, { checkBlanketNoRefund: true })

  for (const faq of draft.faqItems) {
    const prefix = `FAQ[${faq.itemKey}]`
    assertFieldSafe(`${prefix} 问题`, faq.question, { checkBlanketNoRefund: true })
    assertFieldSafe(`${prefix} 标准答复`, faq.approvedAnswer, { checkBlanketNoRefund: true })
    for (const kw of faq.keywords) {
      assertFieldSafe(`${prefix} 关键词`, kw, { checkBlanketNoRefund: true })
    }
    for (const variant of faq.questionVariants) {
      assertFieldSafe(`${prefix} 问法变体`, variant, { checkBlanketNoRefund: true })
    }
    for (const assertion of faq.assertions) {
      assertFieldSafe(`${prefix} 断言主体`, assertion.subject, { checkBlanketNoRefund: true })
      assertFieldSafe(`${prefix} 断言值`, assertion.value, { checkBlanketNoRefund: true })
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
