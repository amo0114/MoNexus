import type { MailMessage } from '../../types.js'
import {
  ctaButtonHtml,
  headingHtml,
  joinText,
  linkFallbackHtml,
  mutedParagraphHtml,
  paragraphHtml,
  wrapHtml,
} from '../layout.js'
import { resolveMailBrand, type MailBrandContext } from '../tokens.js'

export interface RegistrationConfirmVars {
  to: string
  confirmUrl: string
  expiresMinutes?: number
  brand?: Partial<MailBrandContext>
}

export function renderRegistrationConfirm(vars: RegistrationConfirmVars): MailMessage {
  const brand = resolveMailBrand(vars.brand)
  const minutes = vars.expiresMinutes ?? 30
  const title = '确认邮箱并完成注册'
  const lead = `请在 ${minutes} 分钟内打开下方链接，设置密码以完成 ${brand.siteName} 账号注册。`
  const subject = `${brand.siteName} 完成账号注册`

  const text = joinText(
    `欢迎注册 ${brand.siteName}`,
    lead,
    `完成注册链接：\n${vars.confirmUrl}`,
    '如非本人操作，请忽略本邮件，您的邮箱不会被注册。',
  )

  const bodyHtml = [
    headingHtml(title, 'center'),
    paragraphHtml(lead, 'center'),
    ctaButtonHtml('继续完成注册', vars.confirmUrl),
    linkFallbackHtml(vars.confirmUrl),
    mutedParagraphHtml('如非本人操作，请忽略本邮件，您的邮箱不会被注册。', 'left'),
  ].join('\n')

  return {
    to: vars.to,
    subject,
    text,
    html: wrapHtml({ brand, bodyHtml, preheader: lead }),
  }
}
