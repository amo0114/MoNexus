import type { MailMessage } from '../../types.js'
import {
  ctaButtonHtml,
  headingHtml,
  joinText,
  kvTableHtml,
  linkFallbackHtml,
  mutedParagraphHtml,
  paragraphHtml,
  wrapHtml,
} from '../layout.js'
import { resolveMailBrand, type MailBrandContext } from '../tokens.js'

export interface NewYearTrafficResetGrantVars {
  to: string
  productLabel: string
  portalUrl: string
  expiresAtLabel: string
  brand?: Partial<MailBrandContext>
}

export function renderNewYearTrafficResetGrant(vars: NewYearTrafficResetGrantVars): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const subject = `新年快乐！你的「${vars.productLabel}」1 次免费流量重置已到账`
  const title = '2027 新年礼遇已到账'
  const lead = `感谢你一直以来对 ${brand.siteName} 的支持！我们已为你的「${vars.productLabel}」自动赠送 1 次免费流量重置机会，无需手动领取，使用后本期已用流量将清零（套餐总流量与到期时间不变）。`
  const ruleNote = `请在 ${vars.expiresAtLabel} 前使用。若本月刚完成自动重置且当前已用流量为 0 GB，赠送次数会为你安全保留；即使中途套餐短暂过期，只要在截止前续费回原套餐仍可继续使用。`
  const webOnlyNote = `注意：本次新年福利仅限登录 ${brand.siteName} 网站（Web 端）查看并使用，不支持 QQ 机器人侧兑换。`

  const text = joinText(
    lead,
    [
      `适用套餐：${vars.productLabel}`,
      '赠送额度：1 次免费流量重置',
      `有效期：${vars.expiresAtLabel}`,
      '使用渠道：仅限 MoNexus 网站（不支持 QQ 机器人兑换）',
    ].join('\n'),
    ruleNote,
    webOnlyNote,
    `查看我的新年礼遇：${vars.portalUrl}`,
    '祝你新年快乐，万事顺遂！',
  )

  const bodyHtml = [
    headingHtml(title, 'center'),
    paragraphHtml(lead, 'left'),
    kvTableHtml([
      { label: '适用套餐', value: vars.productLabel },
      { label: '赠送额度', value: '1 次免费流量重置（自动入账）' },
      { label: '有效期', value: vars.expiresAtLabel },
      { label: '使用渠道', value: '仅限 MoNexus 网站使用（不支持 QQ 机器人兑换）' },
    ]),
    paragraphHtml(ruleNote, 'left'),
    ctaButtonHtml('查看我的新年礼遇', vars.portalUrl),
    mutedParagraphHtml(webOnlyNote, 'left'),
    linkFallbackHtml(vars.portalUrl),
  ].join('\n')

  return {
    to: vars.to,
    subject,
    text,
    html: wrapHtml({ brand, bodyHtml, preheader: subject }),
  }
}
